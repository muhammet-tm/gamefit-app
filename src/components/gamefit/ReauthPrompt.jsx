import React, { useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import GoogleIcon from '@/components/GoogleIcon';
import Turnstile from '@/components/Turnstile';
import { supabase, invokeFunction } from '@/api/supabase';
import { createReauthClient } from '@/api/reauth-client';
import { signInWithGoogle } from '@/lib/platform';
import {
  REAUTH_WINDOW_MINUTES, signInOptions, rememberPendingDeletion, clearPendingDeletion, reauthErrorMessage,
} from '@/lib/reauth';

/**
 * Signing in again inside the delete sheet, shown after delete-account
 * answered `reauthentication_required` (supabase/functions/_shared/reauth.ts).
 *
 * Password: the sign-in and the retried deletion both run on a short-lived
 * client of their own (src/api/reauth-client.js), so the app's session is not
 * replaced halfway through and this screen is not unmounted under the person.
 * The captcha token is spent by that sign-in, so the widget is reset after
 * every attempt, as on the login screen.
 *
 * Google: the page leaves for Google and comes back to Profile, which reopens
 * the sheet (src/lib/reauth.js marker). Nothing is deleted on arrival; the
 * person taps Delete Forever again, now with a fresh sign-in.
 *
 * An account made with Google has no password, so it is offered Google only.
 */
export default function ReauthPrompt({ userId, onDeleted, onCancel }) {
  const [authUser, setAuthUser] = useState(undefined);
  const [password, setPassword] = useState('');
  const [captchaToken, setCaptchaToken] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const captchaRef = useRef(null);

  useEffect(() => {
    let live = true;
    supabase.auth.getSession()
      .then(({ data }) => { if (live) setAuthUser(data?.session?.user ?? null); })
      .catch(() => { if (live) setAuthUser(null); });
    return () => { live = false; };
  }, []);

  if (authUser === undefined) return null;
  const ways = signInOptions(authUser);
  const email = authUser?.email ?? '';

  const deleteWithPassword = async (e) => {
    e.preventDefault();
    if (!password) {
      setError('Enter your password.');
      return;
    }
    if (!captchaToken) {
      setError('Please wait a moment for the security check to finish, then try again.');
      return;
    }
    setBusy(true);
    setError('');
    const client = createReauthClient();
    let signedIn = false;
    try {
      const { data, error: signInError } = await client.auth.signInWithPassword({
        email, password, options: { captchaToken },
      });
      if (signInError) throw new Error(reauthErrorMessage(signInError));
      signedIn = true;
      if (data?.user?.id !== userId) {
        throw new Error('That sign-in is for a different account, so nothing was deleted.');
      }
      await invokeFunction('delete-account', { confirm: 'DELETE' }, client);
      signedIn = false; // the account and its sessions are gone
      setPassword('');
      await onDeleted();
    } catch (err) {
      setError(err.message || 'Could not delete the account. Please try again.');
    } finally {
      // End the short-lived session on the server too (scope 'local' ends this
      // session only; the default, 'global', would also sign the app out).
      if (signedIn) await client.auth.signOut({ scope: 'local' }).catch(() => {});
      captchaRef.current?.reset();
      setBusy(false);
    }
  };

  const continueWithGoogle = () => {
    setError('');
    rememberPendingDeletion(window.sessionStorage, userId);
    signInWithGoogle({ returnTo: '/profile', reauth: true }).catch((err) => {
      clearPendingDeletion(window.sessionStorage);
      setError(err.message || 'Could not open Google sign-in. Please try again.');
    });
  };

  const inputStyle = { backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' };

  return (
    <section aria-labelledby="reauth-heading" className="mb-1">
      <div className="flex items-start gap-2.5 mb-3">
        <KeyRound size={18} aria-hidden="true" className="flex-shrink-0 mt-0.5" style={{ color: 'var(--gf-text-primary)' }} />
        <div>
          <h3 id="reauth-heading" className="font-heading font-black text-base" style={{ color: 'var(--gf-text-primary)' }}>
            Sign in again to delete
          </h3>
          <p className="font-body text-sm mt-0.5" style={{ color: 'var(--gf-text-secondary)' }}>
            For your security, deleting your account needs a sign-in from the last {REAUTH_WINDOW_MINUTES} minutes.
            {ways.password && email ? <> You are signed in as <span style={{ color: 'var(--gf-text-primary)' }}>{email}</span>.</> : null}
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="mb-3 px-4 py-3 rounded-xl text-sm font-body"
          style={{ backgroundColor: 'rgba(239,68,68,0.1)', color: 'var(--gf-error)', border: '1px solid rgba(239,68,68,0.3)' }}>
          {error}
        </div>
      )}

      {ways.password && (
        <form onSubmit={deleteWithPassword} className="space-y-3" noValidate>
          <div>
            <label htmlFor="reauth-password" className="block font-body text-xs font-medium mb-1.5" style={{ color: 'var(--gf-text-secondary)' }}>
              Password
            </label>
            <input id="reauth-password" type="password" autoComplete="current-password" value={password}
              onChange={(e) => setPassword(e.target.value)} disabled={busy}
              className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none" style={inputStyle} />
          </div>
          <Turnstile ref={captchaRef} className="flex justify-center" onToken={setCaptchaToken}
            onError={() => setError('The security check could not load. Disable any ad blocker and refresh.')} />
          <div className="flex gap-3">
            <button type="button" onClick={onCancel} disabled={busy}
              className="flex-1 py-3.5 rounded-xl font-heading font-black text-base"
              style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-secondary)' }}>Cancel</button>
            <button type="submit" disabled={busy}
              className="flex-1 py-3.5 rounded-xl font-heading font-black text-base"
              style={{ backgroundColor: 'var(--gf-error)', color: 'var(--gf-on-error)' }}>
              {busy ? 'Deleting…' : 'Sign in and delete'}
            </button>
          </div>
        </form>
      )}

      {ways.google && (
        <div className={ways.password ? 'mt-4' : ''}>
          {ways.password && (
            <div className="flex items-center gap-3 mb-3">
              <div className="flex-1 h-px" style={{ backgroundColor: 'var(--gf-border)' }} />
              <span className="text-xs font-body" style={{ color: 'var(--gf-text-secondary)' }}>or</span>
              <div className="flex-1 h-px" style={{ backgroundColor: 'var(--gf-border)' }} />
            </div>
          )}
          {!ways.password && (
            <p className="font-body text-sm mb-3" style={{ color: 'var(--gf-text-secondary)' }}>
              Your account signs in with Google. Continue with Google, and you come back here to finish.
            </p>
          )}
          <button type="button" onClick={continueWithGoogle} disabled={busy}
            className="w-full py-3.5 rounded-xl font-body font-medium text-sm flex items-center justify-center gap-2"
            style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' }}>
            <GoogleIcon className="w-5 h-5" />
            Continue with Google
          </button>
          {!ways.password && (
            <button type="button" onClick={onCancel}
              className="w-full mt-3 py-3.5 rounded-xl font-heading font-black text-base"
              style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-secondary)' }}>Cancel</button>
          )}
        </div>
      )}
    </section>
  );
}
