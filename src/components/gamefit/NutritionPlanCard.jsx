import React, { useState } from 'react';
import { Loader2, Lock, Salad, Sparkles } from 'lucide-react';
import { invokeFunction } from '@/api/supabase';
import { track } from '@/lib/analytics';
import CoachMarkdown from '@/components/gamefit/CoachMarkdown';
import { COACH_NAME } from '@/lib/coach';

// A one-day meal plan from the coach (request type "nutrition").
//
// The server has always accepted this request, with its own guards: the two
// form fields go through the sanitizer into a data block, the prompt sets the
// 1,400 kcal floor and the allergy rule, the answer is screened for intake
// under the floor (and for a deficit on an under-18 or low-BMI account), and
// the server appends the disclaimer. No screen sent it until 29 November 2026,
// so personalised nutrition, which the accepted abstract promises, was not
// reachable (overall audit, B17). The limits below are the server's caps.
//
// No difficulty rating here, on purpose: a rating is stored for the
// adaptation rule, which sets the TRAINING load of later plans, and "too hard"
// on a meal plan would ease the user's workouts.
export const MEAL_PREFERENCE_MAX = 100;
export const ALLERGIES_MAX = 200;
const PREFERENCES = ['No Restrictions', 'Halal', 'Vegetarian', 'Vegan', 'Pescatarian', 'Gluten-free', 'Dairy-free', 'Low-carb'];

export default function NutritionPlanCard({ atLimit, onLimitHit, incrementAIRequests }) {
  const [preference, setPreference] = useState('No Restrictions');
  const [allergies, setAllergies] = useState('');
  const [loading, setLoading] = useState(false);
  const [plan, setPlan] = useState('');
  const [error, setError] = useState('');

  const generate = async () => {
    if (atLimit) { onLimitHit?.(); return; }
    setLoading(true);
    setError('');
    setPlan('');
    try {
      const res = await invokeFunction('coach-g', {
        type: 'nutrition',
        mealPreference: preference.slice(0, MEAL_PREFERENCE_MAX),
        allergies: allergies.trim().slice(0, ALLERGIES_MAX),
      });
      if (res?.reply) {
        setPlan(res.reply);
        track('ai_request', { type: 'nutrition' });
        // Only an answered request costs a credit; see Coach.jsx.
        incrementAIRequests?.();
      } else {
        setError('The coach did not send a plan. Please try again.');
      }
    } catch (err) {
      if (err.premium_required) onLimitHit?.();
      else setError(err.message || 'Could not create a meal plan. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const fieldStyle = { backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' };

  return (
    <section aria-labelledby="meal-plan-heading" className="rounded-2xl p-5 space-y-4"
      style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
      <div className="flex items-center gap-2">
        <Salad size={20} strokeWidth={2.2} aria-hidden="true" style={{ color: 'var(--gf-ember-text)' }} />
        {/* h2: the screen's h1 is the Coach header, and an h3 here skipped a level. */}
        <h2 id="meal-plan-heading" className="font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>
          Plan a day of meals
        </h2>
      </div>
      <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
        {COACH_NAME} plans one day of meals for your goal, never under 1,400 kcal, and leaves out what you list below.
      </p>

      <div className="space-y-1.5">
        <label htmlFor="meal-plan-preference" className="font-body text-sm font-semibold block" style={{ color: 'var(--gf-text-primary)' }}>
          Dietary preference
        </label>
        <select id="meal-plan-preference" value={preference} onChange={(e) => setPreference(e.target.value)}
          className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none" style={fieldStyle}>
          {PREFERENCES.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="meal-plan-allergies" className="font-body text-sm font-semibold block" style={{ color: 'var(--gf-text-primary)' }}>
          Allergies or foods to avoid <span className="font-normal" style={{ color: 'var(--gf-text-secondary)' }}>(optional)</span>
        </label>
        <input id="meal-plan-allergies" type="text" value={allergies} maxLength={ALLERGIES_MAX}
          onChange={(e) => setAllergies(e.target.value)} placeholder="e.g. peanuts, shellfish"
          aria-describedby="meal-plan-allergies-hint"
          className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none" style={fieldStyle} />
        <p id="meal-plan-allergies-hint" className="font-body text-[11px]" style={{ color: 'var(--gf-text-secondary)' }}>
          Any language is fine. Always check labels yourself: the plan is general guidance.
        </p>
      </div>

      <button type="button" onClick={generate} disabled={loading}
        className={`w-full py-3.5 rounded-2xl font-heading font-black text-base flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-70 ${atLimit ? '' : 'gf-cta'}`}
        style={atLimit ? { backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' } : undefined}>
        {loading ? (
          <><Loader2 size={18} className="animate-spin" aria-hidden="true" /> Planning your day...</>
        ) : atLimit ? (
          <><Lock size={18} aria-hidden="true" /> Limit reached</>
        ) : (
          <><Sparkles size={18} aria-hidden="true" /> Create meal plan</>
        )}
      </button>

      {error && (
        <p role="alert" className="font-body text-sm" style={{ color: 'var(--gf-error)' }}>{error}</p>
      )}

      {plan && (
        <div data-testid="meal-plan" className="rounded-2xl p-4" style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)' }}>
          <CoachMarkdown text={plan} />
        </div>
      )}
    </section>
  );
}
