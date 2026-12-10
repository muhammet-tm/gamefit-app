// GameFit's single gateway to the backend (Supabase).
// Everything the app knows about the server goes through this file.
import { createClient } from '@supabase/supabase-js';
import { Capacitor } from '@capacitor/core';
import { supabaseClientOptions } from './supabase-options.js';
import { defaultAuthStorageKey, makeSessionUrlGuard } from './session-url-guard.js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!url || !anonKey) {
  console.error(
    'Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY — copy .env.example to .env.local and fill them in.',
  );
}

// PKCE in the native shells only; the web keeps the default flow, with a guard
// on which sign-in links it accepts. The reasons are in ./supabase-options.js.
const isNative = Capacitor.isNativePlatform();
export const supabase = createClient(
  url, anonKey, supabaseClientOptions(isNative, isNative ? undefined : makeSessionUrlGuard({ storageKey: defaultAuthStorageKey(url) })),
);

/**
 * Current user's auth record merged with their profile row, or null when
 * logged out. Shape stays close to the old `base44.auth.me()` so existing
 * screens keep working: { id, email, full_name, ...profile fields }.
 */
export async function getMe() {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  return {
    id: user.id,
    email: user.email,
    ...(profile ?? {}),
    full_name:
      profile?.full_name ||
      user.user_metadata?.full_name ||
      user.user_metadata?.name ||
      '',
    // Sign-up details waiting to be copied into the profile (see
    // src/lib/signupProfile.js). Null once they have been copied.
    signup_profile: user.user_metadata?.signup_profile ?? null,
  };
}

/** Update the caller's own profile row (only user-editable columns succeed). */
export async function updateProfile(fields) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not logged in');
  const { error } = await supabase.from('profiles').update(fields).eq('id', user.id);
  if (error) throw new Error(error.message);
}

/**
 * Call an Edge Function and normalize errors: failed responses throw an Error
 * carrying the server's JSON body (message, premium_required, ...) so screens
 * can show friendly messages.
 *
 * `options.method: 'GET'` sends no body (a read, such as the billing
 * function's Premium status); `options.timeout` gives up after that many
 * milliseconds and throws like any other failure.
 */
export async function invokeFunction(name, body = {}, client = supabase, options = {}) {
  // `client` is the app's own unless a caller signed in on a separate,
  // short-lived one (src/api/reauth-client.js) and must call with that session.
  const request = options.method === 'GET' ? { method: 'GET' } : { body };
  if (options.timeout) request.timeout = options.timeout;
  const { data, error } = await client.functions.invoke(name, request);
  if (error) {
    let details = {};
    try {
      if (error.context && typeof error.context.json === 'function') {
        details = await error.context.json();
      }
    } catch { /* body not JSON */ }
    const err = new Error(details.message || details.error || error.message || 'Request failed');
    Object.assign(err, details);
    throw err;
  }
  return data;
}

/**
 * Store the difficulty rating a user gave one of the coach's plans or answers.
 * The server reads these back (never anything the client sends with a coaching
 * request) to adapt later coaching.
 *
 * Only the two fields below are sent on purpose: the database fills in the
 * user id and the timestamp itself and refuses a client that tries to set
 * either. Throws on error; callers decide whether that matters.
 *
 * @param {'plan'|'chat'|'nutrition'} requestType
 * @param {'too_easy'|'just_right'|'too_hard'} rating
 */
export async function saveCoachFeedback(requestType, rating) {
  const { error } = await supabase
    .from('coach_feedback')
    .insert({ request_type: requestType, rating });
  if (error) throw new Error(error.message);
}

/** Call a database function (RPC); throws on error. */
export async function callRpc(name, params = {}) {
  const { data, error } = await supabase.rpc(name, params);
  if (error) {
    // Postgres exception messages read fine for users ("not enough coins");
    // strip the noisy prefix if present.
    throw new Error(error.message?.replace(/^.*?: /, '') || 'Request failed');
  }
  return data;
}
