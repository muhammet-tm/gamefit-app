import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Check, ChevronDown, Eye, EyeOff, Lock, Mail, MailCheck, User } from 'lucide-react';
import { useGameFit } from '@/lib/GameFitContext';
import { supabase, updateProfile } from '@/api/supabase';
import { track } from '@/lib/analytics';
import { signInWithGoogle } from '@/lib/platform';
import { safeReturnPath } from '@/lib/returnPath';
import { SIGNUP_PROFILE_KEY, signupProfileMetadata } from '@/lib/signupProfile';
import GoogleIcon from '@/components/GoogleIcon';
import Turnstile from '@/components/Turnstile';
import { Wordmark } from '@/components/brand/Logo';
import CoachPup from '@/components/brand/CoachPup';

const FITNESS_GOALS = ['Lose Weight', 'Build Muscle', 'Improve Endurance', 'Stay Active', 'General Fitness'];

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  // The page a signed-out visitor tried to open (set by RequireSession).
  const returnTo = safeReturnPath(location.state?.from);
  const { login } = useGameFit();

  // Someone who is already signed in has nothing to do here, so they go on
  // to the app. Before, a signed-in person who reached /login (the splash
  // sent them on a slow network) met the form again. Like RequireSession this
  // reads the stored session, not Auth over the network. The Profile screen's
  // sign-out says so in the router state: its sign-out is still finishing
  // when this screen opens, and the session it is removing must not send the
  // person straight back in.
  const justSignedOut = location.state?.signedOut === true;
  useEffect(() => {
    if (justSignedOut) return undefined;
    let live = true;
    supabase.auth.getSession().then(
      ({ data }) => { if (live && data?.session) navigate(returnTo, { replace: true }); },
      () => {},
    );
    return () => { live = false; };
    // Once, on arrival: a sign-in on this screen moves on by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [mode, setMode] = useState('login'); // 'login' | 'signup'
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({
    email: '', password: '', firstName: '', lastName: '', age: '', fitnessGoal: 'General Fitness'
  });

  const [error, setError] = useState('');
  const [confirmEmailSent, setConfirmEmailSent] = useState(false);
  // Set when the user arrives from the email-confirmation link
  const [emailVerified] = useState(() =>
    new URLSearchParams(window.location.search).get('verified') === '1');

  // Supabase enforces captcha on signInWithPassword and signUp. The token is
  // single-use, so every attempt — success or failure — resets the widget.
  const [captchaToken, setCaptchaToken] = useState(null);
  const captchaRef = useRef(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (mode === 'signup') {
      const age = parseInt(form.age, 10);
      if (!age || age < 16 || age > 100) {
        setError('You must be at least 16 years old to use GameFit.');
        return;
      }
    }

    if (!captchaToken) {
      setError('Please wait a moment for the security check to finish, then try again.');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'login') {
        const { error: err } = await supabase.auth.signInWithPassword({
          email: form.email,
          password: form.password,
          options: { captchaToken },
        });
        if (err) throw err;
        window.location.href = returnTo;
      } else {
        const { data, error: err } = await supabase.auth.signUp({
          email: form.email,
          password: form.password,
          options: {
            captchaToken,
            // The profile row cannot be written before the email is
            // confirmed (no session yet), so the details travel with the
            // account and the first signed-in load copies them across.
            data: {
              full_name: `${form.firstName} ${form.lastName}`.trim(),
              [SIGNUP_PROFILE_KEY]: signupProfileMetadata(form),
            },
            // Where the confirmation email's link lands. Must be in the
            // project's auth redirect allow-list (see LAUNCH_CHECKLIST).
            emailRedirectTo: `${window.location.origin}/login?verified=1`,
          },
        });
        if (err) throw err;
        track('signup_completed', { method: 'email' });
        if (data.session) {
          // signed in immediately — save the extra signup fields
          await updateProfile({
            first_name: form.firstName,
            last_name: form.lastName,
            age: parseInt(form.age, 10),
            fitness_goal: form.fitnessGoal,
          }).catch(() => {});
          navigate('/onboarding', { replace: true });
        } else {
          // email confirmation required first
          setConfirmEmailSent(true);
        }
      }
    } catch (err) {
      const msg = err.message === 'Invalid login credentials'
        ? 'Wrong email or password. Please try again.'
        : err.message || 'Something went wrong. Please try again.';
      setError(msg);
    } finally {
      setLoading(false);
      // Supabase redeems the token when it verifies it, so it cannot be sent
      // twice. Without this reset, a mistyped password makes every subsequent
      // attempt fail with an unrelated captcha error.
      captchaRef.current?.reset();
    }
  };

  const inputCls = "w-full px-4 py-3 rounded-xl font-body text-sm outline-none transition-all";
  const inputStyle = { backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' };

  return (
    <main className="min-h-screen flex flex-col items-center justify-center px-5 py-10"
      style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <motion.div
        className="w-full max-w-sm"
        initial={{ opacity: 0, y: 30 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
      >
        {/* Logo.
            The lettering is the drawn wordmark, not Archivo set in caps. They
            are not the same shapes — the real mark has chamfered corners, a
            pointed A and a deep M vertex — so setting it in the UI font here
            meant the sign-in screen showed a near-miss of the brand while the
            favicon in the same tab showed the real one.

            The coach pup is decorative: the wordmark below already names the
            heading, and a second accessible name would be read out too. */}
        <div className="flex flex-col items-center mb-8">
          <CoachPup pose="wave" size={84} settle={2400} decorative className="mb-3" />
          <h1>
            <Wordmark height={34} title="GameFit" />
          </h1>
          {/* mt-3, not mt-1: the drawn wordmark has no descender or line-box
              below its baseline the way the old text heading did, so the
              tagline sat almost flush against the lettering. */}
          <p className="font-body text-sm mt-3" style={{ color: 'var(--gf-text-secondary)' }}>
            Fitness, Gamified.
          </p>
        </div>

        {/* Mode tabs.
            These are real tabs, not plain buttons. Previously the "Sign In"
            tab and the "Sign In" submit button were both buttons with the same
            accessible name on the same screen, so a screen reader announced
            two identical controls that do entirely different things. */}
        <div role="tablist" aria-label="Sign in or create an account"
          className="flex rounded-xl p-1 mb-6" style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
          {['login', 'signup'].map(m => (
            <button key={m} onClick={() => setMode(m)}
              type="button"
              role="tab"
              aria-selected={mode === m}
              className="flex-1 py-2.5 rounded-lg font-body font-medium text-sm transition-all"
              style={{
                backgroundColor: mode === m ? 'var(--gf-green)' : 'transparent',
                color: mode === m ? '#141416' : 'var(--gf-text-secondary)'
              }}>
              {m === 'login' ? 'Sign In' : 'Sign Up'}
            </button>
          ))}
        </div>

        {error && (
          <div role="alert" className="mb-3 px-4 py-3 rounded-xl text-sm font-body"
            style={{ backgroundColor: 'rgba(239,68,68,0.1)', color: 'var(--gf-error)', border: '1px solid rgba(239,68,68,0.3)' }}>
            {error}
          </div>
        )}

        {emailVerified && !confirmEmailSent && (
          <div className="mb-3 px-4 py-3 rounded-xl text-sm font-body text-center"
            style={{ backgroundColor: 'rgba(244, 176, 68,0.08)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-green)' }}>
            <Check size={15} strokeWidth={2.4} aria-hidden="true" className="inline-block align-[-2px] mr-1" /><span className="font-medium">Email verified!</span>{' '}
            <span style={{ color: 'var(--gf-text-secondary)' }}>Sign in below to start.</span>
          </div>
        )}

        {confirmEmailSent && (
          <div className="mb-3 px-4 py-4 rounded-xl text-sm font-body text-center"
            style={{ backgroundColor: 'rgba(244, 176, 68,0.08)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-green)' }}>
            <MailCheck size={26} strokeWidth={1.7} aria-hidden="true" className="mx-auto mb-2" />
            <p className="font-medium mb-1">Check your email!</p>
            <p style={{ color: 'var(--gf-text-secondary)' }}>
              We sent a confirmation link to <strong>{form.email}</strong>.
              Click it, then sign in here.
            </p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === 'signup' && (
            <>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <User size={16} className="absolute left-3 top-3.5" style={{ color: 'var(--gf-text-secondary)' }} />
                  <input className={inputCls} style={{ ...inputStyle, paddingLeft: 36 }}
                    aria-label="First name"
                    placeholder="First Name" value={form.firstName}
                    onChange={e => setForm(f => ({ ...f, firstName: e.target.value }))} required />
                </div>
                <div className="relative flex-1">
                  <input className={inputCls} style={inputStyle}
                    aria-label="Last name"
                    placeholder="Last Name" value={form.lastName}
                    onChange={e => setForm(f => ({ ...f, lastName: e.target.value }))} required />
                </div>
              </div>
              <input className={inputCls} style={inputStyle} type="number" placeholder="Age"
                aria-label="Age"
                value={form.age} onChange={e => setForm(f => ({ ...f, age: e.target.value }))} required />
              <div className="relative">
                <select className={inputCls} style={{ ...inputStyle, appearance: 'none' }}
                  aria-label="Fitness goal"
                  value={form.fitnessGoal} onChange={e => setForm(f => ({ ...f, fitnessGoal: e.target.value }))}>
                  {FITNESS_GOALS.map(g => <option key={g} value={g}>{g}</option>)}
                </select>
                <ChevronDown size={16} className="absolute right-3 top-3.5 pointer-events-none" style={{ color: 'var(--gf-text-secondary)' }} />
              </div>
            </>
          )}

          <div className="relative">
            <Mail size={16} className="absolute left-3 top-3.5" style={{ color: 'var(--gf-text-secondary)' }} />
            <input className={inputCls} style={{ ...inputStyle, paddingLeft: 36 }}
              aria-label="Email address" autoComplete="email"
              type="email" placeholder="Email address" value={form.email}
              onChange={e => setForm(f => ({ ...f, email: e.target.value }))} required />
          </div>

          <div className="relative">
            <Lock size={16} className="absolute left-3 top-3.5" style={{ color: 'var(--gf-text-secondary)' }} />
            <input className={inputCls} style={{ ...inputStyle, paddingLeft: 36, paddingRight: 40 }}
              aria-label="Password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              type={showPass ? 'text' : 'password'} placeholder="Password" value={form.password}
              onChange={e => setForm(f => ({ ...f, password: e.target.value }))} required />
            <button type="button" onClick={() => setShowPass(s => !s)}
              aria-label={showPass ? 'Hide password' : 'Show password'}
              className="absolute right-3 top-3" style={{ color: 'var(--gf-text-secondary)' }}>
              {showPass ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            </button>
          </div>

          {/* Rendered for both modes: Supabase enforces captcha on sign-in and
              sign-up alike. In Managed mode this usually resolves silently. */}
          <Turnstile
            ref={captchaRef}
            className="flex justify-center pt-1"
            onToken={setCaptchaToken}
            onError={() =>
              setError('The security check could not load. Disable any ad blocker and refresh.')}
          />

          {mode === 'login' && (
            <div className="text-right">
              <button type="button" onClick={() => navigate('/forgot-password')}
                className="text-sm font-body" style={{ color: 'var(--gf-gold-text)' }}>
                Forgot Password?
              </button>
            </div>
          )}

          <button type="submit" disabled={loading}
            className="gf-cta w-full py-4 rounded-xl font-heading font-black text-lg mt-2 transition-all active:scale-95"
            style={{ opacity: loading ? 0.7 : 1 }}>
            {loading ? 'Please wait...' : (mode === 'login' ? 'Sign In' : 'Create Account')}
          </button>
        </form>

        <div className="flex items-center gap-3 my-4">
          <div className="flex-1 h-px" style={{ backgroundColor: 'var(--gf-border)' }} />
          <span className="text-xs font-body" style={{ color: 'var(--gf-text-secondary)' }}>or continue with</span>
          <div className="flex-1 h-px" style={{ backgroundColor: 'var(--gf-border)' }} />
        </div>

        <button
          className="w-full py-3.5 rounded-xl font-body font-medium text-sm flex items-center justify-center gap-2 transition-all active:scale-95"
          style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' }}
          onClick={() => signInWithGoogle().catch(err => setError(err.message))}
        >
          <GoogleIcon className="w-5 h-5" />
          Continue with Google
        </button>
      </motion.div>
    </main>
  );
}