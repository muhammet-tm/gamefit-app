// What the app shows as Premium (11 December 2026).
//
// The server decides Premium with a live Stripe check (supabase/functions/
// _shared/premium.ts): coach-g gates meal photos and the daily limits with it.
// The screens used to read profiles.account_type instead, which the webhook
// writes and which a failed renewal does not change, so the app could show
// Premium while the server refused it (a past-due card), or the other way
// round while a webhook was late. The screens now show the same answer the
// server enforces, read from the billing function (GET /functions/v1/billing).
//
// The fallback, stated once: when that answer cannot be had (offline, a
// timeout, the function failing, an answer that is not a status), or while it
// is still loading, the screens show the webhook's record, account_type. That
// is display only. Nothing here can grant Premium: every Premium feature is
// checked again on the server, and the server never reads this value. When
// Stripe itself cannot answer, the server applies the same record and says so
// (`source: 'record'`).
//
// Pure: no React, no network, no '@/' imports, so tests/unit/
// premium-billing.test.ts runs it under Node. The hook is src/hooks/usePremium.js.

/** How long one live answer is reused across screens. */
export const STATUS_TTL_MS = 60 * 1000;
/** How long a failed check waits before the next screen asks again. */
export const FAILED_TTL_MS = 10 * 1000;

/** The billing function's status answer, or null when the body is not one. */
export function parseStatus(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.premium !== 'boolean') return null;
  return {
    premium: body.premium,
    source: typeof body.source === 'string' ? body.source : 'stripe',
    manageable: body.manageable === true,
  };
}

/**
 * What the screens show.
 *
 * @param {{ premium: boolean, source: string, manageable: boolean } | null} live
 *   the server's answer for this account, or null when there is none
 * @param {string | null | undefined} record profiles.account_type
 * @returns {{ isPremium: boolean, manageable: boolean, from: 'server' | 'record' }}
 *   `manageable`: the account has a Stripe customer, so the billing portal
 *   can open (a Premium account always has one).
 */
export function premiumView(live, record) {
  if (live) {
    return { isPremium: live.premium, manageable: live.manageable || live.premium, from: 'server' };
  }
  const isPremium = record === 'premium';
  return { isPremium, manageable: isPremium, from: 'record' };
}

/**
 * What the Account section offers for managing a subscription.
 *
 *   'portal'   a button that opens the Stripe Customer Portal (web only)
 *   'website'  text saying to manage it on the GameFit website: the store
 *              apps may not sell or link to purchases (src/lib/platform.js,
 *              hidePurchases), so there is no button and no link
 *   'none'     nothing to manage
 */
export function billingEntry({ native, premium, manageable }) {
  if (!premium && !manageable) return 'none';
  return native ? 'website' : 'portal';
}

/**
 * One shared answer per account, so five screens opening in a row ask once.
 *
 * @param {() => Promise<unknown>} fetchStatus resolves to the function's body
 * @param {{ ttlMs?: number, failedTtlMs?: number, now?: () => number }} [options]
 */
export function createPremiumStatusStore(fetchStatus, options = {}) {
  const ttlMs = options.ttlMs ?? STATUS_TTL_MS;
  const failedTtlMs = options.failedTtlMs ?? FAILED_TTL_MS;
  const now = options.now ?? (() => Date.now());
  let entry = null; // { key, value, at }
  let inflight = null; // { key, promise }
  let latest = 0;
  const listeners = new Set();

  const fresh = (key) => entry && entry.key === key
    && now() - entry.at < (entry.value ? ttlMs : failedTtlMs);

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** The answer held for this key, or null. Stable between changes (useSyncExternalStore). */
    get(key) {
      return key && entry && entry.key === key ? entry.value : null;
    },
    /** Ask the server unless a fresh answer for this key is held or on its way. */
    load(key, { force = false } = {}) {
      if (!key) return Promise.resolve(null);
      if (!force && fresh(key)) return Promise.resolve(entry.value);
      if (!force && inflight && inflight.key === key) return inflight.promise;
      const mine = ++latest;
      const promise = Promise.resolve()
        .then(fetchStatus)
        .then(parseStatus, () => null)
        .then((value) => {
          // An older request (another account, or before a refresh) never
          // overwrites a newer one.
          if (mine === latest) {
            entry = { key, value, at: now() };
            inflight = null;
            for (const listener of listeners) listener();
          }
          return value;
        });
      inflight = { key, promise };
      return promise;
    },
  };
}
