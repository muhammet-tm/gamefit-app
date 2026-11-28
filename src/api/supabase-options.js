// Options for the Supabase client, as a pure function so it can be tested
// without a browser, a build, or any environment variable.

/**
 * @param {boolean} isNative true inside the Capacitor Android/iOS shells
 * @returns {object | undefined} the third argument of createClient()
 *
 * Why PKCE on native, and only there.
 *
 * Supabase has two sign-in flows. The default ("implicit") sends the session
 * back in the URL fragment: ...#access_token=... The other ("pkce") sends a
 * one-time ?code=..., which the app exchanges for a session using a secret it
 * kept on the device since the sign-in started.
 *
 * Native. Google sign-in leaves the app, opens the system browser, and comes
 * back through the deep link online.gamefit.app://auth-callback. The handler
 * in src/lib/platform.js reads ?code= from that link and calls
 * exchangeCodeForSession(). With the default flow there is no code in the
 * link, only tokens in a fragment the handler never reads, so the sign-in
 * could not complete. PKCE is also the right flow for a deep link on its own
 * merits: any app on the phone that registers the same URL scheme can receive
 * the link, and with PKCE what it receives is a code that is useless without
 * the verifier stored inside this app.
 *
 * Web. Left exactly as it was: no options at all, the default flow. With PKCE
 * the verifier lives in the browser that started the flow, so an email
 * confirmation or password-reset link opened in a different browser or on a
 * different device (which is what people do: sign up on a laptop, open the
 * mail on a phone) would fail to exchange. The implicit flow has no such
 * requirement, and the web app's existing links depend on it.
 */
export function supabaseClientOptions(isNative) {
  return isNative ? { auth: { flowType: 'pkce' } } : undefined;
}
