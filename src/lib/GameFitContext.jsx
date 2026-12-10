import React, { createContext, useContext, useState, useCallback, useRef } from 'react';
import { getLevelForXP, getAvatarTier, LEVEL_THRESHOLDS } from './mockData';
import { supabase, getMe, updateProfile, callRpc } from '@/api/supabase';
import { normalizeAvatarConfig, isLegacyConfig } from '@/components/avatar/migrate';
import { normalizeKit } from '@/components/avatar/kitbag';
import { track, identify, resetAnalytics } from '@/lib/analytics';
import { dubaiMonth, liveStreak } from '@/lib/activityDay';
import { SIGNUP_PROFILE_KEY, pendingSignupFields } from '@/lib/signupProfile';
import { addTrainingDay } from '@/lib/activityDay';
import { trainingDaysForWeek } from '@/lib/weekTraining';
import { initialTheme, readStoredTheme, storeTheme, themeAfterLoad } from '@/lib/theme';

const deviceStorage = () => (typeof window !== 'undefined' ? window.localStorage : null);

const GameFitContext = createContext(null);

const FRESH_USER = {
  id: null,
  first_name: '',
  last_name: '',
  email: '',
  age: null,
  height_cm: null,
  weight_kg: null,
  bmi: null,
  account_type: 'regular',
  joined_at: null,
  total_xp: 0,
  current_level: 1,
  coins: 0,
  current_streak: 0,
  best_streak: 0,
  weekly_workout_count: 0,
  last_workout_date: null,
  last_workout_day: null,   // profiles.last_workout_day, the Dubai date
  avatar_tier: 1,
  fitness_goal: 'General Fitness',
  fitness_level: 'Beginner',
  gender: 'male',
  avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
  connected_apps: [],
  onboarding_complete: false,
  ai_requests_this_month: 0,
  theme_preference: 'dark',
  weekly_goal: 3,
  badges: [],
  owned_accessories: [],
  equipped_kit: {},
  calorie_goal: null,
  role: 'user',
};

function mapWorkoutRow(w) {
  return {
    id: w.id,
    user_id: w.user_id,
    exercise_type: w.exercise_type,
    duration_min: w.duration_min,
    intensity_level: w.intensity_level,
    xp_earned: w.xp_earned,
    coins_earned: w.coins_earned,
    notes: w.notes || '',
    logged_at: w.created_at,
  };
}

export function GameFitProvider({ children }) {
  const [user, setUser] = useState(FRESH_USER);
  const [workouts, setWorkouts] = useState([]);
  const [notifications, setNotifications] = useState([]);
  // The choice stored in this browser, else the device's setting (theme.js).
  const [theme, setTheme] = useState(() => initialTheme({
    stored: readStoredTheme(deviceStorage()),
    prefersDark: typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : undefined,
  }));
  const [levelUpData, setLevelUpData] = useState(null);
  const [lastWorkoutResult, setLastWorkoutResult] = useState(null);
  // Every workout the account has logged, counted by the server. `workouts`
  // holds only the newest 20, so its length is not the total. Null until the
  // count arrives; readers fall back to workouts.length meanwhile.
  const [workoutCount, setWorkoutCount] = useState(null);
  // Bumped on logout, so a load still in flight cannot put the previous
  // account's data back on screen once it lands.
  const sessionGeneration = useRef(0);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);

  // Load the profile — the server is the single source of truth for all
  // stats. The old version re-derived XP/coins by summing workout records
  // (which made spent coins reappear on refresh); now they're just columns.
  // refreshUser() runs the same load again (pull-to-refresh on Home, and the
  // return from Stripe Checkout, where the webhook lands after the page).
  const loadUser = useCallback(async () => {
    const generation = sessionGeneration.current;
    const stale = () => generation !== sessionGeneration.current;
    try {
      const me = await getMe();
      if (stale()) return;
      if (!me?.id) {
        setLoading(false);
        return;
      }
      setIsAuthenticated(true);

      // Details typed on the sign-up form before the email was confirmed.
      // Copy them into empty profile fields, then clear the entry so it is
      // not carried in every access token. The entry is cleared only once
      // nothing is left to copy, so a failed write is retried next load.
      if (me.signup_profile) {
        const fields = pendingSignupFields(me.signup_profile, me);
        let copied = !fields;
        if (fields) {
          try {
            await updateProfile(fields);
            Object.assign(me, fields);
            copied = true;
          } catch (_) { /* keep the entry; the next load tries again */ }
        }
        if (copied) {
          supabase.auth.updateUser({ data: { [SIGNUP_PROFILE_KEY]: null } }).catch(() => {});
        }
      }

      const [workoutsRes, aiCountRes, workoutCountRes] = await Promise.all([
        supabase.from('workouts').select('*')
          .order('created_at', { ascending: false }).limit(20),
        supabase.from('ai_request_logs').select('id', { count: 'exact', head: true })
          .eq('month_key', dubaiMonth()),
        supabase.from('workouts').select('id', { count: 'exact', head: true })
          .eq('user_id', me.id),
      ]);
      if (stale()) return;

      const rows = workoutsRes.data ?? [];
      // Training days in this Dubai week, Monday to Sunday (activityDay.js).
      const weeklyCount = await trainingDaysForWeek(me.id, rows, 20);
      if (stale()) return;

      const nameParts = (me.full_name || '').split(' ');

      setUser({
        ...FRESH_USER,
        id: me.id,
        email: me.email,
        first_name: me.first_name || nameParts[0] || '',
        last_name: me.last_name || nameParts.slice(1).join(' ') || '',
        age: me.age ?? null,
        height_cm: me.height_cm ?? null,
        weight_kg: me.weight_kg ?? null,
        bmi: me.bmi ?? null,
        account_type: me.account_type || 'regular',
        fitness_goal: me.fitness_goal || FRESH_USER.fitness_goal,
        fitness_level: me.fitness_level || FRESH_USER.fitness_level,
        gender: me.gender || FRESH_USER.gender,
        avatar_config: normalizeAvatarConfig(me.avatar_config, { gender: me.gender }),
        connected_apps: me.connected_apps || [],
        onboarding_complete: me.onboarding_complete || false,
        theme_preference: me.theme_preference || theme,
        calorie_goal: me.calorie_goal ?? null,
        weekly_goal: me.weekly_goal ?? 3,
        role: me.role || 'user',
        joined_at: me.created_at || null,
        // server-authoritative stats
        total_xp: me.total_xp ?? 0,
        current_level: me.current_level ?? 1,
        avatar_tier: getAvatarTier(me.current_level ?? 1),
        coins: (me.total_coins_earned ?? 0) - (me.total_coins_spent ?? 0),
        // The stored count is only rewritten by the next workout, so a
        // streak that ended weeks ago still reads as live. liveStreak()
        // applies the server's own rule (Dubai days) at read time.
        current_streak: liveStreak(me.current_streak, me.last_workout_day),
        last_workout_day: me.last_workout_day ?? null,
        best_streak: me.best_streak ?? 0,
        badges: me.badges || [],
        owned_accessories: me.owned_accessories || [],
        equipped_kit: normalizeKit(me.equipped_kit, me.owned_accessories),
        weekly_workout_count: weeklyCount,
        last_workout_date: rows[0]?.created_at ?? null,
        ai_requests_this_month: aiCountRes.count ?? 0,
      });

      setWorkouts(rows.map(mapWorkoutRow));
      setWorkoutCount(workoutCountRes.count ?? null);
      identify(me.id, { account_type: me.account_type || 'regular', level: me.current_level ?? 1 });

      // one-time upgrade of old avatar configs to the current shape
      if (isLegacyConfig(me.avatar_config)) {
        updateProfile({
          avatar_config: normalizeAvatarConfig(me.avatar_config, { gender: me.gender }),
        }).catch(() => {});
      }
    } catch (e) {
      // Not logged in
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadUser();
  }, [loadUser]);

  const unreadCount = notifications.filter(n => !n.is_read).length;

  // The switch is remembered in this browser and on the profile. A failed
  // profile write is not undone: the theme is this device's display, and the
  // browser still holds it.
  const toggleTheme = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    setUser(u => ({ ...u, theme_preference: next }));
    storeTheme(deviceStorage(), next);
    if (isAuthenticated) {
      updateProfile({ theme_preference: next })
        .catch(err => console.warn('Theme not saved to the profile:', err.message));
    }
  }, [theme, isAuthenticated]);

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  // Once an account has loaded, a choice made on another device applies here.
  React.useEffect(() => {
    if (!user.id) return;
    setTheme(t => themeAfterLoad({
      stored: readStoredTheme(deviceStorage()), profileTheme: user.theme_preference, current: t,
    }));
    // Only when an account loads; later changes come from the switch itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);

  // A phone app is often left open overnight and resumed the next day, so the
  // streak is checked again whenever the app comes back to the foreground.
  // liveStreak() only ever lowers a lapsed streak to 0, so repeating it is
  // harmless; a new workout still sets the count from the server.
  React.useEffect(() => {
    const recheck = () => {
      if (document.visibilityState !== 'visible') return;
      setUser(u => {
        const live = liveStreak(u.current_streak, u.last_workout_day);
        return live === u.current_streak ? u : { ...u, current_streak: live };
      });
    };
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, []);

  // Log a workout. The UI updates instantly with a local preview; the server
  // computes the real XP/coins/streak/badges and its answer overwrites the
  // preview (so nobody can cheat, and every device agrees).
  const addWorkout = useCallback(async (workout) => {
    const prevUser = user;
    const prevWorkouts = workouts;
    // The previous workout's answer must not stand in for this one's while
    // the server works (the completion screen read it as this workout's).
    setLastWorkoutResult(null);

    const optimistic = {
      ...workout,
      id: `pending-${Date.now()}`,
      user_id: user.id,
      logged_at: new Date().toISOString(),
    };
    setWorkouts(prev => [optimistic, ...prev]);
    setUser(prev => ({
      ...prev,
      total_xp: prev.total_xp + (workout.xp_earned || 0),
      coins: prev.coins + (workout.coins_earned || 0),
      weekly_workout_count: addTrainingDay(prev.weekly_workout_count, prev.last_workout_day),
      last_workout_date: optimistic.logged_at,
    }));

    try {
      const res = await callRpc('log_workout', {
        p_exercise_type: workout.exercise_type,
        p_duration_min: workout.duration_min,
        p_intensity: workout.intensity_level,
        p_notes: workout.notes || '',
      });

      // reconcile with the server's authoritative numbers
      // (A refreshUser() that ran meanwhile may already hold the saved row.)
      setWorkouts(prev => [
        mapWorkoutRow(res.workout),
        ...prev.filter(w => w.id !== optimistic.id && w.id !== res.workout.id),
      ]);
      // Counted again rather than +1: a refreshUser() that ran while the
      // server saved may already have counted this workout.
      if (res.workout.user_id) {
        supabase.from('workouts').select('id', { count: 'exact', head: true }).eq('user_id', res.workout.user_id)
          .then(({ count }) => { if (typeof count === 'number') setWorkoutCount(count); }, () => {});
      }
      setUser(prev => ({
        ...prev,
        total_xp: res.user.total_xp,
        current_level: res.user.current_level,
        avatar_tier: res.user.avatar_tier,
        coins: res.user.coins,
        current_streak: res.user.current_streak,
        last_workout_day: res.user.last_workout_day ?? prev.last_workout_day,
        best_streak: res.user.best_streak,
        badges: res.new_badges?.length
          ? [...new Set([...(prev.badges || []), ...res.new_badges])]
          : prev.badges,
      }));

      if (res.level_up) {
        setLevelUpData({
          newLevel: res.level_up.new_level,
          newTier: res.level_up.new_tier,
          // The tier before this level-up, so the overlay can animate in only
          // the gear that was actually earned — and so it can tell an evolution
          // from a plain level-up inside the same tier.
          prevTier: prevUser?.avatar_tier ?? res.level_up.new_tier,
          bonusCoins: res.level_up.bonus_coins,
        });
      }
      setLastWorkoutResult(res);
      track(res.workout?.total_xp_after === res.workout?.xp_earned ? 'first_workout_logged' : 'workout_logged', {
        exercise_type: workout.exercise_type,
        duration_min: workout.duration_min,
        intensity: workout.intensity_level,
        level_up: !!res.level_up,
      });
      return res;
    } catch (err) {
      console.warn('Workout save failed:', err.message);
      setUser(prevUser);
      setWorkouts(prevWorkouts);
      throw err;
    }
  }, [user, workouts]);

  const claimLevelUp = useCallback(() => {
    setLevelUpData(null);
  }, []);

  const markNotificationRead = useCallback((id) => {
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, is_read: true } : n));
  }, []);

  const markAllRead = useCallback(() => {
    setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
  }, []);

  const updateUser = useCallback(async (updates) => {
    // Only profile fields a user may edit about themselves. Economy, premium,
    // and accessories are server-owned (the database also refuses them).
    const SAFE_FIELDS = [
      'first_name', 'last_name', 'fitness_goal', 'fitness_level',
      'age', 'height_cm', 'weight_kg', 'bmi', 'gender',
      'avatar_config', 'connected_apps', 'onboarding_complete',
      'theme_preference', 'calorie_goal', 'weekly_goal',
    ];
    const safeUpdates = {};
    for (const key of SAFE_FIELDS) {
      if (key in updates) safeUpdates[key] = updates[key];
    }
    if (Object.keys(safeUpdates).length === 0) return;

    const prevUser = user;
    setUser(prev => ({ ...prev, ...safeUpdates }));
    try {
      await updateProfile(safeUpdates);
    } catch (err) {
      console.warn('Profile update failed:', err.message);
      setUser(prevUser);
      throw err;
    }
  }, [user]);

  // The Kit Bag: buy an item (it is equipped in its slot at once), equip one
  // already owned, or take a slot's item off. The server checks price,
  // balance and ownership atomically, so double-spends and free items are
  // impossible; the client only shows the result.
  const kitBag = useCallback(async (action, itemId = null, slot = null) => {
    try {
      const res = await callRpc('kit_bag', {
        p_action: action,
        p_item_id: itemId,
        p_slot: slot,
      });
      setUser(prev => ({
        ...prev,
        coins: res.coins,
        owned_accessories: res.owned_accessories,
        equipped_kit: normalizeKit(res.equipped_kit, res.owned_accessories),
      }));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, []);

  const login = useCallback((userData) => {
    setUser(userData || FRESH_USER);
    setIsAuthenticated(true);
  }, []);

  const logout = useCallback(async () => {
    sessionGeneration.current += 1;
    resetAnalytics();
    await supabase.auth.signOut();
    setIsAuthenticated(false);
    setUser(FRESH_USER);
    setWorkouts([]);
    setWorkoutCount(null);
    setLastWorkoutResult(null);
  }, []);

  const incrementAIRequests = useCallback(() => {
    setUser(prev => ({ ...prev, ai_requests_this_month: prev.ai_requests_this_month + 1 }));
  }, []);

  // Merge badges a SECURITY DEFINER function just awarded (e.g. log_pr) into
  // local state, so they show without a reload. Server remains the truth.
  const applyServerBadges = useCallback((newBadges) => {
    if (!newBadges?.length) return;
    setUser(prev => ({ ...prev, badges: [...new Set([...(prev.badges || []), ...newBadges])] }));
  }, []);

  return (
    <GameFitContext.Provider value={{
      user, workouts, workoutCount, notifications, theme, levelUpData, lastWorkoutResult,
      isAuthenticated, loading,
      unreadCount, toggleTheme, addWorkout, claimLevelUp,
      markNotificationRead, markAllRead, updateUser, refreshUser: loadUser,
      kitBag,
      login, logout, incrementAIRequests, applyServerBadges,
      LEVEL_THRESHOLDS,
    }}>
      {children}
    </GameFitContext.Provider>
  );
}

export function useGameFit() {
  const ctx = useContext(GameFitContext);
  if (!ctx) throw new Error('useGameFit must be used within GameFitProvider');
  return ctx;
}
