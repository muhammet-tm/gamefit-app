import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Lock, Copy, Check, VenetianMask, Tag, Coins, Construction, Gift, PartyPopper,
} from 'lucide-react';
import ScreenHeader from '@/components/gamefit/ScreenHeader';
import ScreenTransition from '@/components/gamefit/ScreenTransition';
import { useGameFit } from '@/lib/GameFitContext';
import { MOCK_REWARDS } from '@/lib/mockData';
import BottomNav from '@/components/gamefit/BottomNav';
import { usePremium } from '@/hooks/usePremium';

const CATEGORIES = ['All', 'Avatar Items', 'Discount Codes'];
const REWARD_ICONS = { AvatarItem: VenetianMask, DiscountCode: Tag };

export default function Marketplace() {
  const { user } = useGameFit();
  const [filter, setFilter] = useState('All');
  const [confirmReward, setConfirmReward] = useState(null);
  const [successCode, setSuccessCode] = useState(null);
  const [copied, setCopied] = useState(false);
  // The server's live answer, not account_type alone (src/lib/premiumStatus.js).
  const { isPremium } = usePremium();

  const filteredRewards = MOCK_REWARDS.filter(r => {
    if (filter === 'Avatar Items') return r.reward_type === 'AvatarItem';
    if (filter === 'Discount Codes') return r.reward_type === 'DiscountCode';
    return true;
  });

  // Partner rewards aren't live yet — the old build "redeemed" them with a
  // randomly generated fake discount code and coins that came back on
  // refresh. Until real partner deals exist, the honest state is a preview.
  const handleRedeem = () => {};

  const confirmRedeem = () => {};

  const copyCode = async () => {
    if (successCode?.code) {
      await navigator.clipboard.writeText(successCode.code).catch(() => {});
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <>
    <main className="min-h-screen pb-20" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <ScreenTransition direction="forward">
      <ScreenHeader
        title="Marketplace"
        subtitle="Spend your coins wisely"
        showBackButton={false}
        rightAction={<div className="flex items-center gap-2 px-3 py-1.5 rounded-xl"
          style={{ backgroundColor: 'rgba(255, 107, 0, 0.1)', border: '1px solid rgba(255, 107, 0, 0.3)' }}>
          <Coins size={16} strokeWidth={2.3} style={{ color: 'var(--gf-ember-text)' }} aria-hidden="true" />
          {/* The coin icon is hidden from screen readers, so the unit is
              spoken from sr-only text, as on the Kit Bag balance. */}
          <span className="font-heading font-black text-lg" style={{ color: 'var(--gf-ember-text)' }}>
            {Number(user.coins || 0).toLocaleString()}<span className="sr-only"> coins</span>
          </span>
        </div>}
      />
        {/* Filter tabs */}
        <div className="flex gap-2">
          {CATEGORIES.map(c => (
            <button key={c} type="button" onClick={() => setFilter(c)} aria-pressed={filter === c}
              className="px-3 py-1.5 rounded-xl font-body text-sm font-medium transition-all"
              style={{
                backgroundColor: filter === c ? 'var(--gf-ember)' : 'var(--gf-bg-elevated)',
                color: filter === c ? 'var(--gf-on-accent)' : 'var(--gf-text-secondary)',
              }}>
              {c}
            </button>
          ))}
        </div>
      </ScreenTransition>

      <div className="px-5 pt-5">
        {/* Honest state: partner rewards are previews until real deals exist */}
        <div className="mb-4 px-4 py-3 rounded-xl flex items-center gap-3"
          style={{ backgroundColor: 'rgba(255, 107, 0, 0.08)', border: '1px solid rgba(255, 107, 0, 0.3)' }}>
          <Construction size={20} strokeWidth={2.1} className="flex-shrink-0"
            style={{ color: 'var(--gf-ember-text)' }} aria-hidden="true" />
          <p className="font-body text-xs leading-relaxed" style={{ color: 'var(--gf-text-secondary)' }}>
            <strong style={{ color: 'var(--gf-ember-text)' }}>Partner rewards are coming soon.</strong>{' '}
            Preview what you'll be able to redeem — your coins are safe in the meantime.
            Spend them on avatar gear in the Shop!
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {filteredRewards.map((reward, i) => {
            const canAfford = user.coins >= reward.cost_coins;
            const isPremiumLocked = reward.is_premium_only && !isPremium;
            const coinsNeeded = reward.cost_coins - user.coins;

            return (
              <motion.div key={reward.id}
                className="rounded-2xl overflow-hidden flex flex-col"
                style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
                initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: 0.05 * i }}>

                {/* Image/icon area */}
                <div className="h-28 flex items-center justify-center relative"
                  style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
                  {(() => {
                    const RewardIcon = REWARD_ICONS[reward.reward_type] || Gift;
                    return <RewardIcon size={44} strokeWidth={1.5}
                      style={{ color: 'var(--gf-gold-text)' }} aria-hidden="true" />;
                  })()}
                  {isPremiumLocked && (
                    // A gold fill with ink: white on the old pale blue was 2.0 to 2.5:1.
                    <div className="absolute top-2 right-2 flex items-center gap-1 px-2 py-1 rounded-lg"
                      style={{ backgroundColor: 'var(--gf-gold)', color: 'var(--gf-on-accent)' }}>
                      <Lock size={10} aria-hidden="true" />
                      <span className="text-[10px] font-bold">Premium</span>
                    </div>
                  )}
                </div>

                <div className="p-3 flex flex-col gap-2 flex-1">
                  <p className="font-heading font-black text-sm leading-tight" style={{ color: 'var(--gf-text-primary)' }}>{reward.reward_name}</p>
                  <p className="font-body text-xs leading-relaxed flex-1" style={{ color: 'var(--gf-text-secondary)' }}>{reward.description}</p>

                  <div className="flex items-center justify-between">
                    <span className="font-heading font-black text-sm flex items-center gap-1" style={{ color: 'var(--gf-ember-text)' }}>
                      <Coins size={13} strokeWidth={2.4} aria-hidden="true" />{Number(reward.cost_coins || 0).toLocaleString()}<span className="sr-only"> coins</span>
                    </span>
                  </div>

                  <button
                    disabled
                    className="w-full py-2 rounded-xl font-heading font-black text-sm"
                    style={{
                      backgroundColor: 'var(--gf-bg-elevated)',
                      color: 'var(--gf-text-secondary)',
                      border: '1px solid var(--gf-border)',
                    }}>
                    {isPremiumLocked ? (
                      <span className="flex items-center justify-center gap-1">
                        <Lock size={12} strokeWidth={2.6} aria-hidden="true" /> Premium Only
                      </span>
                    ) : 'SOON'}
                  </button>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Confirm bottom sheet */}
      <AnimatePresence>
        {confirmReward && (
          <motion.div className="fixed inset-0 z-50 flex items-end"
            style={{ backgroundColor: 'rgba(0,0,0,0.6)' }}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={() => setConfirmReward(null)}>
            <motion.div className="w-full rounded-t-3xl p-6" onClick={e => e.stopPropagation()}
              style={{
                backgroundColor: 'var(--gf-bg-surface)',
                paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom))'
              }}
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ type: 'spring', damping: 20 }}>
              <div className="text-center mb-5">
                <span className="text-5xl">{REWARD_ICONS[confirmReward.reward_type]}</span>
                <h2 className="font-heading font-black text-xl mt-3" style={{ color: 'var(--gf-text-primary)' }}>
                  Spend {confirmReward.cost_coins} coins on
                </h2>
                <p className="font-heading font-black text-2xl mt-1" style={{ color: 'var(--gf-ember-text)' }}>
                  {confirmReward.reward_name}?
                </p>
                <p className="font-body text-sm mt-2" style={{ color: 'var(--gf-text-secondary)' }}>
                  You have {user.coins} coins · {user.coins - confirmReward.cost_coins} remaining after
                </p>
              </div>
              <div className="flex gap-3">
                <button onClick={() => setConfirmReward(null)}
                  className="flex-1 py-3.5 rounded-xl font-heading font-black text-base"
                  style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-secondary)' }}>
                  Cancel
                </button>
                <button onClick={confirmRedeem}
                  className="flex-1 py-3.5 rounded-xl font-heading font-black text-base"
                  style={{ backgroundColor: 'var(--gf-ember)', color: 'var(--gf-on-accent)' }}>
                  Confirm
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Success screen */}
      <AnimatePresence>
        {successCode && (
          <motion.div className="fixed inset-0 z-50 flex items-center justify-center px-6"
            style={{ backgroundColor: 'rgba(0,0,0,0.85)' }}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.div className="w-full max-w-sm rounded-3xl p-6 text-center"
              style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}
              initial={{ scale: 0.8 }} animate={{ scale: 1 }} transition={{ type: 'spring' }}>
              <PartyPopper size={44} strokeWidth={1.7} style={{ color: 'var(--gf-gold-text)' }} aria-hidden="true" />
              <h2 className="font-heading font-black text-2xl mt-3 mb-1" style={{ color: 'var(--gf-text-primary)' }}>Redeemed!</h2>
              <p className="font-heading font-black text-base mb-4" style={{ color: 'var(--gf-ember-text)' }}>{successCode.reward.reward_name}</p>

              {successCode.code && (
                <div>
                  <p className="font-body text-sm mb-3" style={{ color: 'var(--gf-text-secondary)' }}>Your discount code:</p>
                  <div className="flex items-center gap-2 px-4 py-3 rounded-2xl mb-5"
                    style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)' }}>
                    <code className="flex-1 font-mono font-bold text-base tracking-widest" style={{ color: 'var(--gf-gold-text)' }}>
                      {successCode.code}
                    </code>
                    <button type="button" onClick={copyCode} aria-label={copied ? 'Code copied' : 'Copy code'}
                      className="w-8 h-8 rounded-lg flex items-center justify-center transition-all"
                      style={{ backgroundColor: copied ? 'var(--gf-success)' : 'var(--gf-bg-primary)' }}>
                      {copied
                        ? <Check size={16} aria-hidden="true" style={{ color: 'var(--gf-bg-surface)' }} />
                        : <Copy size={16} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} />}
                    </button>
                  </div>
                </div>
              )}

              <button onClick={() => setSuccessCode(null)}
                className="gf-cta w-full py-3.5 rounded-xl font-heading font-black text-base">
                Done
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
    <BottomNav />
    </>
  );
}