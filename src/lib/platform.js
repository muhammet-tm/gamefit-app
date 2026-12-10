// Platform detection + native-shell behaviors for the App Store / Play builds.
//
// Store compliance model (v1):
//   - Purchases: Apple 3.1.1 and Google Play's billing policy require their
//     own in-app purchase systems for digital subscriptions bought *inside*
//     the native apps. GameFit v1 therefore HIDES all purchase UI on native
//     builds (the compliant "reader" pattern — Netflix/Spotify model).
//     Subscribing happens on the web; premium unlocks everywhere via login.
//     The native apps must NOT link out to the purchase page.
//   - OAuth: Google blocks sign-in inside embedded webviews, so native builds
//     open the system browser and return via the gamefit:// deep link.
import { Capacitor } from '@capacitor/core';
import { supabase } from '@/api/supabase';
import { anyPendingDeletion } from '@/lib/reauth';
import { rememberOAuthStart } from '@/api/session-url-guard';

export const isNative = Capacitor.isNativePlatform();
export const platform = Capacitor.getPlatform(); // 'web' | 'ios' | 'android'

/** True when purchase/upgrade UI must be hidden (store billing rules). */
export const hidePurchases = isNative;

/**
 * Where a web Google sign-in may land. Profile is there for signing in again
 * before an account is deleted (src/lib/reauth.js); anything else lands on
 * the dashboard, so no caller can turn this into an open redirect. Supabase
 * only honours a path its Redirect URLs allow (LAUNCH_CHECKLIST.md 5b).
 */
const GOOGLE_RETURN_PATHS = new Set(['/dashboard', '/profile']);

/**
 * Google sign-in that works everywhere:
 * web → normal redirect; native → system browser + deep-link return.
 * `returnTo` picks the screen the web sign-in comes back to; the native
 * return path is chosen by the deep-link handler below.
 */
export async function signInWithGoogle({ returnTo = '/dashboard', reauth = false } = {}) {
  // Signing in again before deleting the account: Google is asked to show its
  // account chooser instead of silently reusing the signed-in Google account,
  // so the step is a deliberate choice on that device. Google offers no way to
  // demand its password again (its own guidance is to read auth_time instead),
  // so this is the most a Google sign-in can ask for.
  const queryParams = reauth ? { prompt: 'select_account' } : undefined;
  if (!isNative) {
    const path = GOOGLE_RETURN_PATHS.has(returnTo) ? returnTo : '/dashboard';
    // The return to this tab is only accepted with this marker (src/api/session-url-guard.js).
    rememberOAuthStart(window.sessionStorage);
    return supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}${path}`, ...(queryParams ? { queryParams } : {}) },
    });
  }

  const { Browser } = await import('@capacitor/browser');
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: 'online.gamefit.app://auth-callback',
      skipBrowserRedirect: true,
      ...(queryParams ? { queryParams } : {}),
    },
  });
  if (error) throw error;
  await Browser.open({ url: data.url, windowName: '_self' });
}

/**
 * Native bootstrap: listen for the OAuth deep link, exchange the code for a
 * session, style the status bar, and hide the splash once mounted.
 * Call once from main.jsx; a no-op on the web.
 */
export async function initNativeShell() {
  if (!isNative) return;

  const [{ App }, { Browser }, { SplashScreen }, { StatusBar, Style }] = await Promise.all([
    import('@capacitor/app'),
    import('@capacitor/browser'),
    import('@capacitor/splash-screen'),
    import('@capacitor/status-bar'),
  ]);

  App.addListener('appUrlOpen', async ({ url }) => {
    if (!url?.startsWith('online.gamefit.app://auth-callback')) return;
    try {
      await Browser.close().catch(() => {});
      const params = new URL(url.replace('online.gamefit.app://', 'https://gamefit.online/')).searchParams;
      const code = params.get('code');
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        // Back to Profile when the sign-in was the one asked for before
        // deleting the account; Profile checks the marker belongs to this user.
        if (!error) window.location.href = anyPendingDeletion(window.sessionStorage) ? '/profile' : '/dashboard';
      }
    } catch (e) {
      console.error('OAuth deep-link handling failed:', e);
    }
  });

  try {
    await StatusBar.setStyle({ style: Style.Dark });
    if (platform === 'android') await StatusBar.setBackgroundColor({ color: '#141416' });
  } catch { /* status bar not critical */ }

  setTimeout(() => SplashScreen.hide().catch(() => {}), 400);
}
