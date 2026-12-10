import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Play, Square, Check, Flame } from 'lucide-react';
import { pluralize } from '@/lib/plural';
import confetti from 'canvas-confetti';
import CoachLine from '@/components/brand/CoachLine';
import { completionLine } from '@/lib/coach';
import { useGameFit } from '@/lib/GameFitContext';
import { calcXP, calcCoins, getLevelForXP, getCurrentLevelXP, getNextLevelXP } from '@/lib/mockData';
import { getRank } from '@/lib/ranks';
import { validate, workoutDurationSchema } from '@/lib/validation';
import { minutesTrained } from '@/lib/workoutTimer';
import { BADGES } from '@/lib/badges';
import { DISCIPLINE_IDS, disciplineIcon } from '@/lib/disciplines';
import Icon from '@/components/ui/Icon';
import UserAvatar from '@/components/avatar/UserAvatar';
import FinishEffect from '@/components/gamefit/FinishEffect';
import BottomNav from '@/components/gamefit/BottomNav';
import QuickStartTemplates from '@/components/gamefit/QuickStartTemplates';
import ScreenHeader from '@/components/gamefit/ScreenHeader';
import ScreenTransition from '@/components/gamefit/ScreenTransition';

// gentle number count-up (interval-based so it works even in throttled tabs).
// Under prefers-reduced-motion the figure is simply the figure.
const REDUCED_MOTION = typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function useCountUp(target, duration = 900, wanted = true) {
  const run = wanted && !REDUCED_MOTION;
  const [value, setValue] = useState(run ? 0 : target);
  useEffect(() => {
    if (!run) { setValue(target); return; }
    if (!target) { setValue(0); return; }
    const start = Date.now();
    const id = setInterval(() => {
      const t = Math.min((Date.now() - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(Math.round(target * eased));
      if (t >= 1) clearInterval(id);
    }, 30);
    return () => clearInterval(id);
  }, [target, duration, run]);
  return value;
}

const EXERCISE_TYPES = DISCIPLINE_IDS;
const DURATION_PRESETS = [15, 30, 45, 60, 90];
const INTENSITIES = [
  // Theme-aware text tokens: the literal greens and corals were ~2-3:1 on
  // the light theme's white.
  { label: 'Low', color: 'var(--gf-success)', bg: 'rgba(34,197,94,0.15)', multiplier: '×1' },
  { label: 'Medium', color: 'var(--gf-ember-text)', bg: 'rgba(255, 107, 0, 0.15)', multiplier: '×1.5' },
  { label: 'High', color: 'var(--gf-error)', bg: 'rgba(239,68,68,0.15)', multiplier: '×2' },
];

export default function Train() {
  const navigate = useNavigate();
  const { addWorkout, user } = useGameFit();
  const [exerciseType, setExerciseType] = useState('Weight Training');
  const [duration, setDuration] = useState(45);
  const [customDuration, setCustomDuration] = useState('');
  const [intensity, setIntensity] = useState('Medium');
  const [notes, setNotes] = useState('');
  const [phase, setPhase] = useState('setup'); // 'setup' | 'timer' | 'complete'
  const [timeLeft, setTimeLeft] = useState(0);
  const [xpGain, setXpGain] = useState(null);
  // The server's answer for the workout this screen logged, and nothing else.
  // The context's lastWorkoutResult outlives the screen, so on a second
  // workout it showed the first one's XP, coins, streak and badges.
  const [result, setResult] = useState(null);
  const [saveError, setSaveError] = useState('');
  const [durationError, setDurationError] = useState('');
  const intervalRef = useRef(null);
  // When the running timer reaches zero, as a Date.now() time. 0 when no timer
  // is running, which also makes finishWorkout() run once per workout.
  const endAtRef = useRef(0);
  // When the timer started, and the minutes it was set for: Finish Early
  // logs the whole minutes trained in between (src/lib/workoutTimer.js).
  const startedAtRef = useRef(0);
  const plannedRef = useRef(0);
  const [earlyNote, setEarlyNote] = useState('');

  const activeDuration = customDuration ? parseInt(customDuration) : duration;
  const previewXP = calcXP(activeDuration || 0, intensity);
  const previewCoins = calcCoins(previewXP);

  const startWorkout = () => {
    setDurationError('');
    const res = validate(workoutDurationSchema, activeDuration || 0);
    if (!res.ok) {
      setDurationError(res.message);
      return;
    }
    startedAtRef.current = Date.now();
    plannedRef.current = res.data;
    setEarlyNote('');
    endAtRef.current = Date.now() + res.data * 60 * 1000;
    setTimeLeft(res.data * 60);
    setPhase('timer');
  };

  // The time left is read from the clock, not counted down per tick. A locked
  // phone or a background tab slows or stops setInterval, and the old count
  // fell behind by however long that lasted. Every tick, and every return to
  // the foreground, works it out again from the end time set at start.
  useEffect(() => {
    if (phase !== 'timer') return undefined;
    const tick = () => {
      if (!endAtRef.current) return;
      const left = Math.max(0, Math.ceil((endAtRef.current - Date.now()) / 1000));
      setTimeLeft(left);
      if (left === 0) finishRef.current();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    intervalRef.current = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(intervalRef.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [phase]);

  const finishWorkout = () => {
    if (!endAtRef.current) return; // already finished or cancelled
    endAtRef.current = 0;
    clearInterval(intervalRef.current);
    // The time trained, which is the planned time when the timer ran out.
    const minutes = minutesTrained(startedAtRef.current, plannedRef.current);
    const xp = calcXP(minutes, intensity);
    const coins = calcCoins(xp);
    // optimistic preview — the server computes the real numbers and the
    // context reconciles; if it rejects (e.g. daily cap), tell the user
    addWorkout({
      exercise_type: exerciseType, duration_min: minutes,
      intensity_level: intensity, notes, xp_earned: xp, coins_earned: coins,
    }).then(
      res => setResult(res),
      err => setSaveError(err.message || 'Could not save your workout. Please try again.'),
    );
    setXpGain({ xp, coins, minutes });
    setPhase('complete');
  };

  // Below the shortest workout the server takes, nothing is logged: the
  // timer keeps running and the screen says why.
  const finishEarly = () => {
    if (!endAtRef.current) return;
    const check = validate(workoutDurationSchema, minutesTrained(startedAtRef.current, plannedRef.current));
    if (!check.ok) {
      setEarlyNote(`${check.message}. Keep going, or cancel.`);
      return;
    }
    finishWorkout();
  };
  // The timer calls the current render's finishWorkout, not the one from the
  // render that started it, so a long session logs with the current context.
  const finishRef = useRef(finishWorkout);
  finishRef.current = finishWorkout;

  const formatTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const totalSecs = (activeDuration || 1) * 60;
  const progress = phase === 'timer' ? (totalSecs - timeLeft) / totalSecs : 0;

  if (phase === 'timer') {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center px-6"
        style={{ backgroundColor: '#141416' }}>
        <h1 className="font-heading font-black text-xl mb-2" style={{ color: '#A1A1AA' }}>
          <Icon name={disciplineIcon(exerciseType)} size={18} className="inline-block align-[-3px] mr-1.5" />
          {exerciseType}
        </h1>
        <p className="font-body text-sm mb-8" style={{ color: '#A1A1AA' }}>{intensity} intensity</p>

        {/* Circular timer */}
        <div className="relative w-56 h-56 mb-8">
          <svg className="w-full h-full -rotate-90" viewBox="0 0 100 100">
            <defs>
              <linearGradient id="gf-timer-heat" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#E53E3E" />
                <stop offset="1" stopColor="#FF6B00" />
              </linearGradient>
            </defs>
            <circle cx="50" cy="50" r="44" fill="none" stroke="#28282C" strokeWidth="8" />
            <circle cx="50" cy="50" r="44" fill="none" stroke="url(#gf-timer-heat)" strokeWidth="8"
              strokeDasharray={`${2 * Math.PI * 44}`}
              strokeDashoffset={`${2 * Math.PI * 44 * (1 - progress)}`}
              strokeLinecap="round" style={{ transition: 'stroke-dashoffset 1s linear' }} />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <p className="font-heading font-black text-5xl text-white">{formatTime(timeLeft)}</p>
            <p className="font-body text-xs mt-1" style={{ color: '#A1A1AA' }}>remaining</p>
          </div>
        </div>

        <div className="flex gap-4">
          <button onClick={finishEarly}
            className="gf-cta flex items-center gap-2 px-6 py-4 rounded-2xl font-heading font-black text-lg">
            <Check size={20} /> Finish Early
          </button>
          <button onClick={() => { endAtRef.current = 0; clearInterval(intervalRef.current); setPhase('setup'); }}
            className="flex items-center gap-2 px-6 py-4 rounded-2xl font-heading font-black text-lg"
            style={{ backgroundColor: '#28282C', color: '#A1A1AA', border: '1px solid #2E2E33' }}>
            <Square size={20} /> Cancel
          </button>
        </div>
        {/* Gold is 9:1 on this screen's literal charcoal. */}
        <p role="status" className="font-body text-sm mt-6 text-center min-h-[1.25rem]" style={{ color: '#F4B044' }}>
          {earlyNote}
        </p>
      </main>
    );
  }

  if (phase === 'complete' && xpGain) {
    // prefer the server-confirmed numbers once they arrive; until then the
    // screen shows the preview and says it is saving
    const pending = !result && !saveError;
    const confirmed = result?.workout;
    const shownXP = confirmed?.xp_earned ?? xpGain.xp;
    const shownCoins = confirmed?.coins_earned ?? xpGain.coins;
    const streak = result?.user?.current_streak ?? user.current_streak;
    const newBadges = (result?.new_badges || [])
      .map(id => BADGES.find(b => b.id === id))
      .filter(Boolean);
    return (
      <CompletionScreen
        xp={shownXP} coins={shownCoins} streak={streak} pending={pending}
        newBadges={newBadges} saveError={saveError}
        duration={confirmed?.duration_min ?? xpGain.minutes} exerciseType={exerciseType}
        user={user} onDone={() => navigate('/dashboard')}
      />
    );
  }

  return (
    <>
    <main className="min-h-screen pb-24" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <ScreenTransition direction="forward">
      <ScreenHeader 
        title="Log Workout"
        subtitle="Track your fitness session"
      />

      <div className="px-5 pt-5 space-y-6">
        {/* Quick Start */}
        <QuickStartTemplates onLaunch={(t) => {
          setExerciseType(t.exercise_type);
          setDuration(t.duration_min);
          setCustomDuration('');
          setIntensity(t.intensity);
        }} />

        {/* Exercise Type */}
        <div>
          <label className="font-heading font-black text-base mb-3 block" style={{ color: 'var(--gf-text-primary)' }}>Exercise Type</label>
          <div className="grid grid-cols-3 gap-2">
            {EXERCISE_TYPES.map(type => (
              <button key={type} onClick={() => setExerciseType(type)}
                className="px-2 py-2.5 rounded-xl font-body text-xs font-medium transition-all active:scale-95 text-center"
                style={{
                  backgroundColor: exerciseType === type ? 'var(--gf-green)' : 'var(--gf-bg-elevated)',
                  color: exerciseType === type ? '#141416' : 'var(--gf-text-secondary)',
                  border: `1px solid ${exerciseType === type ? 'var(--gf-green)' : 'var(--gf-border)'}`,
                }}>
                <Icon name={disciplineIcon(type)} size={18} className="inline-block align-[-3px] mr-1.5" />
                {type}
              </button>
            ))}
          </div>
        </div>

        {/* Duration */}
        <div>
          <label className="font-heading font-black text-base mb-3 block" style={{ color: 'var(--gf-text-primary)' }}>Duration</label>
          <div className="flex gap-2 flex-wrap mb-3">
            {DURATION_PRESETS.map(d => (
              <button key={d} onClick={() => { setDuration(d); setCustomDuration(''); }}
                className="px-4 py-2 rounded-xl font-body font-medium text-sm transition-all"
                style={{
                  backgroundColor: duration === d && !customDuration ? 'var(--gf-green)' : 'var(--gf-bg-elevated)',
                  color: duration === d && !customDuration ? '#141416' : 'var(--gf-text-secondary)',
                  border: `1px solid ${duration === d && !customDuration ? 'var(--gf-green)' : 'var(--gf-border)'}`,
                }}>
                {d} min
              </button>
            ))}
          </div>
          <input
            type="number" min="1" max="600" placeholder="Custom (mins)"
            value={customDuration}
            onChange={e => { setCustomDuration(e.target.value); setDuration(0); }}
            className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none transition-colors"
            style={{ 
              backgroundColor: 'var(--gf-bg-elevated)', 
              color: 'var(--gf-text-primary)', 
              border: `1px solid ${customDuration ? 'var(--gf-green)' : 'var(--gf-border)'}` 
            }}
          />
        </div>

        {/* Intensity */}
        <div>
          <label className="font-heading font-black text-base mb-3 block" style={{ color: 'var(--gf-text-primary)' }}>Intensity</label>
          <div className="grid grid-cols-3 gap-2">
            {INTENSITIES.map(int => (
              <button key={int.label} onClick={() => setIntensity(int.label)}
                className="py-3 rounded-xl font-heading font-black text-base transition-all active:scale-95"
                style={{
                  backgroundColor: intensity === int.label ? int.bg : 'var(--gf-bg-elevated)',
                  color: intensity === int.label ? int.color : 'var(--gf-text-secondary)',
                  border: `1.5px solid ${intensity === int.label ? int.color : 'var(--gf-border)'}`,
                }}>
                {int.label}
                <span className="block text-xs">{int.multiplier}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Notes */}
        <div>
          <label className="font-heading font-black text-base mb-3 block" style={{ color: 'var(--gf-text-primary)' }}>Notes (optional)</label>
          <textarea rows={3} placeholder="What did you work on today?"
            value={notes} onChange={e => setNotes(e.target.value)}
            className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none resize-none transition-colors"
            style={{ 
              backgroundColor: 'var(--gf-bg-elevated)', 
              color: 'var(--gf-text-primary)', 
              border: '1px solid var(--gf-border)',
              borderColor: notes ? 'var(--gf-green)' : 'var(--gf-border)'
            }} />
        </div>

        {/* XP Preview */}
        <div className="rounded-2xl p-4 flex items-center justify-between"
          style={{ backgroundColor: 'rgba(244, 176, 68,0.08)', border: '1px solid rgba(244, 176, 68,0.3)' }}>
          <div>
            <p className="font-body text-sm mb-0.5" style={{ color: 'var(--gf-text-secondary)' }}>You'll earn</p>
            <p className="font-heading font-black text-2xl" style={{ color: 'var(--gf-gold-text)' }}>+{previewXP.toLocaleString()} XP</p>
          </div>
          <div className="text-right">
            <p className="font-body text-sm mb-0.5" style={{ color: 'var(--gf-text-secondary)' }}>and</p>
            {/* The coin figure names its unit, as "+135 XP" beside it does. */}
            <p className="font-mono text-2xl font-bold tabular-nums" style={{ color: 'var(--gf-ember-text)' }}>+{pluralize(previewCoins, 'coin')}</p>
          </div>
        </div>

        {/* Start Button */}
        {durationError && (
          <div className="mb-3 px-4 py-3 rounded-xl text-sm font-body"
            style={{ backgroundColor: 'rgba(239,68,68,0.1)', color: 'var(--gf-error)', border: '1px solid rgba(239,68,68,0.3)' }}>
            {durationError}
          </div>
        )}
        <button onClick={startWorkout}
          disabled={!activeDuration}
          className={`w-full py-4 rounded-2xl font-heading font-black text-xl flex items-center justify-center gap-2 transition-all active:scale-95 ${activeDuration ? 'gf-cta' : ''}`}
          style={activeDuration ? undefined : { backgroundColor: 'var(--gf-border)', color: 'var(--gf-text-secondary)' }}>
          <Play size={22} /> Start Workout
        </button>
      </div>
      </ScreenTransition>
    </main>
    <BottomNav />
    </>
  );
}

function CompletionScreen({ xp, coins, streak, pending, newBadges, saveError, duration, exerciseType, user, onDone }) {
  const xpShown = useCountUp(xp, 900, !saveError);
  const coinsShown = useCountUp(coins, 900, !saveError);

  // The context adds the workout to user.total_xp optimistically (and rolls
  // it back on a failed save), so here the total already includes it.
  const after = user.total_xp;
  const before = Math.max(after - xp, 0);
  const level = getLevelForXP(after);
  const floor = getCurrentLevelXP(level);
  const ceil = getNextLevelXP(level);
  const span = Math.max(ceil - floor, 1);
  const basePct = Math.min(Math.max((before - floor) / span, 0), 1) * 100;
  const gainPct = Math.max(Math.min(Math.max((after - floor) / span, 0), 1) * 100 - basePct, 0);
  const toGo = Math.max(ceil - after, 0);
  const rank = getRank(level);
  const nextRank = level >= 10 ? null : getRank(level + 1);
  // "Close" means the last 15% of the level, so the line means the same
  // thing at level 2 and level 9 even though the XP spans differ.
  const coach = completionLine({
    saveError, streak, badge: newBadges[0]?.label, nextRank: nextRank?.display,
    toGo, near: toGo / span <= 0.15,
  });

  useEffect(() => {
    // Celebrate once the server has saved it, not before.
    if (pending || saveError || REDUCED_MOTION) return;
    // two quick bursts in the Ignition colors
    confetti({ particleCount: 70, spread: 75, origin: { y: 0.3 }, colors: ['#E53E3E', '#FF6B00', '#F4B044'] });
    const t = setTimeout(() => confetti({ particleCount: 40, spread: 100, origin: { y: 0.25 }, colors: ['#F4B044', '#F5F5F4', '#FF6B00'] }), 350);
    return () => clearTimeout(t);
  }, [pending, saveError]);

  return (
    <main className="min-h-screen flex flex-col items-center justify-center px-6 py-10"
      style={{ backgroundColor: '#141416', color: '#F5F5F4' }}>
      <motion.div className="w-full max-w-sm" initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}>

        <h1 className="text-center font-heading text-base font-semibold" style={{ color: '#A1A1AA' }} aria-live="polite">
          {saveError ? 'Not Saved' : pending ? 'Saving workout…' : 'Workout Complete!'}
        </h1>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <span className="flex items-center gap-1.5 rounded-full px-3 py-1.5 font-body text-sm font-medium"
            style={{ backgroundColor: '#1E1E21', border: '1px solid #2E2E33' }}>
            <Icon name={disciplineIcon(exerciseType)} size={16} />
            {exerciseType}
          </span>
          <span className="rounded-full px-3 py-1.5 font-body text-sm font-medium"
            style={{ backgroundColor: '#1E1E21', border: '1px solid #2E2E33' }}>
            {duration} min
          </span>
        </div>

        {saveError ? (
          <div className="mt-8 px-4 py-3 rounded-xl text-sm font-body"
            style={{ backgroundColor: 'rgba(239,68,68,0.1)', color: '#E5614A', border: '1px solid rgba(239,68,68,0.3)' }}>
            {saveError}
          </div>
        ) : (
          <>
            {/* The earned XP is the moment: one figure, as large as the screen
                allows, in the reward color, with the avatar beside it. */}
            <div className="mt-6 flex items-center justify-center gap-3">
              {/* The equipped Kit Bag finish plays over the athlete here */}
              <span className="relative inline-block">
                <UserAvatar user={user} size={78} moment="celebrate" priority />
                {user.equipped_kit?.finish && (
                  <FinishEffect kind={user.equipped_kit.finish} tier={user.avatar_tier} autoPlay delay={250} />
                )}
              </span>
              <p className="flex items-baseline gap-2" aria-label={`Plus ${xp} XP`}>
                <span className="font-heading text-[88px] font-extrabold leading-none tabular-nums tracking-[-0.04em]"
                  style={{ color: '#F4B044' }} aria-hidden="true">+{xpShown}</span>
                <span className="font-heading text-2xl font-extrabold" style={{ color: '#F4B044' }} aria-hidden="true">XP</span>
              </p>
            </div>

            {/* Rank bar: what you had stays dim, what you just earned grows in
                gold. The gain is the only part that moves. */}
            <div className="mt-8">
              {/* rank.color, not rank.text: this screen paints a literal
                  charcoal ground in both themes, and the fills clear 5.3:1 on
                  #141416. rank.text would resolve to the light theme's dark
                  label colour here. */}
              <div className="flex items-center justify-between font-body text-[13px]">
                <span className="font-semibold" style={{ color: rank.color }}>{rank.display}</span>
                <span style={{ color: '#A1A1AA' }}>
                  <span className="font-mono font-bold" style={{ color: '#F5F5F4' }}>{toGo.toLocaleString()}</span> XP to go
                </span>
                {nextRank && <span className="font-semibold" style={{ color: nextRank.color }}>{nextRank.display}</span>}
              </div>
              <div className="relative mt-2.5 h-3.5 overflow-hidden rounded-full" style={{ backgroundColor: '#26262A' }}
                role="progressbar" aria-valuemin={0} aria-valuemax={span} aria-valuenow={Math.round(after - floor)}
                aria-label={`${toGo} XP to ${nextRank ? nextRank.display : 'the top'}`}>
                <div className="absolute inset-y-0 left-0" style={{ width: `${basePct}%`, backgroundColor: '#6B2A14' }} />
                <div className="gf-xp-seg absolute inset-y-0"
                  style={{ left: `${basePct}%`, width: `${gainPct}%`, backgroundImage: 'linear-gradient(90deg, #FF6B00, #F4B044)', animationDelay: '900ms' }} />
              </div>
            </div>

            <div className="mt-6 grid grid-cols-2 gap-3">
              <div className="rounded-2xl px-4 py-4" style={{ backgroundColor: '#1E1E21', border: '1px solid #2E2E33' }}>
                <p className="font-mono text-[26px] font-bold leading-none tabular-nums" style={{ color: '#F4B044' }}>+{coinsShown}</p>
                <p className="mt-2 font-body text-xs" style={{ color: '#A1A1AA' }}>coins</p>
              </div>
              <div className="rounded-2xl px-4 py-4" style={{ backgroundColor: '#1E1E21', border: '1px solid #2E2E33' }}>
                <p className="flex items-center gap-1.5 font-mono text-[26px] font-bold leading-none tabular-nums">
                  <Flame size={22} color="#FF6B00" fill="#FF6B00" aria-hidden="true" />
                  {/* Until the server answers, the only count held is the one
                      from before this workout. */}
                  {pending ? '…' : streak}
                </p>
                <p className="mt-2 font-body text-xs" style={{ color: '#A1A1AA' }}>day streak</p>
              </div>
            </div>

            {/* badge unlocks */}
            {newBadges.map((b, i) => (
              <motion.div key={b.id}
                className="mt-3 flex items-center gap-3 px-4 py-3 rounded-2xl text-left"
                style={{ backgroundColor: 'rgba(244,176,68,0.10)', border: '1px solid rgba(244,176,68,0.40)' }}
                initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.1 + i * 0.15 }}>
                <b.Icon size={28} strokeWidth={1.8} aria-hidden="true" style={{ color: '#F4B044' }} />
                <div>
                  <p className="font-heading font-bold text-sm" style={{ color: '#F4B044' }}>BADGE UNLOCKED</p>
                  <p className="font-body text-sm" style={{ color: '#F5F5F4' }}>{b.label} — {b.desc}</p>
                </div>
              </motion.div>
            ))}
          </>
        )}

        <CoachLine text={coach.line} pose={coach.pose} size={60} tone="dark" className="mt-6" />

        <button onClick={onDone}
          className="gf-cta mt-6 h-14 w-full rounded-2xl font-heading font-bold text-base">
          Back to Dashboard
        </button>
      </motion.div>
    </main>
  );
}
