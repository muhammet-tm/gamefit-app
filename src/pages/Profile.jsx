import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Bell, Check, ChevronRight, CreditCard, LogOut, Moon, Shield, Sun, Trash2, Zap } from 'lucide-react';
import ActionSheet, { SelectTrigger } from '@/components/gamefit/ActionSheet';
import ScreenHeader from '@/components/gamefit/ScreenHeader';
import ScreenTransition from '@/components/gamefit/ScreenTransition';
import { useGameFit } from '@/lib/GameFitContext';
import { pluralize } from '@/lib/plural';
import { invokeFunction } from '@/api/supabase';
import { validate, profileSchema } from '@/lib/validation';
import { getRank } from '@/lib/ranks';
import RankEmblem from '@/components/gamefit/RankEmblem';
import BottomNav from '@/components/gamefit/BottomNav';
import PremiumModal from '@/components/gamefit/PremiumModal';
import BadgeGrid from '@/components/gamefit/BadgeGrid';
import PersonalRecords from '@/components/gamefit/PersonalRecords';
import ReauthPrompt from '@/components/gamefit/ReauthPrompt';
import { isReauthRequired, hasPendingDeletion, clearPendingDeletion } from '@/lib/reauth';
import { format } from 'date-fns';
import { track } from '@/lib/analytics';
import { usePremium } from '@/hooks/usePremium';
import { billingEntry } from '@/lib/premiumStatus';
import { hidePurchases } from '@/lib/platform';

const FITNESS_GOALS = ['Lose Weight', 'Build Muscle', 'Improve Endurance', 'Stay Active', 'General Fitness'];

// After Stripe Checkout the webhook that makes the account premium usually
// lands a few seconds after this page loads, so the profile is read again
// every 2 s, at most 10 times (20 s), until it says premium.
const PREMIUM_POLL_MS = 2000;
const PREMIUM_POLL_TRIES = 10;

// The edit form's fields, from the loaded profile.
const formFrom = (user) => ({
  first_name: user.first_name,
  last_name: user.last_name,
  fitness_goal: user.fitness_goal,
  age: user.age || '',
  height_cm: user.height_cm || '',
  weight_kg: user.weight_kg || '',
});

export default function Profile() {
  const navigate = useNavigate();
  const [awaitingPremium, setAwaitingPremium] = useState(false);
  React.useEffect(() => {
    if (new URLSearchParams(window.location.search).get('premium') === 'success') {
      track('upgrade_completed');
      window.history.replaceState({}, '', '/profile');
      setAwaitingPremium(true);
    }
  }, []);
  const {
    user, updateUser, logout, theme, toggleTheme, workouts, workoutCount, refreshUser, applyServerBadges,
  } = useGameFit();
  const [showPremium, setShowPremium] = useState(false);
  const [showLogout, setShowLogout] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  // The server refused for want of a recent sign-in: the sheet asks for one.
  const [needsReauth, setNeedsReauth] = useState(false);
  // Back from signing in with Google to finish a deletion (src/lib/reauth.js).
  const [resumedDeletion, setResumedDeletion] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(() => formFrom(user));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [formError, setFormError] = useState('');
  const [showGoalSheet, setShowGoalSheet] = useState(false);
  // The profile is loaded once the user has an id. Before that every field
  // is a placeholder, and saving them would write a blank last name and the
  // default goal over the real ones.
  const profileLoaded = Boolean(user.id);

  // Outside editing the form mirrors the profile, so a cold load of /profile
  // fills in once the profile arrives, and Edit always starts from it.
  React.useEffect(() => {
    if (!editing) setForm(formFrom(user));
  }, [user, editing]);

  // The server's live answer, not account_type alone (src/lib/premiumStatus.js).
  const { isPremium, manageable } = usePremium();
  // Web: a button to the Stripe Customer Portal. Store apps: text only, since
  // they may not link to purchases (src/lib/platform.js).
  const manageEntry = billingEntry({ native: hidePurchases, premium: isPremium, manageable });
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState('');

  React.useEffect(() => {
    if (!awaitingPremium) return undefined;
    if (isPremium) {
      setAwaitingPremium(false);
      return undefined;
    }
    let cancelled = false;
    let tries = 0;
    let timer;
    const poll = async () => {
      tries += 1;
      await refreshUser();
      if (cancelled) return;
      if (tries >= PREMIUM_POLL_TRIES) setAwaitingPremium(false);
      else timer = setTimeout(poll, PREMIUM_POLL_MS);
    };
    timer = setTimeout(poll, PREMIUM_POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [awaitingPremium, isPremium, refreshUser]);

  const bmi =form.height_cm && form.weight_kg
    ? (parseFloat(form.weight_kg) / Math.pow(parseFloat(form.height_cm) / 100, 2)).toFixed(1)
    : '—';

  const rank = getRank(user.current_level);
  const title = rank.display;
  const joinedDate = user.joined_at ? format(new Date(user.joined_at), 'MMM yyyy') : 'Jan 2024';

  const startEditing = () => {
    if (!profileLoaded) return;
    setForm(formFrom(user));
    setFormError('');
    setEditing(true);
  };

  const handleSave = async () => {
    setFormError('');
    const res = validate(profileSchema, {
      first_name: form.first_name,
      last_name: form.last_name || '',
      age: form.age,
      height_cm: form.height_cm,
      weight_kg: form.weight_kg,
    });
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    // "Saved" only once the server has it. updateUser() puts the old profile
    // back and throws when the write fails; the form stays open with the error.
    setSaving(true);
    try {
      // Explicitly whitelist only safe profile fields — never spread form directly
      await updateUser({
        ...res.data,
        fitness_goal: form.fitness_goal,
        bmi: parseFloat(bmi) || user.bmi,
      });
    } catch (err) {
      setFormError(err?.message || 'Could not save your profile. Please try again.');
      return;
    } finally {
      setSaving(false);
    }
    setSaved(true);
    setEditing(false);
    setTimeout(() => setSaved(false), 2000);
  };

  // Cancel, change the card, or read invoices: Stripe's own portal, for this
  // account's customer only (supabase/functions/billing). It returns to
  // /profile. The button stays busy while the browser leaves.
  const openPortal = async () => {
    const tryAgain = 'Could not open subscription management. Please try again.';
    setPortalLoading(true);
    setPortalError('');
    try {
      const res = await invokeFunction('billing', { action: 'portal' });
      if (typeof res?.url === 'string' && res.url.startsWith('https://')) {
        window.location.assign(res.url);
        return;
      }
      setPortalError(tryAgain);
    } catch (err) {
      // The function's own refusals carry `error` and a sentence for people
      // in `message`. Anything else (no connection, a gateway page) would
      // read "Edge Function returned a non-2xx status code", so it gets the
      // plain sentence instead.
      setPortalError(err?.error && err?.message ? err.message : tryAgain);
    }
    setPortalLoading(false);
  };

  const handleLogout = () => {
    logout();
    // signedOut: the sign-out is still finishing, so /login must not take
    // the session it is removing as a reason to send the person back in.
    navigate('/login', { replace: true, state: { signedOut: true } });
  };

  // Back from a Google sign-in that was asked for before deleting: reopen the
  // sheet once this account has loaded. Nothing is deleted until the person
  // taps Delete Forever again. The marker is checked only with a real id,
  // because a check without one would discard it as another account's.
  const resumeChecked = React.useRef(false);
  React.useEffect(() => {
    if (resumeChecked.current || !user.id) return;
    resumeChecked.current = true;
    if (hasPendingDeletion(window.sessionStorage, user.id)) {
      setResumedDeletion(true);
      setShowDelete(true);
    }
  }, [user.id]);

  const closeDelete = () => {
    setShowDelete(false);
    setNeedsReauth(false);
    setResumedDeletion(false);
    setDeleteError('');
    clearPendingDeletion(window.sessionStorage);
  };

  const finishDeletion = async () => {
    clearPendingDeletion(window.sessionStorage);
    await logout();
    navigate('/login', { replace: true });
  };

  // Permanent server-side deletion (required by Apple/Google policies and
  // GDPR/PDPL). Cancels any subscription, wipes all data, removes the login.
  // The server also requires a sign-in from the last 10 minutes and answers
  // `reauthentication_required` otherwise; the sheet then asks for one.
  const handleDeleteAccount = async () => {
    setDeleting(true);
    setDeleteError('');
    try {
      await invokeFunction('delete-account', { confirm: 'DELETE' });
      await finishDeletion();
    } catch (err) {
      if (isReauthRequired(err)) {
        setNeedsReauth(true);
        setResumedDeletion(false);
      } else {
        setDeleteError(err.message || 'Could not delete the account. Please try again.');
      }
      setDeleting(false);
    }
  };

  const inputCls = "w-full px-4 py-3 rounded-xl font-body text-sm outline-none";
  const inputStyle = { backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' };

  const stats = [
    { label: 'Total XP', value: user.total_xp.toLocaleString() },
    // The server's count; `workouts` is only the newest 20.
    { label: 'Total Workouts', value: workoutCount ?? workouts.length },
    { label: 'Best Streak', value: pluralize(user.best_streak, 'day') },
    { label: 'Current Streak', value: pluralize(user.current_streak, 'day') },
    { label: 'Coin Balance', value: Number(user.coins || 0).toLocaleString() },
  ];

  return (
    <>
    <main className="min-h-screen pb-48" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <ScreenTransition direction="forward">
      <ScreenHeader 
        title={`${user.first_name} ${user.last_name}`}
        subtitle={`${title} · Since ${joinedDate}`}
        showBackButton={false}
        rightAction={
          <div className="flex items-center gap-2">
            {isPremium && (
              <span className="flex items-center gap-1 px-2 py-1 rounded-lg font-body text-xs font-bold"
                style={{ backgroundColor: 'rgba(244,176,68,0.16)', color: 'var(--gf-gold-text)' }}>
                <Zap size={12} strokeWidth={2.6} aria-hidden="true" />PRO
              </span>
            )}
            <RankEmblem level={user.current_level} size={30} />
          </div>
        }
      />

      <div className="px-5 pt-5 space-y-5">
        {/* Theme toggle */}
        <div className="rounded-2xl px-4 py-3 flex items-center justify-between"
          style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
          <div className="flex items-center gap-3">
            {theme === 'dark' ? <Moon size={18} color="var(--gf-gold-text)" /> : <Sun size={18} color="var(--gf-ember-text)" />}
            <span className="font-body font-medium text-sm" style={{ color: 'var(--gf-text-primary)' }}>
              {theme === 'dark' ? 'Dark Mode' : 'Light Mode'}
            </span>
          </div>
          {/* A switch, named and with its state, so a screen reader hears
              "Dark mode, switch, on" instead of an unnamed button. */}
          <button onClick={toggleTheme} type="button" role="switch"
            aria-checked={theme === 'dark'} aria-label="Dark mode"
            className="relative w-12 h-6 rounded-full transition-all"
            style={{ backgroundColor: theme === 'dark' ? 'var(--gf-purple)' : 'var(--gf-green)' }}>
            <motion.div className="absolute top-1 w-4 h-4 rounded-full bg-white"
              animate={{ left: theme === 'dark' ? 26 : 4 }} transition={{ type: 'spring', damping: 15 }} />
          </button>
        </div>

        {/* Profile fields */}
        <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid var(--gf-border)', backgroundColor: 'var(--gf-bg-surface)' }}>
          <div className="flex items-center justify-between px-4 py-3" style={{ borderBottom: '1px solid var(--gf-border)' }}>
            <h2 className="font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>Profile</h2>
            <button onClick={() => editing ? handleSave() : startEditing()}
              disabled={saving || !profileLoaded}
              className="px-4 py-1.5 rounded-xl font-body text-sm font-medium transition-all"
              style={{ backgroundColor: editing ? 'var(--gf-green)' : 'var(--gf-bg-elevated)', color: editing ? '#141416' : 'var(--gf-text-secondary)', opacity: saving || !profileLoaded ? 0.6 : 1 }}>
              {saved ? 'Saved' : saving ? 'Saving…' : editing ? 'Save' : 'Edit'}
            </button>
          </div>
          <div className="p-4 space-y-3">
            {formError && editing && (
              <div className="px-4 py-3 rounded-xl text-sm font-body"
                style={{ backgroundColor: 'rgba(239,68,68,0.1)', color: 'var(--gf-error)', border: '1px solid rgba(239,68,68,0.3)' }}>
                {formError}
              </div>
            )}
            {/* Each caption is a real <label> tied to its input, so the field
                has a name. They were paragraphs, which axe reported as five
                unlabeled form fields. */}
            <div className="flex gap-3">
              {['first_name', 'last_name'].map(k => (
                <div key={k} className="flex-1">
                  <label htmlFor={`profile-${k}`} className="block font-body text-xs mb-1" style={{ color: 'var(--gf-text-secondary)' }}>
                    {k === 'first_name' ? 'First Name' : 'Last Name'}
                  </label>
                  <input id={`profile-${k}`} className={inputCls} style={{ ...inputStyle, opacity: editing ? 1 : 0.7 }}
                    autoComplete={k === 'first_name' ? 'given-name' : 'family-name'}
                    disabled={!editing} value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} />
                </div>
              ))}
            </div>

            <div>
                <p className="font-body text-xs mb-1" style={{ color: 'var(--gf-text-secondary)' }}>Fitness Goal</p>
                <SelectTrigger 
                  value={form.fitness_goal}
                  label="Select goal"
                  onClick={() => editing && setShowGoalSheet(true)}
                  disabled={!editing}
                />
              </div>

            <div className="grid grid-cols-3 gap-3">
              {[['age', 'Age'], ['height_cm', 'Height (cm)'], ['weight_kg', 'Weight (kg)']].map(([k, label]) => (
                <div key={k}>
                  <label htmlFor={`profile-${k}`} className="block font-body text-xs mb-1" style={{ color: 'var(--gf-text-secondary)' }}>{label}</label>
                  <input id={`profile-${k}`} type="number" className={inputCls} style={{ ...inputStyle, opacity: editing ? 1 : 0.7 }}
                    disabled={!editing} value={form[k]}
                    onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} />
                </div>
              ))}
            </div>

            <div className="px-4 py-2 rounded-xl flex items-center justify-between"
              style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
              <span className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>BMI (calculated)</span>
              <span className="font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>{bmi}</span>
            </div>
          </div>
        </div>

        {/* Stats */}
        <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid var(--gf-border)', backgroundColor: 'var(--gf-bg-surface)' }}>
          <div className="px-4 py-3" style={{ borderBottom: '1px solid var(--gf-border)' }}>
            <h2 className="font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>My Stats</h2>
          </div>
          <div className="grid grid-cols-2">
            {stats.map((s, i) => (
              <div key={i} className="p-4"
                style={{ borderBottom: i < 4 ? '1px solid var(--gf-border)' : 'none', borderRight: i % 2 === 0 ? '1px solid var(--gf-border)' : 'none' }}>
                <p className="font-body text-xs mb-1" style={{ color: 'var(--gf-text-secondary)' }}>{s.label}</p>
                <p className="font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>{s.value}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Personal records */}
        <PersonalRecords onBadges={applyServerBadges} />

        {/* Badges */}
        <BadgeGrid user={user} />

        {/* Account */}
        <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid var(--gf-border)', backgroundColor: 'var(--gf-bg-surface)' }}>
          <div className="px-4 py-3" style={{ borderBottom: '1px solid var(--gf-border)' }}>
            <h2 className="font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>Account</h2>
          </div>

          {!isPremium ? (
            <button onClick={() => navigate('/premium')}
              className="w-full px-4 py-3.5 flex items-center justify-between transition-all"
              style={{ borderBottom: '1px solid var(--gf-border)' }}>
              <div className="flex items-center gap-3">
                <Zap size={18} strokeWidth={2.1} aria-hidden="true" />
                <span className="font-body font-semibold text-sm" style={{ color: 'var(--gf-gold-text)' }}>Upgrade to Premium</span>
              </div>
              <ChevronRight size={16} color="var(--gf-gold-text)" />
            </button>
          ) : (
            <div className="px-4 py-3.5 flex items-center gap-3"
              style={{ borderBottom: '1px solid var(--gf-border)' }}>
              <Check size={18} strokeWidth={2.4} aria-hidden="true" />
              {/* --gf-success, not the dark theme's literal #5FBF7C, which
                  was 2.27:1 on the light theme's white. */}
              <span className="font-body font-semibold text-sm" style={{ color: 'var(--gf-success)' }}>Premium Active</span>
            </div>
          )}

          {/* Managing the subscription (11 December 2026). The old row said
              "Manage" on a span that did nothing, so there was no way to
              cancel. A lapsed or past-due payer is not Premium but still has
              a subscription to fix or cancel, so this row follows the Stripe
              customer, not the Premium state. */}
          {manageEntry === 'portal' && (
            <button type="button" onClick={openPortal} disabled={portalLoading} aria-busy={portalLoading}
              className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left"
              style={{ borderBottom: '1px solid var(--gf-border)', opacity: portalLoading ? 0.6 : 1 }}>
              <div className="flex items-center gap-3 min-w-0">
                <CreditCard size={16} color="var(--gf-text-secondary)" aria-hidden="true" className="flex-shrink-0" />
                <div className="min-w-0">
                  <span className="block font-body font-medium text-sm" style={{ color: 'var(--gf-text-primary)' }}>
                    {portalLoading ? 'Opening…' : 'Manage subscription'}
                  </span>
                  <span className="block font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
                    Cancel, change your card, or see invoices
                  </span>
                </div>
              </div>
              <ChevronRight size={16} color="var(--gf-text-secondary)" aria-hidden="true" className="flex-shrink-0" />
            </button>
          )}
          {manageEntry === 'website' && (
            <div className="px-4 py-3.5 flex items-center gap-3"
              style={{ borderBottom: '1px solid var(--gf-border)' }}>
              <CreditCard size={16} color="var(--gf-text-secondary)" aria-hidden="true" className="flex-shrink-0" />
              <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>
                Manage your subscription on the GameFit website.
              </p>
            </div>
          )}
          {portalError && (
            <div role="alert" className="mx-4 my-3 px-4 py-3 rounded-xl text-sm font-body"
              style={{ backgroundColor: 'rgba(239,68,68,0.1)', color: 'var(--gf-error)', border: '1px solid rgba(239,68,68,0.3)' }}>
              {portalError}
            </div>
          )}

          <button className="w-full px-4 py-3.5 flex items-center justify-between"
            style={{ borderBottom: '1px solid var(--gf-border)' }}>
            <div className="flex items-center gap-3">
              <Bell size={16} color="var(--gf-text-secondary)" />
              <span className="font-body font-medium text-sm" style={{ color: 'var(--gf-text-primary)' }}>Notification Settings</span>
            </div>
            <ChevronRight size={16} color="var(--gf-text-secondary)" />
          </button>

          <button onClick={() => navigate('/privacy')}
            className="w-full px-4 py-3.5 flex items-center justify-between"
            style={{ borderBottom: '1px solid var(--gf-border)' }}>
            <div className="flex items-center gap-3">
              <Shield size={16} color="var(--gf-text-secondary)" />
              <span className="font-body font-medium text-sm" style={{ color: 'var(--gf-text-primary)' }}>Privacy Policy</span>
            </div>
            <ChevronRight size={16} color="var(--gf-text-secondary)" />
          </button>

          <button onClick={() => navigate('/terms')}
            className="w-full px-4 py-3.5 flex items-center justify-between"
            style={{ borderBottom: '1px solid var(--gf-border)' }}>
            <div className="flex items-center gap-3">
              <Shield size={16} color="var(--gf-text-secondary)" />
              <span className="font-body font-medium text-sm" style={{ color: 'var(--gf-text-primary)' }}>Terms of Service</span>
            </div>
            <ChevronRight size={16} color="var(--gf-text-secondary)" />
          </button>

          {/* --gf-error per theme. The dark theme's literal #E5614A was
              3.41:1 on the light theme's white. */}
          <button onClick={() => setShowLogout(true)}
            className="w-full px-4 py-3.5 flex items-center gap-3"
            style={{ borderBottom: '1px solid var(--gf-border)' }}>
            <LogOut size={16} color="var(--gf-error)" aria-hidden="true" />
            <span className="font-body font-medium text-sm" style={{ color: 'var(--gf-error)' }}>Sign Out</span>
          </button>

          <button onClick={() => { setNeedsReauth(false); setResumedDeletion(false); setShowDelete(true); }} className="w-full px-4 py-3.5 flex items-center gap-3">
            <Trash2 size={16} color="var(--gf-error)" aria-hidden="true" />
            <span className="font-body text-sm" style={{ color: 'var(--gf-error)' }}>Delete Account</span>
          </button>
        </div>
      </div>

      {/* Logout confirm */}
      {showLogout && (
        <div className="fixed inset-0 z-50 flex items-end" style={{ backgroundColor: 'rgba(0,0,0,0.6)' }}
          onClick={() => setShowLogout(false)}>
          <div className="w-full rounded-t-3xl p-6" onClick={e => e.stopPropagation()}
            style={{
              backgroundColor: 'var(--gf-bg-surface)',
              paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom))'
            }}>
            <h2 className="font-heading font-black text-xl mb-2" style={{ color: 'var(--gf-text-primary)' }}>Sign Out?</h2>
            <p className="font-body text-sm mb-5" style={{ color: 'var(--gf-text-secondary)' }}>You'll need to sign in again to continue.</p>
            <div className="flex gap-3">
              <button onClick={() => setShowLogout(false)} className="flex-1 py-3.5 rounded-xl font-heading font-black text-base"
                style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-secondary)' }}>Cancel</button>
              {/* White on the literal #E5614A was 3.42:1. --gf-on-error pairs
                  with --gf-error per theme (6.3 light, 5.4 dark). */}
              <button onClick={handleLogout} className="flex-1 py-3.5 rounded-xl font-heading font-black text-base"
                style={{ backgroundColor: 'var(--gf-error)', color: 'var(--gf-on-error)' }}>Sign Out</button>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirm */}
      {showDelete && (
        <div className="fixed inset-0 z-50 flex items-end" style={{ backgroundColor: 'rgba(0,0,0,0.6)' }}
          onClick={() => { if (!deleting) closeDelete(); }}>
          <div role="dialog" aria-modal="true" aria-labelledby="delete-account-heading"
            className="w-full rounded-t-3xl p-6 overflow-y-auto max-h-[92vh]" onClick={e => e.stopPropagation()}
            style={{
              backgroundColor: 'var(--gf-bg-surface)',
              paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom))'
            }}>
            <h2 id="delete-account-heading" className="font-heading font-black text-xl mb-2" style={{ color: 'var(--gf-error)' }}>Delete Account?</h2>
            <p className="font-body text-sm mb-3" style={{ color: 'var(--gf-text-secondary)' }}>
              This permanently erases your account: profile, workouts, XP, coins, badges and
              purchased items. Any active Premium subscription is cancelled. This cannot be undone.
            </p>
            {resumedDeletion && !needsReauth && (
              <p role="status" className="font-body text-sm mb-3" style={{ color: 'var(--gf-text-primary)' }}>
                You are back from signing in. Tap Delete Forever to finish deleting your account.
              </p>
            )}
            {deleteError && (
              <div role="alert" className="mb-3 px-4 py-3 rounded-xl text-sm font-body"
                style={{ backgroundColor: 'rgba(239,68,68,0.1)', color: 'var(--gf-error)', border: '1px solid rgba(239,68,68,0.3)' }}>
                {deleteError}
              </div>
            )}
            {needsReauth ? (
              <ReauthPrompt userId={user.id} onDeleted={finishDeletion} onCancel={closeDelete} />
            ) : (
              <div className="flex gap-3">
                <button onClick={closeDelete} disabled={deleting}
                  className="flex-1 py-3.5 rounded-xl font-heading font-black text-base"
                  style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-secondary)' }}>Cancel</button>
                <button onClick={handleDeleteAccount} disabled={deleting}
                  className="flex-1 py-3.5 rounded-xl font-heading font-black text-base"
                  style={{ backgroundColor: 'var(--gf-error)', color: 'var(--gf-on-error)', opacity: deleting ? 0.6 : 1 }}>
                  {deleting ? 'Deleting…' : 'Delete Forever'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <ActionSheet
        isOpen={showGoalSheet}
        onClose={() => setShowGoalSheet(false)}
        title="Fitness Goal"
        options={FITNESS_GOALS.map(g => ({
          label: g,
          selected: form.fitness_goal === g,
          onSelect: () => setForm(f => ({ ...f, fitness_goal: g }))
        }))}
      />

      {showPremium && <PremiumModal onClose={() => setShowPremium(false)} />}
      </ScreenTransition>
    </main>
    {/* Outside <main> and outside the slide-in, as on every other tab: a
        fixed element inside a transformed parent is positioned against that
        parent, so the nav used to slide in with the page. */}
    <BottomNav />
    </>
  );
}