import React from 'react';
import { motion } from 'framer-motion';
// Relative, not '@/': the Node unit tests render this file without Vite's aliases.
import { BADGES } from '../../lib/badges.js';

// A badge is earned when the server holds it: user.badges is profiles.badges,
// written by log_workout (compute_badges) and log_pr, and no badge is ever
// taken back. The grid used to work badges out from the workouts in memory,
// which are only the newest 20, so Half Century and Century Club could never
// light up and All-Rounder and Beast Mode counted only recent sessions. The
// server's ids are the grid's ids.
export default function BadgeGrid({ user }) {
  const held = new Set(user?.badges || []);
  const earnedIds = new Set(BADGES.filter(b => held.has(b.id)).map(b => b.id));

  return (
    <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid var(--gf-border)', backgroundColor: 'var(--gf-bg-surface)' }}>
      <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: '1px solid var(--gf-border)' }}>
        <h2 className="font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>Badges</h2>
        <span className="font-body text-xs px-2 py-1 rounded-full" style={{ backgroundColor: 'rgba(244, 176, 68,0.15)', color: 'var(--gf-gold-text)' }}>
          {earnedIds.size}/{BADGES.length} earned
        </span>
      </div>
      <div className="p-4 grid grid-cols-3 gap-3">
        {BADGES.map((badge, i) => {
          const earned = earnedIds.has(badge.id);
          return (
            <motion.div
              key={badge.id}
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: i * 0.03 }}
              className="flex flex-col items-center gap-1.5 p-3 rounded-2xl text-center"
              style={{
                backgroundColor: earned ? 'rgba(244, 176, 68,0.08)' : 'var(--gf-bg-elevated)',
                border: `1.5px solid ${earned ? 'rgba(244, 176, 68,0.35)' : 'var(--gf-border)'}`,
                opacity: earned ? 1 : 0.45,
              }}
            >
              <badge.Icon
                size={24}
                strokeWidth={1.8}
                aria-hidden="true"
                style={{ color: earned ? 'var(--gf-gold-text)' : 'var(--gf-text-secondary)' }}
              />
              <p className="font-heading font-black text-[11px] leading-tight" style={{ color: earned ? 'var(--gf-text-primary)' : 'var(--gf-text-secondary)' }}>
                {badge.label}
              </p>
              <p className="font-body text-[10px] leading-tight" style={{ color: 'var(--gf-text-secondary)' }}>
                {badge.desc}
              </p>
              {earned && (
                <span className="text-[9px] font-body font-semibold px-1.5 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--gf-green)', color: '#141416' }}>
                  Earned
                </span>
              )}
            </motion.div>
          );
        })}
      </div>
    </div>
  );
}