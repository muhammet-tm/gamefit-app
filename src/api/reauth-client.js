// A short-lived Supabase client for signing in again before an account is
// deleted (src/components/gamefit/ReauthPrompt.jsx).
//
// Why not the app's own client (./supabase.js, which stays the only client
// the app runs on): a password sign-in there replaces the app's session and
// fires SIGNED_IN, and AuthContext answers that by showing its loading screen,
// which unmounts the Profile screen while the deletion is still in flight, so
// an error from it would land on nothing. This client lives in memory only:
// it stores no session, refreshes nothing, reads nothing from the URL, and
// shares no storage key or broadcast channel with the app's client, so the
// app never sees it. tests/unit/reauth.test.ts pins those options.
import { createClient } from '@supabase/supabase-js';

export function createReauthClient() {
  return createClient(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_ANON_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: 'gamefit-reauth',
      },
    },
  );
}
