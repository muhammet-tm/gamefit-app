import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, BarChart2, Brain, Check, Crown, Trophy, Zap } from 'lucide-react';
import { useGameFit } from '@/lib/GameFitContext';
import { COACH_NAME } from '@/lib/coach';
import { invokeFunction } from '@/api/supabase';
import { track } from '@/lib/analytics';
import { hidePurchases } from '@/lib/platform';
import { FREE_MONTHLY_LIMIT, PREMIUM_DAILY_PHOTO_LIMIT, PREMIUM_DAILY_TEXT_LIMIT } from '@/lib/premiumLimits';

const PLANS = [
  { id: 'monthly', label: 'Monthly', price: 'AED 29.99', period: '/month', priceId: null, badge: null },
  { id: 'yearly',  label: 'Yearly',  price: 'AED 214.99', period: '/year', priceId: null, badge: 'BEST VALUE — Save 40%' },
];

// Icon colours are the chart series tokens, set per theme (the dark theme's
// literals were 1.8 to 3.4:1 on the light theme). Every entry is something the
// code actually reserves for Premium; the limits come from src/lib/premiumLimits.js.
// Until 30 November 2026 this list also claimed coaching with no cap, a
// Premium-only global leaderboard, "advanced analytics", and exclusive avatar items, none of
// which the app restricts to Premium.
const FEATURES = [
  { icon: Zap,      color: 'var(--gf-gold-text)', title: `${PREMIUM_DAILY_TEXT_LIMIT} AI Coaching Requests a Day`,
    desc: `Workout plans, one-day meal plans and chat with ${COACH_NAME}, instead of ${FREE_MONTHLY_LIMIT} requests a month on the free plan` },
  { icon: Brain,    color: 'var(--chart-2)', title: 'Meal-Photo Analysis',
    desc: `Up to ${PREMIUM_DAILY_PHOTO_LIMIT} photo analyses a day, with calories and macronutrients you can correct before saving` },
  { icon: BarChart2,color: 'var(--chart-2)', title: 'Macronutrients in Your Meal Log', desc: 'Protein, carbohydrate and fat shown for each logged meal' },
  // The Marketplace shows example rewards and says partner rewards are coming
  // soon, so this line says so too (final audit of 1 December 2026, n15).
  { icon: Trophy,   color: 'var(--gf-ember-text)', title: 'Premium Marketplace Rewards (coming soon)',
    desc: 'Partner rewards reserved for Premium members, once the Marketplace opens. The rewards it shows today are examples.' },
  { icon: Crown,    color: 'var(--gf-ember-text)', title: 'PRO Badge',                  desc: 'Shown on your profile' },
];

export default function Premium() {
   const navigate = useNavigate();
   const { user } = useGameFit();
   const [selectedPlan, setSelectedPlan] = useState('yearly');
   const [loading, setLoading] = useState(false);

   const isPremium = user.account_type === 'premium';

   useEffect(() => {
     window.scrollTo(0, 0);
   }, []);

  const [checkoutError, setCheckoutError] = useState('');

  const handleSubscribe = async () => {
    setLoading(true);
    setCheckoutError('');
    track('upgrade_started', { plan: selectedPlan });
    try {
      const res = await invokeFunction('create-checkout', { plan: selectedPlan });
      if (res?.url) {
        window.location.href = res.url;
      } else {
        setCheckoutError('Could not start checkout. Please try again.');
      }
    } catch (err) {
      console.error('Checkout error:', err);
      setCheckoutError(err.message || 'Could not start checkout. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  if (isPremium) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center px-6 text-center"
        style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
        <Zap size={54} strokeWidth={1.8} aria-hidden="true" className="mx-auto mb-4" style={{ color: 'var(--gf-gold-text)' }} />
        <h1 className="font-heading font-black text-3xl mb-2" style={{ color: 'var(--gf-text-primary)' }}>You're Premium!</h1>
        <p className="font-body text-sm mb-6" style={{ color: 'var(--gf-text-secondary)' }}>All premium features are unlocked for you.</p>
        <button onClick={() => navigate(-1)}
          className="gf-cta px-8 py-3.5 rounded-2xl font-heading font-black text-lg">
          Back
        </button>
      </main>
    );
  }

  return (
    <main className="min-h-screen pb-10" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      {/* Header */}
      <div className="flex items-center gap-3 px-5 pt-12 pb-4"
        style={{ backgroundColor: 'var(--gf-bg-surface)', borderBottom: '1px solid var(--gf-border)' }}>
        <button onClick={() => navigate(-1)} type="button" aria-label="Go back"
          className="w-10 h-10 rounded-xl flex items-center justify-center"
          style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
          <ArrowLeft size={18} color="var(--gf-text-secondary)" aria-hidden="true" />
        </button>
        <h1 className="font-heading font-black text-2xl" style={{ color: 'var(--gf-text-primary)' }}>Go Premium</h1>
      </div>

      {/* Hero. It paints the Ignition charcoal in both themes (like the
          workout-complete screen), so the crown takes the gold FILL, which
          is the same value in both themes: #F4B044 is 5.06:1 at worst on
          this ground (its lightest stop under the full glow), against 3:1
          for a graphic. It used --gf-gold-text, the light theme's dark gold
          for text on white, on a violet gradient left over from before
          Ignition (violet is otherwise gone): 2.4 to 3.0:1 in the light
          theme. The sentence names only what the list below names; it used
          to offer leaderboards, which are free. */}
      <motion.div className="mx-5 mt-5 rounded-3xl p-6 text-center relative overflow-hidden"
        style={{ background: 'linear-gradient(135deg, #28282C 0%, #1E1E21 55%, #141416 100%)', border: '1px solid rgba(244, 176, 68, 0.35)' }}
        initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <div className="absolute inset-0 opacity-20" style={{ background: 'radial-gradient(circle at 50% 30%, #F4B044, transparent 70%)' }} />
        <div className="relative z-10">
          <Crown size={46} strokeWidth={1.7} aria-hidden="true" className="mx-auto mb-3" style={{ color: 'var(--gf-gold)' }} />
          <h2 className="font-heading font-black text-3xl text-white mb-2">Unlock Your Full Potential</h2>
          <p className="font-body text-sm" style={{ color: 'rgba(255,255,255,0.75)' }}>
            Premium adds more coaching requests with {COACH_NAME}, meal-photo analysis, macronutrients in
            your meal log, Premium Marketplace rewards, and a PRO badge.
          </p>
        </div>
      </motion.div>

      {/* Features */}
      <div className="px-5 mt-6 space-y-3">
        <h2 className="font-heading font-black text-xl mb-4" style={{ color: 'var(--gf-text-primary)' }}>What You Get</h2>
        {FEATURES.map((f, i) => {
          const Icon = f.icon;
          return (
            <motion.div key={i}
              initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }}
              transition={{ delay: i * 0.07 }}
              className="flex items-center gap-4 p-4 rounded-2xl"
              style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
              <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0"
                style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
                <Icon size={20} aria-hidden="true" style={{ color: f.color }} />
              </div>
              <div className="flex-1">
                <p className="font-body font-semibold text-sm" style={{ color: 'var(--gf-text-primary)' }}>{f.title}</p>
                <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>{f.desc}</p>
              </div>
              <Check size={16} aria-hidden="true" style={{ color: 'var(--gf-success)' }} />
            </motion.div>
          );
        })}
      </div>

      {/* Plan selector */}
      <div className="px-5 mt-7">
        <h2 className="font-heading font-black text-xl mb-4" style={{ color: 'var(--gf-text-primary)' }}>Choose Your Plan</h2>
        <div className="grid grid-cols-2 gap-3 mb-5">
          {/* The chosen plan shows by its gold edge and gold price, and says
              so to a screen reader (aria-pressed). Both used the dark
              theme's #7FBBD4, which as text was 1.8:1 on the light theme;
              the badge's white on it was 2.1:1. */}
          {PLANS.map(plan => (
            <button key={plan.id} type="button" onClick={() => setSelectedPlan(plan.id)} aria-pressed={selectedPlan === plan.id}
              className="p-4 rounded-2xl text-left transition-all relative overflow-hidden"
              style={{
                backgroundColor: 'var(--gf-bg-surface)',
                border: `2px solid ${selectedPlan === plan.id ? 'var(--gf-gold)' : 'var(--gf-border)'}`,
              }}>
              {plan.badge && (
                <div className="absolute -top-0.5 -right-0.5 px-2 py-0.5 rounded-bl-xl rounded-tr-xl font-body text-[9px] font-black"
                  style={{ backgroundColor: 'var(--gf-gold)', color: 'var(--gf-on-accent)' }}>
                  {plan.badge}
                </div>
              )}
              <p className="font-heading font-black text-base mb-0.5" style={{ color: 'var(--gf-text-primary)' }}>{plan.label}</p>
              <p className="font-heading font-black text-2xl" style={{ color: selectedPlan === plan.id ? 'var(--gf-gold-text)' : 'var(--gf-text-primary)' }}>
                {plan.price}
              </p>
              <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>{plan.period}</p>
            </button>
          ))}
        </div>

        {/* CTA */}
        {checkoutError && (
          <div className="mb-3 px-4 py-3 rounded-xl text-sm font-body"
            style={{ backgroundColor: 'rgba(239,68,68,0.1)', color: 'var(--gf-error)', border: '1px solid rgba(239,68,68,0.3)' }}>
            {checkoutError}
          </div>
        )}
        {hidePurchases ? (
          /* Store apps hide purchasing entirely (Apple 3.1.1 / Play billing policy) */
          <p className="w-full py-4 rounded-2xl font-body text-sm text-center"
            style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-secondary)' }}>
            GameFit Premium is not available for purchase in this app.
          </p>
        ) : (
          <>
            <motion.button
              onClick={handleSubscribe}
              disabled={loading}
              whileTap={{ scale: 0.97 }}
              className={`w-full py-4 rounded-2xl font-heading font-black text-xl flex items-center justify-center gap-2 transition-all ${loading ? '' : 'gf-cta'}`}
              style={loading ? { backgroundColor: 'var(--gf-border)', color: 'var(--gf-text-primary)' } : undefined}>
              {loading ? (
                <span className="font-body">Processing...</span>
              ) : (
                <><Crown size={22} /> Start Premium — {PLANS.find(p => p.id === selectedPlan)?.price}</>
              )}
            </motion.button>

            <p className="text-center font-body text-xs mt-3" style={{ color: 'var(--gf-text-secondary)' }}>
              Cancel anytime. No hidden fees.
            </p>
          </>
        )}
      </div>
    </main>
  );
}