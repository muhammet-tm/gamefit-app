import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { AlertCircle, Calendar, ChevronLeft, ChevronRight, Dumbbell, Flame, Inbox, Zap } from 'lucide-react';
import ScreenHeader from '@/components/gamefit/ScreenHeader';
import ScreenTransition from '@/components/gamefit/ScreenTransition';
import { callRpc } from '@/api/supabase';
import { useGameFit } from '@/lib/GameFitContext';
import { pluralize } from '@/lib/plural';
import { monthlyView } from '@/lib/monthlySummary';
import BottomNav from '@/components/gamefit/BottomNav';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export default function MonthlySummary() {
  const navigate = useNavigate();
  const { user } = useGameFit();
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  // The latest answer, labelled with the month it is for. Only an answer for
  // the month on screen is shown (src/lib/monthlySummary.js), and only the
  // newest request may set it, so a slow answer for a month already left
  // cannot replace the current one.
  const [answer, setAnswer] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    latest.current += 1;
    const request = latest.current;
    callRpc('get_monthly_stats', { p_month: month, p_year: year }).then(
      (res) => {
        if (request === latest.current) setAnswer({ month, year, stats: res });
      },
      (err) => {
        console.error('Failed to fetch monthly stats:', err);
        if (request === latest.current) setAnswer({ month, year, error: true });
      },
    );
  }, [month, year, attempt]);

  const view = monthlyView({ month, year }, answer);
  const stats = view === 'stats' ? answer.stats : null;

  const retry = () => {
    setAnswer(null);
    setAttempt((n) => n + 1);
  };

  const handlePrevMonth = () => {
    if (month === 1) {
      setMonth(12);
      setYear(year - 1);
    } else {
      setMonth(month - 1);
    }
  };

  const handleNextMonth = () => {
    if (month === 12) {
      setMonth(1);
      setYear(year + 1);
    } else {
      setMonth(month + 1);
    }
  };

  return (
    <>
    <main className="min-h-screen pb-20" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <ScreenTransition direction="forward">
      <ScreenHeader
        title="Monthly Summary"
        subtitle={`${MONTHS[month - 1]} ${year}`}
      />

        {/* Month selector */}
        <div className="flex items-center justify-center gap-4 px-5 py-3">
          <button type="button" onClick={handlePrevMonth} className="p-2 rounded-lg transition" aria-label="Previous month">
            <ChevronLeft size={20} color="var(--gf-text-secondary)" aria-hidden="true" />
          </button>
          <button type="button" onClick={handleNextMonth} className="p-2 rounded-lg transition disabled:opacity-40" aria-label="Next month"
            disabled={month === now.getMonth() + 1 && year === now.getFullYear()}>
            <ChevronRight size={20} color="var(--gf-text-secondary)" aria-hidden="true" />
          </button>
        </div>

      {view === 'loading' ? (
        <div className="flex justify-center items-center h-64" role="status" aria-label={`Loading ${MONTHS[month - 1]} ${year}`}>
          <div className="animate-spin rounded-full h-12 w-12 border-b-2" style={{ borderColor: 'var(--gf-gold)' }} aria-hidden="true" />
        </div>
      ) : view === 'error' ? (
        <div className="px-5 pt-10 text-center" role="alert">
          <AlertCircle size={36} strokeWidth={1.5} aria-hidden="true" className="mx-auto mb-3" style={{ color: 'var(--gf-error)' }} />
          <p className="font-body text-sm mb-4" style={{ color: 'var(--gf-text-primary)' }}>
            Your {MONTHS[month - 1]} {year} summary could not be loaded. Check your connection and try again.
          </p>
          <button type="button" onClick={retry} className="px-5 py-2.5 rounded-xl font-heading font-black text-sm"
            style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' }}>
            Try again
          </button>
        </div>
      ) : view === 'empty' ? (
        <div className="px-5 pt-10 text-center">
          <Inbox size={36} strokeWidth={1.5} aria-hidden="true" className="mx-auto mb-3" style={{ color: 'var(--gf-text-secondary)' }} />
          <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>
            No workouts logged in {MONTHS[month - 1]} {year}. Start training to build your summary!
          </p>
        </div>
      ) : (
        <div className="px-5 pt-6 space-y-5">
          {/* Stats Grid */}
          <div className="grid grid-cols-2 gap-4">
            <motion.div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
              initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
              <div className="flex items-center gap-2 mb-2">
                <Zap size={18} color="var(--gf-gold-text)" />
                <p className="font-body text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--gf-text-secondary)' }}>XP Earned</p>
              </div>
              <p className="font-heading font-black text-3xl" style={{ color: 'var(--gf-text-primary)' }}>
                {stats.stats.totalXP.toLocaleString()}
              </p>
            </motion.div>

            <motion.div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
              initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
              <div className="flex items-center gap-2 mb-2">
                <Flame size={18} color="var(--gf-ember-text)" />
                <p className="font-body text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--gf-text-secondary)' }}>Est. Calories Burned</p>
              </div>
              <p className="font-heading font-black text-3xl" style={{ color: 'var(--gf-text-primary)' }}>
                {stats.stats.totalCaloriesBurned.toLocaleString()}
              </p>
              {/* A fixed rate per minute by workout type and intensity, not a measurement. */}
              <p className="font-body text-[11px] mt-1" style={{ color: 'var(--gf-text-secondary)' }}>
                Estimated from type, minutes and intensity
              </p>
            </motion.div>

            {/* Real counts only. This tile used to show "Weight Lifted": a flat
                900 kg for every strength workout, whatever its length, because
                a workout records no load (get_monthly_stats' est_weight). */}
            <motion.div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
              initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
              <div className="flex items-center gap-2 mb-2">
                <Dumbbell size={18} color="var(--gf-ember-text)" aria-hidden="true" />
                <p className="font-body text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--gf-text-secondary)' }}>Strength Sessions</p>
              </div>
              <p className="font-heading font-black text-3xl" style={{ color: 'var(--gf-text-primary)' }}>
                {(stats.breakdown?.['Weight Training']?.count ?? 0).toLocaleString()}
              </p>
            </motion.div>

            <motion.div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
              initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
              <div className="flex items-center gap-2 mb-2">
                <Calendar size={18} color="var(--chart-2)" aria-hidden="true" />
                <p className="font-body text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--gf-text-secondary)' }}>Workouts</p>
              </div>
              <p className="font-heading font-black text-3xl" style={{ color: 'var(--gf-text-primary)' }}>
                {stats.stats.totalWorkouts}
              </p>
            </motion.div>
          </div>

          {/* Key Metrics */}
          <div className="rounded-2xl p-4 space-y-3" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
            <h2 className="font-heading font-black text-base" style={{ color: 'var(--gf-text-primary)' }}>Key Metrics</h2>
            <div className="space-y-2">
              <div className="flex justify-between">
                <span className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>Total Duration</span>
                <span className="font-heading font-black" style={{ color: 'var(--gf-text-primary)' }}>
                  {stats.stats.totalDuration} min
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>Avg Duration / Workout</span>
                <span className="font-heading font-black" style={{ color: 'var(--gf-text-primary)' }}>
                  {Math.round(stats.stats.totalDuration / stats.stats.totalWorkouts)} min
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>Total Meal Calories</span>
                <span className="font-heading font-black" style={{ color: 'var(--gf-text-primary)' }}>
                  {stats.stats.totalMealCalories.toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>Avg Daily Calories</span>
                <span className="font-heading font-black" style={{ color: 'var(--gf-text-primary)' }}>
                  {stats.stats.averageCaloriesPerDay}
                </span>
              </div>
            </div>
          </div>

          {/* Exercise Breakdown */}
          {Object.keys(stats.breakdown).length > 0 && (
            <div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
              <h2 className="font-heading font-black text-base mb-3" style={{ color: 'var(--gf-text-primary)' }}>Exercise Breakdown</h2>
              <div className="space-y-2">
                {Object.entries(stats.breakdown).map(([type, data]) => (
                  <div key={type} className="flex items-center justify-between px-3 py-2 rounded-lg"
                    style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
                    <div className="flex-1">
                      <p className="font-body font-semibold text-sm" style={{ color: 'var(--gf-text-primary)' }}>{type}</p>
                      <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
                        {pluralize(data.count, 'session')} · {data.duration} min
                      </p>
                    </div>
                    <span className="font-heading font-black text-base" style={{ color: 'var(--gf-gold-text)' }}>
                      +{data.xp} XP
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Best Day */}
          {stats.bestDay && (
            <div className="rounded-2xl p-4" style={{ backgroundColor: 'linear-gradient(135deg, rgba(244, 176, 68,0.1), rgba(127, 187, 212,0.1))', border: '1px solid var(--gf-border)' }}>
              <h2 className="font-heading font-black text-base mb-2" style={{ color: 'var(--gf-text-primary)' }}>Best Day of the Month</h2>
              <div className="space-y-1">
                <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>
                  {new Date(stats.bestDay.date).toLocaleDateString()} · {stats.bestDay.exercise}
                </p>
                <p className="font-heading font-black text-2xl" style={{ color: 'var(--gf-gold-text)' }}>
                  +{stats.bestDay.xp} XP
                </p>
                <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
                  {pluralize(stats.bestDay.duration, 'minute')}
                </p>
              </div>
            </div>
          )}
        </div>
        )}
        </ScreenTransition>
        </main>
        <BottomNav />
        </>
        );
        }