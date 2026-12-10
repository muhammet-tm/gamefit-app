import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Bell, Sun, Moon, Dumbbell, Bot, ShoppingBag, Trophy, Droplet, MessageCircle } from 'lucide-react';
import { useGameFit } from '@/lib/GameFitContext';
import { getNextLevelXP, getCurrentLevelXP } from '@/lib/mockData';
import { getRank } from '@/lib/ranks';
import RankEmblem from '@/components/gamefit/RankEmblem';
import ScreenTransition from '@/components/gamefit/ScreenTransition';
import UserAvatar from '@/components/avatar/UserAvatar';
import { isRestDay } from '@/components/avatar/athletes';
import BottomNav from '@/components/gamefit/BottomNav';
import { disciplineIcon } from '@/lib/disciplines';
import Icon from '@/components/ui/Icon';
import LevelUpOverlay from '@/components/gamefit/LevelUpOverlay';
import NotificationsPanel from '@/components/gamefit/NotificationsPanel';
import StreakCalendar from '@/components/gamefit/StreakCalendar';
import XPRing from '@/components/gamefit/XPRing';
import StatTile from '@/components/gamefit/StatTile';
import ProgressChart from '@/components/gamefit/ProgressChart';
import PullToRefresh from '@/components/gamefit/PullToRefresh';
import { formatDistanceToNow } from 'date-fns';
import { pluralize } from '@/lib/plural';
import CoachPup from '@/components/brand/CoachPup';
import { COACH_NAME, coachMoment } from '@/lib/coach';
import { shouldOpenOnboarding, markOnboardingOpened } from '@/lib/onboardingGate';

export default function Dashboard() {
  const navigate = useNavigate();
  const { user, workouts, unreadCount, theme, toggleTheme, loading, isAuthenticated, refreshUser } = useGameFit();
  const [showNotifs, setShowNotifs] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Every sign-in path lands here, so this is where a new account is handed
  // to the wizard (see src/lib/onboardingGate.js).
  useEffect(() => {
    const storage = typeof window !== 'undefined' ? window.sessionStorage : null;
    if (!shouldOpenOnboarding({ loading, isAuthenticated, user }, storage)) return;
    markOnboardingOpened(user.id, storage);
    navigate('/onboarding', { replace: true });
  }, [loading, isAuthenticated, user, navigate]);

  // Reads the profile and recent workouts from the server again. It used to
  // wait 1.5 s and reload nothing.
  const handlePullRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshUser();
    } finally {
      setRefreshing(false);
    }
  };

  const level = user.current_level;
  const currentLevelXP = getCurrentLevelXP(level);
  const nextLevelXP = getNextLevelXP(level);
  const rank = getRank(level);
  const title = rank.display;
  // Level 10 is the top rank and has no next threshold: getNextLevelXP(10) is
  // its own floor, which drew an empty ring (0 of 0) over "0 XP past the top
  // rank". There the ring is full and the figure is the XP earned past it.
  const maxed = level >= 10;
  const nextTitle = maxed ? rank.display : getRank(level + 1).display;
  const xpToGo = Math.max(nextLevelXP - user.total_xp, 0);
  const xpPastTop = Math.max(user.total_xp - currentLevelXP, 0);

  // One primary action, then three quiet ones. These used to be four equally
  // weighted cards in four different accent colours, which is a colour with no
  // meaning: nothing distinguished the categories the colours marked, and with
  // everything emphasised nothing was.
  const secondaryActions = [
    { label: 'Coach', icon: Bot, path: '/avatar-coach' },
    { label: 'Ranks', icon: Trophy, path: '/leaderboard' },
    { label: 'Shop', icon: ShoppingBag, path: '/marketplace' },
  ];

  const recentWorkouts = workouts.slice(0, 3);
  const tip = coachMoment(user);


  return (
    <PullToRefresh onRefresh={handlePullRefresh} disabled={refreshing}>
      <main className="min-h-screen pb-20" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
        <ScreenTransition direction="forward">
        {/* Header. The greeting is the screen's one h1, so Home has a
            top-level heading like every other screen. It looks as it did. */}
      <div className="flex items-center justify-between px-5 pt-12 pb-4"
        style={{ backgroundColor: 'var(--gf-bg-surface)', borderBottom: '1px solid var(--gf-border)' }}>
        <h1>
          <span className="block font-body text-xs font-normal" style={{ color: 'var(--gf-text-secondary)' }}>Welcome back</span>
          {' '}
          <span className="block font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>
            {user.first_name}
          </span>
        </h1>
        <div className="flex items-center gap-3">
          <button onClick={toggleTheme} type="button"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="w-10 h-10 rounded-xl flex items-center justify-center transition-all active:scale-90"
            style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
            {theme === 'dark'
              ? <Sun size={18} color="var(--gf-ember-text)" aria-hidden="true" />
              : <Moon size={18} color="var(--gf-gold-text)" aria-hidden="true" />}
          </button>
          <button onClick={() => setShowNotifs(true)} type="button"
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
            className="relative w-10 h-10 rounded-xl flex items-center justify-center"
            style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
            <Bell size={18} color="var(--gf-text-secondary)" aria-hidden="true" />
            {unreadCount > 0 && (
              <span aria-hidden="true" className="absolute -top-1 -right-1 w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold"
                style={{ backgroundColor: 'var(--gf-error)', color: 'var(--gf-on-error)' }}>{unreadCount}</span>
            )}
          </button>
        </div>
      </div>

      <div className="px-5 pt-5 space-y-5">
        {/* Ignition hero: the avatar stands inside its own XP ring, and the
            one number that matters (XP left to the next rank) is the only
            large figure on the screen. Total XP moved into the ring's
            accessible label and the caption under the number. */}
        <motion.section
          className="flex flex-col items-center"
          initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.42 }}
        >
          <XPRing
            value={maxed ? 1 : user.total_xp - currentLevelXP}
            max={maxed ? 1 : nextLevelXP - currentLevelXP}
            label={maxed
              ? `${user.total_xp.toLocaleString()} XP. Top rank reached`
              : `${user.total_xp.toLocaleString()} XP. ${xpToGo.toLocaleString()} XP to ${nextTitle}`}
          >
            {/* The ring is a readout, not a link, so the avatar keeps its
                own tap reaction without a competing target. The athlete
                fills the ring's inner circle, head to waist. */}
            <UserAvatar user={user} size={204} variant="bust" interactive priority
              resting={isRestDay(user)} />
          </XPRing>

          <div className="mt-3 flex items-center gap-2">
            <span className="rounded-full px-2.5 py-0.5 font-heading text-xs font-bold"
              style={{ backgroundColor: 'var(--gf-text-primary)', color: 'var(--gf-bg-primary)' }}>
              LVL {level}
            </span>
            <RankEmblem level={level} size={20} />
            {/* Rank name in text color: the tier hues are tuned for dark
                grounds, and the emblem beside it already carries the tier. */}
            <span className="font-heading text-base font-semibold" style={{ color: 'var(--gf-text-primary)' }}>
              {title}
            </span>
          </div>

          <p className="mt-1 flex items-baseline gap-2">
            <span className="font-heading text-5xl font-extrabold leading-none tabular-nums tracking-[-0.03em]"
              style={{ color: 'var(--gf-text-primary)' }}>
              {(maxed ? xpPastTop : xpToGo).toLocaleString()}
            </span>
            <span className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>
              {maxed ? 'XP past the top rank' : `XP to ${nextTitle}`}
            </span>
          </p>
          <p className="mt-1 font-mono text-xs tabular-nums" style={{ color: 'var(--gf-text-secondary)' }}>
            {user.total_xp.toLocaleString()} XP total
          </p>
        </motion.section>

        {/* Stats. One hairline grid, so the figures align as a row of data. */}
        <div className="grid grid-cols-3 gap-px overflow-hidden rounded-2xl"
          style={{ backgroundColor: 'var(--gf-border)', border: '1px solid var(--gf-border)' }}>
          <StatTile value={user.current_streak} label="Day streak" tone="ember" />
          <StatTile
            value={user.weekly_workout_count}
            unit={` / ${user.weekly_goal || 3}`}
            label="This week"
          />
          <StatTile value={user.coins} label="Coins" tone="gold" />
        </div>

        {/* The coach's line for today, from the player's own numbers
            (see coachMoment). The pup is tappable: it cheers. */}
        <motion.section aria-label={`${COACH_NAME} says`}
          className="flex items-center gap-3 rounded-2xl py-2.5 pl-2 pr-3"
          style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
          initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
          <CoachPup pose={tip.pose} size={58} interactive className="flex-shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-body text-[10.5px] font-semibold uppercase tracking-[0.06em]"
              style={{ color: 'var(--gf-gold-text)' }}>{COACH_NAME}</p>
            <p className="mt-0.5 font-body text-sm leading-snug" style={{ color: 'var(--gf-text-primary)' }}>
              {tip.line}
            </p>
          </div>
          <button onClick={() => navigate('/coach')} aria-label={`Ask ${COACH_NAME}`}
            className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl transition-transform active:scale-95"
            style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
            <MessageCircle size={18} strokeWidth={2} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} />
          </button>
        </motion.section>

        {/* Primary action */}
        <div>
          <motion.button
            onClick={() => navigate('/train')}
            className="gf-cta flex h-14 w-full items-center justify-center gap-2.5 rounded-2xl font-heading font-bold transition-transform active:scale-[0.98]"
            style={{ fontSize: 15 }}
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35 }}
            whileTap={{ scale: 0.98 }}>
            <Dumbbell size={20} strokeWidth={2.1} aria-hidden="true" />
            Log a workout
          </motion.button>

          <div className="mt-2 grid grid-cols-3 gap-2">
            {secondaryActions.map((action, i) => (
              <motion.button key={action.label}
                onClick={() => navigate(action.path)}
                className="flex flex-col items-center gap-[7px] rounded-2xl px-2 pb-2.5 pt-3 transition-transform active:scale-95"
                style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
                initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 * i + 0.42 }}
                whileTap={{ scale: 0.95 }}>
                <action.icon size={21} strokeWidth={1.8} aria-hidden="true"
                  style={{ color: 'var(--gf-text-secondary)' }} />
                <span className="font-body text-[10.5px] font-semibold uppercase tracking-[0.04em]"
                  style={{ color: 'var(--gf-text-secondary)' }}>
                  {action.label}
                </span>
              </motion.button>
            ))}
          </div>
        </div>

        {/* Streak Calendar */}
        <StreakCalendar />

        {/* Progress chart */}
        <ProgressChart />

        {/* Recent Activity */}
        <div>
          <h2 className="font-heading font-black text-lg mb-3" style={{ color: 'var(--gf-text-primary)' }}>Recent Activity</h2>
          <div className="space-y-2">
            {recentWorkouts.length === 0 && (
              <button onClick={() => navigate('/train')}
                className="w-full rounded-2xl p-5 text-center transition-all active:scale-98"
                style={{ backgroundColor: 'rgba(244, 176, 68,0.06)', border: '1.5px dashed rgba(244, 176, 68,0.4)' }}>
                <Droplet size={30} strokeWidth={1.6} aria-hidden="true" className="mx-auto mb-1.5" style={{ color: 'var(--gf-text-secondary)' }} />
                <p className="font-heading font-black text-base" style={{ color: 'var(--gf-gold-text)' }}>
                  Log your first workout
                </p>
                <p className="font-body text-xs mt-0.5" style={{ color: 'var(--gf-text-secondary)' }}>
                  and earn the First Sweat badge
                </p>
              </button>
            )}
            {recentWorkouts.map((w, i) => (
              <motion.div key={w.id}
                className="rounded-2xl p-4 flex items-center justify-between"
                style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
                initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.1 * i + 0.5 }}>
                <div className="flex items-center gap-3">
                  <Icon name={disciplineIcon(w.exercise_type)} size={26} style={{ color: 'var(--gf-gold-text)' }} />
                  <div>
                    <p className="font-body font-semibold text-sm" style={{ color: 'var(--gf-text-primary)' }}>{w.exercise_type}</p>
                    <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
                      {w.duration_min} min · {formatDistanceToNow(new Date(w.logged_at), { addSuffix: true })}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-heading font-black text-sm" style={{ color: 'var(--gf-gold-text)' }}>+{(w.xp_earned ?? 0).toLocaleString()} XP</p>
                  <p className="font-mono text-xs font-semibold tabular-nums" style={{ color: 'var(--gf-ember-text)' }}>+{pluralize(w.coins_earned, 'coin')}</p>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </div>
        </ScreenTransition>

        <LevelUpOverlay />
        {showNotifs && <NotificationsPanel onClose={() => setShowNotifs(false)} />}
      </main>
      <BottomNav />
    </PullToRefresh>
  );
}