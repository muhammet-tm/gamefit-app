// Permanently delete the calling user's account and all their data.
// Required by Apple (5.1.1(v)) and Google Play's account-deletion policy,
// and by GDPR/UAE PDPL erasure rights.
//
// The profiles row and all child rows (workouts, meal_logs, ai_request_logs,
// coin_transactions, strava_connections) cascade from auth.users. An active
// Stripe subscription is cancelled first so nobody keeps getting charged.
// Nothing happens unless the caller signed in within the last 10 minutes
// (10 December 2026, _shared/reauth.ts).
import Stripe from 'npm:stripe@14.21.0';
import { withCors, json, getUser, serviceClient } from '../_shared/helpers.ts';
import { endSubscription } from '../_shared/stripe-cancel.ts';
import { checkRecentSignIn, REAUTH_MESSAGE, REAUTH_REQUIRED } from '../_shared/reauth.ts';
import { MAX_SMALL_BODY_BYTES, readJsonBody } from '../_shared/request-body.ts';

/**
 * The caller's profile, or null when the account has no profile row. Throws
 * when the read itself fails.
 *
 * Deliberately not the shared helper of the same name in helpers.ts, which
 * answers null for both. Here the difference decides whether a subscription
 * is cancelled: a profile read that timed out used to look like "no
 * subscription", so the account was deleted while Stripe kept billing it
 * (security review, 10 December 2026).
 */
async function getProfile(userId: string): Promise<{ stripe_subscription_id: string | null } | null> {
  const { data, error } = await serviceClient()
    .from('profiles')
    .select('stripe_subscription_id')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw new Error(`profile read failed: ${error.message}`);
  return data;
}

type Bucket = ReturnType<ReturnType<typeof serviceClient>['storage']['from']>;

const PHOTO_PAGE = 100;
/** Folder levels walked below the user's own folder. */
const PHOTO_MAX_DEPTH = 5;
const PHOTO_MAX_OBJECTS = 10_000;

/**
 * Every object path under `root`, walking into folders. `complete` is false
 * when a limit stopped the walk, so something may be left.
 *
 * The storage policy checks only the first folder of a path, so a client can
 * store `<uid>/a/b.jpg`. A flat list of `<uid>` returns `a` as a folder entry
 * (its `id` is null), and removing `<uid>/a` removes nothing, so the photo
 * outlived the account (security review, 10 December 2026).
 */
async function objectPaths(bucket: Bucket, root: string): Promise<{ paths: string[]; complete: boolean }> {
  const paths: string[] = [];
  const folders = [{ prefix: root, depth: 0 }];
  let complete = true;
  while (folders.length > 0) {
    const { prefix, depth } = folders.pop()!;
    for (let offset = 0; ; offset += PHOTO_PAGE) {
      const { data, error } = await bucket.list(prefix, { limit: PHOTO_PAGE, offset });
      if (error) throw error;
      const entries = data ?? [];
      for (const entry of entries) {
        const path = `${prefix}/${entry.name}`;
        if (entry.id !== null) {
          paths.push(path);
          if (paths.length >= PHOTO_MAX_OBJECTS) return { paths, complete: false };
        } else if (depth < PHOTO_MAX_DEPTH) {
          folders.push({ prefix: path, depth: depth + 1 });
        } else {
          complete = false;
        }
      }
      if (entries.length < PHOTO_PAGE) break;
    }
  }
  return { paths, complete };
}

Deno.serve(withCors(async (req) => {

  try {
    const user = await getUser(req);
    if (!user) return json({ error: 'Unauthorized' }, 401);

    // Read with the same small cap as the other functions; the body is one
    // word. A body that is missing or not JSON still means "not confirmed".
    const read = await readJsonBody(req, MAX_SMALL_BODY_BYTES).catch(() => null);
    if (read?.tooLarge) return json({ error: 'This request is too large.' }, 413);
    const body = read && !read.tooLarge ? read.value : null;
    const confirm = body && typeof body === 'object' ? (body as { confirm?: unknown }).confirm : undefined;
    if (confirm !== 'DELETE') {
      return json({ error: 'Confirmation required' }, 400);
    }

    // A recent sign-in, before anything is touched: deleting cannot be undone,
    // so a session left open on a shared or stolen phone is not enough. The
    // access token's amr claim says when this session was signed in; it has
    // to be within the last 10 minutes. getUser() above sent this same header
    // to Supabase Auth, which verified it, so reading its payload is safe.
    // The app answers REAUTH_REQUIRED by asking for the password (or Google)
    // and trying again. See _shared/reauth.ts.
    const recent = checkRecentSignIn(req.headers.get('Authorization'), user.id, Date.now() / 1000);
    if (!recent.ok) {
      console.warn(`delete-account: recent sign-in required (${recent.reason}), nothing deleted`);
      return json({ error: REAUTH_MESSAGE, code: REAUTH_REQUIRED }, 403);
    }

    // Only "no profile row" means "no subscription". A read that failed says
    // nothing about the subscription, so nothing is touched.
    let profile: Awaited<ReturnType<typeof getProfile>>;
    try {
      profile = await getProfile(user.id);
    } catch (e) {
      console.error('delete-account: profile not read, nothing deleted:', (e as Error).message);
      return json({
        error: 'Your account could not be checked right now, so nothing was deleted. Please try again in a few minutes.',
      }, 503);
    }

    // End the subscription first, so billing stops. If that cannot be
    // established, nothing is deleted: the profile holds the only copy of the
    // subscription id, and deleting it would leave the user billed with no way
    // to cancel (security audit run 3, 1 December 2026). See stripe-cancel.ts.
    if (profile?.stripe_subscription_id) {
      const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '');
      const ended = await endSubscription(stripe, profile.stripe_subscription_id);
      if (!ended) {
        console.error('delete-account: subscription not ended, account kept');
        return json({
          error: 'Your subscription could not be cancelled right now, so nothing was deleted. Please try again in a few minutes.',
        }, 502);
      }
    }

    // Remove meal photos from storage.
    //
    // Storage objects do NOT cascade from auth.users — only the Postgres rows
    // do — so anything missed here survives the account forever as orphaned
    // personal data, which is exactly what an erasure request forbids.
    //
    // This used to be a single list({ limit: 100 }). 100 is the API's default
    // page size, not a total, so a user with more photos than that kept the
    // remainder. A premium account can analyse up to 30 meals a day, so the
    // threshold is reachable in under a week of normal use.
    //
    // It also used to list only the top level of the user's folder; nested
    // folders are now walked (objectPaths above), within fixed limits.
    //
    // Deletion is still best effort: if storage is unavailable we proceed, on
    // the grounds that half-erasing is better than refusing to erase. Anything
    // left behind is logged loudly rather than swallowed.
    try {
      const storage = serviceClient().storage.from('meal-photos');
      // Listed in full first, then removed: removing while listing would
      // shift the pages under the walk.
      const { paths, complete } = await objectPaths(storage, user.id);
      let removed = 0;
      for (let i = 0; i < paths.length; i += PHOTO_PAGE) {
        const batch = paths.slice(i, i + PHOTO_PAGE);
        const { error: removeError } = await storage.remove(batch);
        if (removeError) throw removeError;
        removed += batch.length;
      }
      if (!complete) {
        console.warn(`Photo cleanup stopped at a limit for ${user.id} after ${removed} file(s); some may remain`);
      }
      console.log(`Removed ${removed} meal photo(s) for ${user.id}`);
    } catch (e) {
      console.warn('Photo cleanup failed:', (e as Error).message);
    }

    // delete the auth user — everything else cascades
    const { error } = await serviceClient().auth.admin.deleteUser(user.id);
    if (error) {
      console.error('deleteUser failed:', error.message);
      return json({ error: 'Could not delete the account. Please contact support.' }, 500);
    }

    console.log(`Account deleted: ${user.id}`);
    return json({ deleted: true });
  } catch (error) {
    console.error('delete-account error:', (error as Error).message);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
}));
