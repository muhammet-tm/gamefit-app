import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { X, Check, X as XIcon } from 'lucide-react';
import { hidePurchases } from '@/lib/platform';
import { FREE_MONTHLY_LIMIT, PREMIUM_DAILY_PHOTO_LIMIT, PREMIUM_DAILY_TEXT_LIMIT } from '@/lib/premiumLimits';

// The limits are the server's (src/lib/premiumLimits.js). Until 30 November
// 2026 the Premium column claimed no cap, against a real one of 100 a day, and
// marked plans, nutrition guidance and avatar customization as Premium-only,
// which the app does not restrict.
const FEATURES = [
  { label: 'Workout logging & XP', free: true, premium: true },
  { label: 'Global leaderboard', free: true, premium: true },
  { label: 'AI coaching requests', free: `${FREE_MONTHLY_LIMIT}/month`, premium: `${PREMIUM_DAILY_TEXT_LIMIT}/day` },
  { label: 'Meal photo analysis', free: false, premium: `${PREMIUM_DAILY_PHOTO_LIMIT}/day` },
  { label: 'Friends leaderboard', free: true, premium: true },
  { label: 'Workout and meal plans from the coach', free: true, premium: true },
  { label: 'Macronutrients in the meal log', free: false, premium: true },
  // Not built yet: the Marketplace shows example rewards (final audit, n15).
  { label: 'Premium marketplace rewards (coming soon)', free: false, premium: true },
];

/** One cell of the comparison: a mark with words for a screen reader, or the figure itself. */
function Cell({ value, premium }) {
  if (value === true) {
    return (
      <>
        <Check size={16} aria-hidden="true" style={{ color: premium ? 'var(--gf-gold-text)' : 'var(--gf-success)' }} />
        <span className="sr-only">Included</span>
      </>
    );
  }
  if (value === false) {
    return (
      <>
        <XIcon size={16} aria-hidden="true" style={{ color: 'var(--gf-error)' }} />
        <span className="sr-only">Not included</span>
      </>
    );
  }
  return (
    <span className={`font-body text-xs ${premium ? 'font-semibold' : ''}`}
      style={{ color: premium ? 'var(--gf-gold-text)' : 'var(--gf-text-secondary)' }}>
      {value}
    </span>
  );
}

export default function PremiumModal({ onClose }) {
  const navigate = useNavigate();
  const [billing, setBilling] = useState('annual');

  // The upsell sheet only sells — real payment happens on /premium via
  // Stripe Checkout (the old version faked an upgrade client-side).
  const handleUpgrade = () => {
    onClose?.();
    navigate('/premium');
  };

  return (
    <motion.div className="fixed inset-0 z-50 flex items-end"
      style={{ backgroundColor: 'rgba(0,0,0,0.7)' }}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
      <motion.div role="dialog" aria-modal="true" aria-labelledby="premium-modal-heading"
        className="w-full rounded-t-3xl overflow-hidden max-h-[90vh] overflow-y-auto"
        style={{ backgroundColor: 'var(--gf-bg-surface)' }}
        initial={{ y: '100%' }} animate={{ y: 0 }} transition={{ type: 'spring', damping: 20 }}>

        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-6 pb-4">
          <h2 id="premium-modal-heading" className="font-heading font-black text-2xl" style={{ color: 'var(--gf-text-primary)' }}>
            Unlock your full potential
          </h2>
          <button type="button" onClick={onClose} aria-label="Close"
            className="w-10 h-10 rounded-xl flex items-center justify-center"
            style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
            <X size={18} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} />
          </button>
        </div>

        <div className="px-5 pb-8">
          {/* Billing toggle. The selected option is a gold fill, so its label
              is ink (--gf-on-accent): white on gold was 1.9:1. */}
          <div className="flex rounded-xl p-1 mb-5" style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
            {['monthly', 'annual'].map(b => (
              <button key={b} type="button" onClick={() => setBilling(b)} aria-pressed={billing === b}
                className="flex-1 py-2.5 rounded-lg font-body font-medium text-sm transition-all relative"
                style={{ backgroundColor: billing === b ? 'var(--gf-gold)' : 'transparent', color: billing === b ? 'var(--gf-on-accent)' : 'var(--gf-text-secondary)' }}>
                {b === 'annual' ? 'Annual' : 'Monthly'}
                {b === 'annual' && (
                  <span className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold"
                    style={{ backgroundColor: 'var(--gf-gold)', color: 'var(--gf-on-accent)' }}>-40%</span>
                )}
              </button>
            ))}
          </div>

          {/* Price */}
          <div className="text-center mb-5 py-4 rounded-2xl"
            style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)' }}>
            <p className="font-heading font-black text-4xl" style={{ color: 'var(--gf-gold-text)' }}>
              {billing === 'monthly' ? 'AED 29.99' : 'AED 214.99'}
            </p>
            <p className="font-body text-sm mt-1" style={{ color: 'var(--gf-text-secondary)' }}>
              {billing === 'monthly' ? 'per month' : 'per year (AED 17.92/month)'}
            </p>
          </div>

          {/* Feature table */}
          <div className="rounded-2xl overflow-hidden mb-5" style={{ border: '1px solid var(--gf-border)' }}>
            <div className="grid grid-cols-3 px-4 py-2" style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
              <p className="font-body text-xs font-semibold" style={{ color: 'var(--gf-text-secondary)' }}>Feature</p>
              <p className="font-body text-xs font-semibold text-center" style={{ color: 'var(--gf-text-secondary)' }}>Free</p>
              <p className="font-body text-xs font-semibold text-center" style={{ color: 'var(--gf-gold-text)' }}>Premium</p>
            </div>
            {FEATURES.map((f, i) => (
              <div key={i} className="grid grid-cols-3 px-4 py-3 items-center"
                style={{ borderTop: '1px solid var(--gf-border)' }}>
                <p className="font-body text-xs" style={{ color: 'var(--gf-text-primary)' }}>{f.label}</p>
                <div className="flex justify-center"><Cell value={f.free} /></div>
                <div className="flex justify-center"><Cell value={f.premium} premium /></div>
              </div>
            ))}
          </div>

          {/* CTA — hidden in the store apps (billing policy); web goes to Stripe */}
          {hidePurchases ? (
            <p className="w-full py-4 rounded-2xl font-body text-sm text-center"
              style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-secondary)' }}>
              GameFit Premium is not available for purchase in this app.
            </p>
          ) : (
            <button type="button" onClick={handleUpgrade}
              className="gf-cta w-full py-4 rounded-2xl font-heading font-black text-xl transition-all active:scale-95">
              Start Premium
            </button>
          )}

          <button type="button" onClick={onClose} className="w-full py-3 mt-3 font-body text-sm"
            style={{ color: 'var(--gf-text-secondary)' }}>
            Maybe later
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
