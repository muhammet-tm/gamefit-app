import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Lock, Camera, Plus, Trash2, Loader2, Crown, X, Sunrise, Apple, Salad, Cookie,
  UtensilsCrossed, Moon, Flame, Beef, Wheat, Droplet, Pencil, TriangleAlert,
} from 'lucide-react';
import { supabase, invokeFunction } from '@/api/supabase';
import { usePremium } from '@/hooks/usePremium';
import { useGameFit } from '@/lib/GameFitContext';
import ActionSheet, { SelectTrigger } from '@/components/gamefit/ActionSheet';
import NutritionPlanCard from '@/components/gamefit/NutritionPlanCard';
import { MEAL_NAME_MAX_LENGTH, MEAL_TYPES, calorieGoalSchema, mealEntrySchema, validate } from '@/lib/validation';
import { PHOTO_TYPE, discardMealPhoto, mealPhotoName, prepareMealPhoto } from '@/lib/mealPhoto';

// "today" in the user's timezone (UAE) — not UTC, so late-evening meals
// don't land on tomorrow's log
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const MEAL_ICONS = {
  'Breakfast': Sunrise, 'Morning Snack': Apple, 'Lunch': Salad,
  'Afternoon Snack': Cookie, 'Dinner': UtensilsCrossed, 'Evening Snack': Moon,
};

const DEFAULT_GOALS = { calories: 2000, protein_g: 150, carbs_g: 200, fat_g: 65 };

// The three macros are a data series, so they take the chart series tokens
// (src/index.css), which are set per theme. They were the dark theme's
// literals (#E5614A, #7FBBD4, #F59E0B), 2.1 to 3.4:1 as text on the light
// theme's white (axe, 29 November 2026).
const MACRO_COLORS = { protein: 'var(--chart-5)', carbs: 'var(--chart-2)', fat: 'var(--chart-1)' };

function CalorieRing({ consumed, goal }) {
  const radius = 52;
  const circ = 2 * Math.PI * radius;
  const pct = Math.min(consumed / Math.max(goal, 1), 1);
  const remaining = Math.max(goal - consumed, 0);
  const over = consumed > goal;
  return (
    <div className="relative w-36 h-36 flex items-center justify-center flex-shrink-0">
      <svg width="144" height="144" className="-rotate-90">
        <circle cx="72" cy="72" r={radius} fill="none" stroke="var(--gf-border)" strokeWidth="10" />
        <circle cx="72" cy="72" r={radius} fill="none"
          stroke={over ? 'var(--gf-error)' : 'var(--gf-gold)'}
          strokeWidth="10"
          strokeDasharray={circ}
          strokeDashoffset={circ * (1 - pct)}
          strokeLinecap="round"
          style={{ transition: 'stroke-dashoffset 0.8s ease' }}
        />
      </svg>
      <div className="absolute flex flex-col items-center">
        {/* Grouped like the goal beside it: "2,000", not "2000". */}
        <span className="font-heading font-black text-2xl leading-none" style={{ color: over ? 'var(--gf-error)' : 'var(--gf-text-primary)' }}>
          {(over ? consumed - goal : remaining).toLocaleString()}
        </span>
        <span className="font-body text-[10px] mt-0.5" style={{ color: 'var(--gf-text-secondary)' }}>
          {over ? 'over' : 'remaining'}
        </span>
      </div>
    </div>
  );
}

function MacroBar({ label, consumed, goal, color }) {
  const pct = Math.min((consumed / Math.max(goal, 1)) * 100, 100);
  return (
    <div className="flex-1">
      <div className="flex justify-between mb-1">
        <span className="font-body text-[10px] font-semibold uppercase tracking-wider" style={{ color }}>{label}</span>
        <span className="font-body text-[10px]" style={{ color: 'var(--gf-text-secondary)' }}>{Math.round(consumed)}/{goal}g</span>
      </div>
      <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--gf-border)' }}>
        <motion.div className="h-full rounded-full" style={{ backgroundColor: color }}
          initial={{ width: 0 }} animate={{ width: `${pct}%` }}
          transition={{ duration: 0.8, ease: 'easeOut' }} />
      </div>
    </div>
  );
}

function AddMealModal({ onSave, onClose }) {
  const [form, setForm] = useState({ meal_name: '', meal_type: 'Breakfast', calories: '', protein_g: '', carbs_g: '', fat_g: '' });
  const [showMealTypeSheet, setShowMealTypeSheet] = useState(false);
  const set = (k, v) => setForm(p => ({ ...p, [k]: v }));
  const valid = validate(mealEntrySchema, form).ok;

  return (
    <motion.div className="fixed inset-0 z-50 flex items-end justify-center"
      style={{ backgroundColor: 'rgba(0,0,0,0.6)' }}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      onClick={onClose}>
      <motion.div role="dialog" aria-modal="true" aria-labelledby="add-meal-heading"
        className="w-full max-w-lg rounded-t-3xl p-6 space-y-4 pb-10"
        style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
        initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
        transition={{ type: 'spring', damping: 28, stiffness: 300 }}
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 id="add-meal-heading" className="font-heading font-black text-xl" style={{ color: 'var(--gf-text-primary)' }}>Add Meal</h2>
          <button type="button" onClick={onClose} aria-label="Close"><X size={20} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} /></button>
        </div>
        <input aria-label="Meal name" maxLength={MEAL_NAME_MAX_LENGTH} placeholder="Meal name (e.g. Salmon & Broccoli)" value={form.meal_name}
          onChange={e => set('meal_name', e.target.value)}
          className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none"
          style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' }} />
        <div className="grid grid-cols-2 gap-3">
          <SelectTrigger 
            value={form.meal_type}
            label="Meal type"
            onClick={() => setShowMealTypeSheet(true)}
          />
          <input aria-label="Calories (kcal)" placeholder="Calories *" type="number" inputMode="numeric" min="0" max="10000" value={form.calories} onChange={e => set('calories', e.target.value)}
            className="px-3 py-3 rounded-xl font-body text-sm outline-none"
            style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' }} />
        </div>
        <div className="grid grid-cols-3 gap-3">
          {/* The typed value is ink on the elevated ground; the macro colour
              marks the edge. As text, the dark theme's coral is 4.3:1 on
              --gf-bg-elevated, under the 4.5 body text needs. */}
          {[['protein_g', 'Protein (g)', MACRO_COLORS.protein], ['carbs_g', 'Carbs (g)', MACRO_COLORS.carbs], ['fat_g', 'Fat (g)', MACRO_COLORS.fat]].map(([k, label, color]) => (
            <input key={k} aria-label={label} placeholder={label} type="number" inputMode="decimal" min="0" max="1000" value={form[k]} onChange={e => set(k, e.target.value)}
              className="px-3 py-3 rounded-xl font-body text-xs outline-none"
              style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: `1px solid ${form[k] ? color : 'var(--gf-border)'}` }} />
          ))}
        </div>
        <button onClick={() => { const r = validate(mealEntrySchema, form); if (r.ok) onSave(r.data); }} disabled={!valid}
          className="gf-cta w-full py-4 rounded-2xl font-heading font-black text-lg flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-40">
          <Plus size={20} /> Save Meal
        </button>
      </motion.div>

      <ActionSheet
        isOpen={showMealTypeSheet}
        onClose={() => setShowMealTypeSheet(false)}
        title="Meal Type"
        options={MEAL_TYPES.map(t => ({
          label: t,
          selected: form.meal_type === t,
          onSelect: () => set('meal_type', t)
        }))}
      />
    </motion.div>
  );
}

/**
 * What the photo estimate may be used for, shown on the estimate sheet above
 * the fields and the save button, so it is read before anything is saved.
 *
 * The wording follows the meal evaluation of 29 November 2026 (eval/meal, run
 * on d1de16b: 100 Nutrition5k dishes, three answers each, 297 answers with
 * usable numbers): the calorie estimate's mean absolute percentage error was
 * 45.5%, one answer in three (99 of 297) was within 20% of the measured value,
 * 90 of 297 were off by half or more, and 55 of the 60 answers for meals of
 * 650 kcal or more were too low, by 360 kcal on average. Carbohydrate and fat
 * did little better than one fixed guess for every dish. Change the sentence
 * only with new numbers; tests/audit-round.spec.js holds the same text.
 */
const MEAL_ESTIMATE_NOTICE =
  'This is a rough estimate from a photo. It can be off by half or more, and large meals are usually underestimated. '
  + 'Check and correct the values before saving. Do not use it for medical or diet decisions.';

/** The editable copy of an estimate: numbers as the fields hold them, rounded for a person. */
function estimateToForm(result) {
  const grams = (v) => (Number.isFinite(Number(v)) ? String(Math.round(Number(v) * 10) / 10) : '');
  return {
    meal_name: String(result?.meal_name ?? '').slice(0, MEAL_NAME_MAX_LENGTH),
    meal_type: result?.meal_type || 'Lunch',
    calories: Number.isFinite(Number(result?.calories)) ? String(Math.round(Number(result.calories))) : '',
    protein_g: grams(result?.protein_g),
    carbs_g: grams(result?.carbs_g),
    fat_g: grams(result?.fat_g),
  };
}

/**
 * The meal-photo estimate, which the user can correct before saving.
 *
 * The values are an estimate from a picture, so every one of them is an input
 * the user can change: the name, the meal type, calories and the three
 * macronutrients. Saving checks them with the same schema as a meal typed by
 * hand. Correcting costs nothing: there is no second AI call. "Fix Results"
 * used to open the camera again and spend another analysis (code audit of
 * 29 November 2026, M2); taking a new photo is still offered, and says so.
 */
function MealEstimateSheet({ result, onSave, onRetake, onClose }) {
  const [form, setForm] = useState(() => estimateToForm(result));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [showMealTypeSheet, setShowMealTypeSheet] = useState(false);
  const set = (k, v) => { setForm((p) => ({ ...p, [k]: v })); setError(''); };
  const edited = JSON.stringify(form) !== JSON.stringify(estimateToForm(result));
  const fieldStyle = { backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' };
  const hasScore = result.health_score != null && Number.isFinite(Number(result.health_score));

  const save = async () => {
    const checked = validate(mealEntrySchema, form);
    if (!checked.ok) { setError(checked.message); return; }
    setSaving(true);
    const message = await onSave({ ...checked.data, image_url: result.image_url, health_score: hasScore ? Number(result.health_score) : null });
    setSaving(false);
    if (message) setError(message);
  };

  return (
    <motion.div className="fixed inset-0 z-50 flex items-end justify-center"
      style={{ backgroundColor: 'rgba(0,0,0,0.7)' }}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div role="dialog" aria-modal="true" aria-labelledby="meal-estimate-heading"
        aria-describedby="meal-estimate-notice"
        className="w-full max-w-lg rounded-t-3xl overflow-y-auto max-h-[92vh]"
        style={{ backgroundColor: 'var(--gf-bg-surface)', paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom))' }}
        initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
        transition={{ type: 'spring', damping: 28, stiffness: 300 }}>
        {result.image_url && (
          <div className="relative h-40 w-full overflow-hidden">
            <img src={result.image_url} alt="Your meal photo" className="w-full h-full object-cover" />
            <div className="absolute inset-0" style={{ background: 'linear-gradient(to bottom, transparent 50%, var(--gf-bg-surface) 100%)' }} />
          </div>
        )}
        <div className="px-6 pt-4 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <h2 id="meal-estimate-heading" className="font-heading font-black text-xl" style={{ color: 'var(--gf-text-primary)' }}>
              Check the estimate
            </h2>
            <button type="button" onClick={onClose} aria-label="Close without saving" className="p-1">
              <X size={20} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} />
            </button>
          </div>

          {/* The limits of the estimate, above every field and the save
              button, and named as the dialog's description so a screen
              reader reads it on opening. Ink on the elevated ground (over
              13:1 in both themes); the icon is --gf-ember-text, 4.97:1 light
              and 5.2:1 dark on that ground. It replaces the old subtitle,
              which said only "correct anything that looks wrong". */}
          <div id="meal-estimate-notice" role="note"
            className="flex items-start gap-2.5 rounded-xl px-3.5 py-3"
            style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)' }}>
            <TriangleAlert size={16} strokeWidth={2.4} aria-hidden="true" className="flex-shrink-0 mt-0.5" style={{ color: 'var(--gf-ember-text)' }} />
            <p className="font-body text-sm" style={{ color: 'var(--gf-text-primary)' }}>{MEAL_ESTIMATE_NOTICE}</p>
          </div>

          {result.notes && (
            <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>{result.notes}</p>
          )}
          {hasScore && (
            <div className="flex items-center gap-2">
              <span className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>Health score</span>
              <div className="flex-1 h-1.5 w-24 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--gf-border)' }}>
                <div className="h-full rounded-full" style={{ width: `${Number(result.health_score) * 10}%`, backgroundColor: 'var(--gf-success)' }} />
              </div>
              <span className="font-body text-xs font-bold" style={{ color: 'var(--gf-text-primary)' }}>{Number(result.health_score)}/10</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="estimate-name" className="font-body text-sm font-semibold block" style={{ color: 'var(--gf-text-primary)' }}>Meal name</label>
            <input id="estimate-name" type="text" value={form.meal_name} maxLength={MEAL_NAME_MAX_LENGTH}
              onChange={(e) => set('meal_name', e.target.value)}
              className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none" style={fieldStyle} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <SelectTrigger value={form.meal_type} label="Meal type" onClick={() => setShowMealTypeSheet(true)} />
            <div className="space-y-1.5">
              <label htmlFor="estimate-calories" className="font-body text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--gf-text-primary)' }}>
                <Flame size={13} aria-hidden="true" style={{ color: 'var(--gf-ember-text)' }} /> Calories (kcal)
              </label>
              <input id="estimate-calories" type="number" inputMode="numeric" min="0" max="10000" step="1"
                value={form.calories} onChange={(e) => set('calories', e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl font-heading font-black text-lg outline-none" style={fieldStyle} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {[
              { key: 'protein_g', id: 'estimate-protein', label: 'Protein (g)', Icon: Beef },
              { key: 'carbs_g', id: 'estimate-carbs', label: 'Carbs (g)', Icon: Wheat },
              { key: 'fat_g', id: 'estimate-fat', label: 'Fat (g)', Icon: Droplet },
            ].map((m) => (
              <div key={m.key} className="space-y-1.5">
                <label htmlFor={m.id} className="font-body text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--gf-text-primary)' }}>
                  <m.Icon size={13} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} /> {m.label}
                </label>
                <input id={m.id} type="number" inputMode="decimal" min="0" max="1000" step="0.1"
                  value={form[m.key]} onChange={(e) => set(m.key, e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl font-body text-sm outline-none" style={fieldStyle} />
              </div>
            ))}
          </div>

          {error && (
            <p role="alert" className="font-body text-sm" style={{ color: 'var(--gf-error)' }}>{error}</p>
          )}

          <button type="button" onClick={save} disabled={saving}
            className="gf-cta w-full py-3.5 rounded-2xl font-heading font-black text-base flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-70">
            {saving ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
            {edited ? 'Save corrected meal' : 'Save meal'}
          </button>
          <button type="button" onClick={onRetake}
            className="w-full py-3 rounded-2xl font-body font-semibold text-sm flex items-center justify-center gap-2"
            style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' }}>
            <Camera size={16} strokeWidth={2.2} aria-hidden="true" /> Take a new photo (uses another analysis)
          </button>
        </div>
      </motion.div>

      <ActionSheet
        isOpen={showMealTypeSheet}
        onClose={() => setShowMealTypeSheet(false)}
        title="Meal Type"
        options={MEAL_TYPES.map((t) => ({ label: t, selected: form.meal_type === t, onSelect: () => set('meal_type', t) }))}
      />
    </motion.div>
  );
}

export default function NutritionTab({ user, atLimit, onLimitHit, incrementAIRequests }) {
  // The server's live answer, not account_type alone (src/lib/premiumStatus.js).
  const { isPremium } = usePremium();
  const fileInputRef = useRef(null);

  const [meals, setMeals] = useState([]);
  const [loadingMeals, setLoadingMeals] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showSnapResult, setShowSnapResult] = useState(null);
  const [snapLoading, setSnapLoading] = useState(false);
  const [snapError, setSnapError] = useState('');
  // The goal is read from the profile in the context, not copied into this
  // tab. The tab is mounted again on every switch between Coach tabs, and a
  // copy started from the old user.calorie_goal, so a new goal went back to
  // the old one (app audit of 10 December 2026, finding 10).
  const { updateUser } = useGameFit();
  const calorieGoal = user.calorie_goal || DEFAULT_GOALS.calories;
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalInput, setGoalInput] = useState(String(calorieGoal));
  const [goalError, setGoalError] = useState('');
  const goalSaving = useRef(false);

  const handleCloseAddModal = () => {
    setShowAddModal(false);
  };

  const goals = {
    calories: calorieGoal,
    protein_g: Math.round(calorieGoal * 0.3 / 4),
    carbs_g: Math.round(calorieGoal * 0.4 / 4),
    fat_g: Math.round(calorieGoal * 0.3 / 9),
  };

  const todayStr = today();

  useEffect(() => {
    if (!user?.id) { setLoadingMeals(false); return; }
    supabase.from('meal_logs').select('*')
      .eq('logged_date', todayStr)
      .order('created_at', { ascending: false })
      .limit(50)
      .then(({ data }) => setMeals(data ?? []))
      .then(undefined, () => setMeals([]))
      .finally(() => setLoadingMeals(false));
  }, [user?.id]);

  const totals = meals.reduce((acc, m) => ({
    calories: acc.calories + (m.calories || 0),
    protein_g: acc.protein_g + (m.protein_g || 0),
    carbs_g: acc.carbs_g + (m.carbs_g || 0),
    fat_g: acc.fat_g + (m.fat_g || 0),
  }), { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });

  /**
   * Save a meal checked by mealEntrySchema (typed by hand, or an estimate the
   * user confirmed or corrected). Returns '' on success, or the sentence to
   * show when the save failed.
   */
  const handleSaveMeal = async (meal) => {
    if (!user?.id) return 'You are not signed in.';
    const entry = {
      user_id: user.id,
      meal_name: meal.meal_name,
      meal_type: meal.meal_type || 'Breakfast',
      calories: meal.calories,
      protein_g: meal.protein_g,
      carbs_g: meal.carbs_g,
      fat_g: meal.fat_g,
      image_url: meal.image_url || null,
      health_score: meal.health_score ?? null,
      logged_date: todayStr,
    };
    const { data: saved, error } = await supabase
      .from('meal_logs').insert(entry).select().single();
    if (error) {
      console.error('Meal save failed:', error.message);
      return 'The meal could not be saved. Please try again.';
    }
    setMeals(prev => [saved, ...prev]);
    setShowAddModal(false);
    setShowSnapResult(null);
    return '';
  };

  const handleDeleteMeal = async (id) => {
    await supabase.from('meal_logs').delete().eq('id', id);
    setMeals(prev => prev.filter(m => m.id !== id));
  };

  const startEditingGoal = () => {
    setGoalInput(String(calorieGoal));
    setGoalError('');
    setEditingGoal(true);
  };

  // updateUser shows the new goal at once, writes it to the profile, and puts
  // the old one back if the write fails; the failure is said, not swallowed.
  // An empty field changes nothing.
  const handleSaveGoal = async () => {
    // Enter closes the field, and closing it can fire its blur as well.
    if (!editingGoal || goalSaving.current) return;
    goalSaving.current = true;
    setEditingGoal(false);
    try {
      await saveGoal();
    } finally {
      goalSaving.current = false;
    }
  };

  const saveGoal = async () => {
    if (String(goalInput).trim() === '') return;
    const res = validate(calorieGoalSchema, goalInput);
    if (!res.ok) {
      setGoalError(res.message);
      return;
    }
    setGoalError('');
    if (res.data === user.calorie_goal) return;
    try {
      await updateUser({ calorie_goal: res.data });
    } catch (_) {
      setGoalError('Your goal was not saved. Check your connection and try again.');
    }
  };

  const handleSnapPhoto = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSnapLoading(true);
    setSnapError('');
    // The path of a photo that is in the bucket but not yet analyzed. If the
    // analysis fails, the photo is removed again (best effort).
    let unanalyzed = null;
    try {
      // Re-encode first: the upload is a new JPEG with no EXIF, GPS or device
      // data in it, at most 1,600 px on its long side (src/lib/mealPhoto.js).
      // If the photo cannot be decoded, nothing is uploaded.
      const photo = await prepareMealPhoto(file);

      // Upload into the user's private folder, then let the server analyze it.
      // The server accepts exactly "<my id>/<plain file name>": letters,
      // digits, dot, underscore and hyphen, with no ".." (see
      // supabase/functions/_shared/meal-path.ts). mealPhotoName() fits that,
      // and leaves the original file name (which can name a place or a
      // person) behind.
      const path = `${user.id}/${mealPhotoName()}`;
      const { error: upError } = await supabase.storage
        .from('meal-photos').upload(path, photo, { contentType: PHOTO_TYPE });
      if (upError) throw new Error('The photo could not be uploaded. Please try again.');
      unanalyzed = path;

      let res;
      try {
        res = await invokeFunction('coach-g', { type: 'meal_analysis', image_path: path });
      } catch (err) {
        if (err.premium_required) {
          void discardMealPhoto(supabase.storage, unanalyzed);
          unanalyzed = null;
          onLimitHit?.();
          return;
        }
        // The server's own sentence: "Could not analyze this photo — try a
        // clearer shot.", the daily limit, a size refusal, and so on.
        throw err;
      }
      const result = res?.analysis;
      if (!result) throw new Error('The analysis came back empty. Please try again.');
      unanalyzed = null;

      // a short-lived signed URL so the photo shows in Today's Log
      const { data: signed } = await supabase.storage
        .from('meal-photos').createSignedUrl(path, 60 * 60 * 24 * 7);

      setShowSnapResult({
        ...result,
        image_url: signed?.signedUrl || null,
        meal_type: 'Lunch',
      });
      incrementAIRequests?.();
    } catch (err) {
      // A photo whose analysis failed does not stay in the bucket.
      if (unanalyzed) void discardMealPhoto(supabase.storage, unanalyzed);
      // Every failure used to end in console.error with nothing on screen.
      setSnapError(err?.message || 'Could not analyze this photo. Please try again.');
    } finally {
      setSnapLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <>
    <div className="flex-1 overflow-y-auto px-5 pt-5 pb-4 space-y-5">

      {/* Daily Summary Ring */}
      <div className="rounded-2xl p-5" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
        <p className="font-heading font-black text-base mb-4 text-center" style={{ color: 'var(--gf-text-primary)' }}>Today</p>
        <div className="flex items-center gap-4">
          <CalorieRing consumed={totals.calories} goal={goals.calories} />
          <div className="flex-1 space-y-2">
            <div className="flex justify-between font-body text-sm">
              <span style={{ color: 'var(--gf-text-secondary)' }}>Goal</span>
              {editingGoal ? (
                <input type="number" value={goalInput} aria-label="Daily calorie goal (kcal)"
                  onChange={e => setGoalInput(e.target.value)}
                  onBlur={handleSaveGoal}
                  onKeyDown={e => e.key === 'Enter' && handleSaveGoal()}
                  autoFocus
                  className="w-20 px-2 py-0.5 rounded-lg font-body text-sm outline-none text-right"
                  aria-invalid={goalError ? true : undefined}
                  aria-describedby={goalError ? 'calorie-goal-error' : undefined}
                  style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-gold)' }} />
              ) : (
                <button type="button" onClick={startEditingGoal} className="flex items-center gap-1"
                  aria-label={`Edit calorie goal, ${goals.calories.toLocaleString()} kcal`}>
                  <span className="font-heading font-black" style={{ color: 'var(--gf-text-primary)' }}>{goals.calories.toLocaleString()}</span>
                  <Pencil size={11} strokeWidth={2.4} aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="flex justify-between font-body text-sm">
              <span style={{ color: 'var(--gf-text-secondary)' }}>Food</span>
              <span className="font-heading font-black" style={{ color: 'var(--gf-text-primary)' }}>{totals.calories.toLocaleString()}</span>
            </div>
            <div className="flex justify-between font-body text-sm">
              <span style={{ color: 'var(--gf-text-secondary)' }}>Exercise</span>
              <span className="font-heading font-black" style={{ color: 'var(--gf-gold-text)' }}>+0</span>
            </div>
          </div>
        </div>
        {goalError && (
          <p id="calorie-goal-error" role="alert" className="font-body text-sm mt-3 text-center"
            style={{ color: 'var(--gf-error)' }}>{goalError}</p>
        )}

        {isPremium ? (
          <div className="flex gap-4 mt-4 pt-4" style={{ borderTop: '1px solid var(--gf-border)' }}>
            <MacroBar label="Protein" consumed={totals.protein_g} goal={goals.protein_g} color={MACRO_COLORS.protein} />
            <MacroBar label="Carbs" consumed={totals.carbs_g} goal={goals.carbs_g} color={MACRO_COLORS.carbs} />
            <MacroBar label="Fat" consumed={totals.fat_g} goal={goals.fat_g} color={MACRO_COLORS.fat} />
          </div>
        ) : (
          <button onClick={onLimitHit}
            className="w-full mt-4 pt-4 flex items-center justify-center gap-2 font-body text-sm"
            style={{ borderTop: '1px solid var(--gf-border)', color: 'var(--gf-gold-text)' }}>
            <Crown size={14} /> <span className="font-semibold">Press to View Macros</span>
          </button>
        )}
      </div>

      {/* Add Meal Buttons */}
      <div className="space-y-3">
        {isPremium ? (
          <div>
            <input ref={fileInputRef} type="file" accept="image/*" capture="environment"
              className="hidden" onChange={handleSnapPhoto} aria-label="Meal photo" data-testid="meal-photo-input" />
            <button
              type="button"
              onClick={() => !snapLoading && fileInputRef.current?.click()}
              disabled={snapLoading}
              className="gf-cta w-full py-4 rounded-2xl font-heading font-black text-lg flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-70">
              {snapLoading ? (
                <><Loader2 size={20} className="animate-spin" /> Analyzing meal...</>
              ) : (
                <><Camera size={20} /> Snap a Photo</>
              )}
            </button>
            <p className="text-center font-body text-xs mt-1.5" style={{ color: 'var(--gf-text-secondary)' }}>
              AI estimates calories, protein, carbs & fat from your photo. You can correct the estimate before saving.
            </p>
            {snapError && (
              <p role="alert" className="text-center font-body text-sm mt-2" style={{ color: 'var(--gf-error)' }}>
                {snapError}
              </p>
            )}
          </div>
        ) : (
          <button onClick={onLimitHit}
            className="w-full py-4 rounded-2xl font-heading font-black text-lg flex items-center justify-center gap-2"
            style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px dashed var(--gf-border)', color: 'var(--gf-text-secondary)' }}>
            <Lock size={18} />
            <span>Snap a Photo</span>
            <span className="ml-1 text-xs px-2 py-0.5 rounded-full font-body font-semibold"
              style={{ backgroundColor: 'var(--gf-gold)', color: 'var(--gf-on-accent)' }}>PREMIUM</span>
          </button>
        )}

        <button onClick={() => setShowAddModal(true)}
          className="w-full py-4 rounded-2xl font-heading font-black text-lg flex items-center justify-center gap-2 transition-all active:scale-95"
          style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)', color: 'var(--gf-text-primary)' }}>
          <Plus size={20} /> Add Meal Manually
        </button>
      </div>

      {/* A one-day meal plan from the coach */}
      <NutritionPlanCard atLimit={atLimit} onLimitHit={onLimitHit} incrementAIRequests={incrementAIRequests} />

      {/* Today's Meal Log */}
      <div>
        <h2 className="font-heading font-black text-xl mb-3" style={{ color: 'var(--gf-text-primary)' }}>Today's Log</h2>
        {loadingMeals ? (
          <div className="flex justify-center py-6">
            <Loader2 size={20} className="animate-spin" style={{ color: 'var(--gf-text-secondary)' }} />
          </div>
        ) : meals.length === 0 ? (
          <div className="rounded-2xl p-6 text-center" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
            <UtensilsCrossed size={30} strokeWidth={1.8} className="mx-auto mb-2" style={{ color: 'var(--gf-text-secondary)' }} aria-hidden="true" />
            <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>No meals logged today. Add your first meal!</p>
          </div>
        ) : (
          <div className="space-y-2">
            {meals.map(meal => (
              <motion.div key={meal.id}
                className="rounded-2xl p-4 flex items-center gap-3"
                style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
                initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }}>
                {meal.image_url ? (
                  <img src={meal.image_url} alt={meal.meal_name} className="w-12 h-12 rounded-xl object-cover flex-shrink-0" />
                ) : (
                  <div className="w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0"
                    style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
                    {(() => {
                      const MealIcon = MEAL_ICONS[meal.meal_type] || UtensilsCrossed;
                      return <MealIcon size={22} strokeWidth={2}
                        style={{ color: 'var(--gf-text-secondary)' }} aria-hidden="true" />;
                    })()}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="font-body font-semibold text-sm truncate" style={{ color: 'var(--gf-text-primary)' }}>{meal.meal_name}</p>
                  <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>{meal.meal_type}</p>
                  {isPremium && (meal.protein_g > 0 || meal.carbs_g > 0 || meal.fat_g > 0) && (
                    <div className="flex gap-2 mt-0.5">
                      <span className="font-body text-[10px]" style={{ color: MACRO_COLORS.protein }}>P {meal.protein_g}g</span>
                      <span className="font-body text-[10px]" style={{ color: MACRO_COLORS.carbs }}>C {meal.carbs_g}g</span>
                      <span className="font-body text-[10px]" style={{ color: MACRO_COLORS.fat }}>F {meal.fat_g}g</span>
                    </div>
                  )}
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="font-heading font-black text-base" style={{ color: 'var(--gf-gold-text)' }}>{Number(meal.calories || 0).toLocaleString()}</p>
                  <p className="font-body text-[10px]" style={{ color: 'var(--gf-text-secondary)' }}>kcal</p>
                </div>
                <button type="button" onClick={() => handleDeleteMeal(meal.id)} className="ml-1 p-1.5 rounded-lg transition-all active:scale-90"
                  aria-label={`Delete ${meal.meal_name}`}
                  style={{ color: 'var(--gf-text-secondary)' }}>
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </motion.div>
            ))}
          </div>
        )}
      </div>
    </div>

    {/* The two sheets sit outside the spaced column above, not inside it.
        As its children, space-y-5 gave each fixed backdrop margin-top: 20px,
        so the dim started 20 px down and left an undimmed strip at the top
        of the screen (capture of d1de16b). Here their parent is Coach's
        flex column, which adds no margin. */}
    <AnimatePresence>
      {showAddModal && <AddMealModal onSave={handleSaveMeal} onClose={handleCloseAddModal} />}
    </AnimatePresence>
    <AnimatePresence>
      {showSnapResult && (
        <MealEstimateSheet
          result={showSnapResult}
          onSave={handleSaveMeal}
          onRetake={() => { setShowSnapResult(null); fileInputRef.current?.click(); }}
          onClose={() => setShowSnapResult(null)}
        />
      )}
    </AnimatePresence>
    </>
  );
}