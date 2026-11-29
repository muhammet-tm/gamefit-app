import React, { useState } from 'react';
import {
  Smartphone, Footprints, Heart, Zap, Watch, VenetianMask, ShoppingBag,
  Link2, BarChart3, Lock,
} from 'lucide-react';
import { invokeFunction } from '@/api/supabase';
import BodyAnalysis from '@/components/gamefit/BodyAnalysis';
import { motion } from 'framer-motion';
import { Check } from 'lucide-react';
import { useGameFit } from '@/lib/GameFitContext';
import { getNextLevelXP, getCurrentLevelXP, getAvatarTier } from '@/lib/mockData';
import AthleteAvatar from '@/components/avatar/AthleteAvatar';
import {
  ATHLETES, athleteForConfig, configForAthlete, disciplineOf,
} from '@/components/avatar/athletes';
import { TIER_CONFIG, AVATAR_TIER_LEVELS } from '@/components/avatar/tiers';
import { normalizeAvatarConfig } from '@/components/avatar/migrate';
import RankEmblem from '@/components/gamefit/RankEmblem';
import { getRank } from '@/lib/ranks';
import BottomNav from '@/components/gamefit/BottomNav';
import KitBagShop from '@/components/gamefit/KitBagShop';

const TABS = ['avatar', 'shop', 'connect'];

// Brand colours stay as literal hex: they are third-party marks, not our
// palette, and Strava orange is Strava orange in either theme.
const HEALTH_APPS = [
  { id: 'strava',       name: 'Strava',        Icon: Footprints, color: '#FC4C02', desc: 'Sync runs, rides & activities', comingSoon: true,  realOAuth: true },
  { id: 'apple_health', name: 'Apple Health',  Icon: Heart,      color: '#FF2D55', desc: 'Steps, heart rate & workouts', comingSoon: true },
  { id: 'whoop',        name: 'WHOOP',         Icon: Zap,        color: '#CDF000', desc: 'Recovery & strain data', comingSoon: true },
  { id: 'garmin',       name: 'Garmin',        Icon: Watch,      color: '#007CC3', desc: 'GPS & performance tracking', comingSoon: true },
];


export default function AvatarScreen() {
  const { user, workouts, updateUser, kitBag } = useGameFit();
  const [activeTab, setActiveTab] = useState('avatar');
  const [connectedApps, setConnectedApps] = useState(() => user.connected_apps || []);
  const [connectingApp, setConnectingApp] = useState(null);

  const handleConnect = async (app) => {
    // Disconnect is checked BEFORE the comingSoon gate, and the order matters.
    // Strava's OAuth shipped, so some accounts already hold a live token on our
    // side. Putting Strava back behind "Soon" must not strand that token with no
    // way to revoke it — the Connect tab is the only revoke path in the app.
    // So: starting a new connection is gated, ending an existing one never is.
    if (connectedApps.includes(app.id)) {
      // Handle disconnect — the server forgets the Strava tokens
      const updated = connectedApps.filter(a => a !== app.id);
      setConnectedApps(updated);
      if (app.id === 'strava') {
        invokeFunction('strava-auth', { action: 'disconnect' }).catch(() => {});
      }
      updateUser({ connected_apps: updated }).catch(() => {});
      return;
    }

    if (app.comingSoon) return;

    // Real Strava OAuth. Unreachable while Strava is flagged comingSoon; kept
    // intact so re-enabling it is a one-word change to HEALTH_APPS above.
    if (app.realOAuth && app.id === 'strava') {
      setConnectingApp(app.id);
      try {
        const res = await invokeFunction('strava-auth', { action: 'authorize' });
        if (res?.url) {
          // Remember the CSRF state so the callback can verify this browser
          // started the flow before it exchanges the returned code.
          if (res.state) sessionStorage.setItem('strava_oauth_state', res.state);
          window.location.href = res.url;
        }
      } catch (err) {
        console.error('Strava auth error:', err);
        setConnectingApp(null);
      }
      return;
    }
  };
  const avatarCfg = normalizeAvatarConfig(user.avatar_config, { gender: user.gender });
  const athlete = athleteForConfig(avatarCfg);

  const kit = user.equipped_kit || {};

  const level = user.current_level;
  const currentLevelXP = getCurrentLevelXP(level);
  const nextLevelXP = getNextLevelXP(level);
  const xpToNext = nextLevelXP - user.total_xp;
  const xpProgress = nextLevelXP > currentLevelXP
    ? ((user.total_xp - currentLevelXP) / (nextLevelXP - currentLevelXP)) * 100
    : 100;

  const currentTier = getAvatarTier(level);
  // The rank as src/lib/ranks.js defines it ("Beginner I"), the same string
  // Home shows. The tier name alone ("Beginner") stays on the tier chip and
  // the rank path, which are about tiers.
  const rank = getRank(level);

  // Picking an athlete rewrites the whole config from the athlete, so the
  // stored class always matches the discipline people see.
  const pickAthlete = (id) => {
    if (id === athlete.id) return;
    updateUser({ avatar_config: configForAthlete(id) }).catch(() => {});
  };

  return (
    <>
    <main className="min-h-screen pb-20" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      {/* Header */}
      <div className="px-5 pt-12 pb-4"
        style={{ backgroundColor: 'var(--gf-bg-surface)', borderBottom: '1px solid var(--gf-border)' }}>
        <div className="flex items-center mb-3">
          <h1 className="font-heading font-black text-2xl" style={{ color: 'var(--gf-text-primary)' }}>My Avatar</h1>
        </div>
        {/* Tabs. Toggle buttons with a pressed state, so the selected one is
            announced and not only shown in colour. */}
        <div className="flex rounded-xl p-1" style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
          {[['avatar', 'Avatar', VenetianMask], ['shop', 'Shop', ShoppingBag], ['connect', 'Connect', Link2]].map(([t, label, TabIcon]) => (
            <button key={t} type="button" onClick={() => setActiveTab(t)} aria-pressed={activeTab === t}
              className="flex-1 py-2.5 rounded-lg font-body font-medium text-sm transition-all flex items-center justify-center gap-1.5"
              style={{ backgroundColor: activeTab === t ? 'var(--gf-green)' : 'transparent', color: activeTab === t ? '#141416' : 'var(--gf-text-secondary)' }}>
              <TabIcon size={15} strokeWidth={2.2} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'connect' && (
        <div className="px-5 pt-5 pb-6 space-y-4">
          {/* Header */}
          <div className="rounded-2xl p-4 flex items-center gap-3"
            style={{ backgroundColor: 'rgba(79,195,247,0.08)', border: '1px solid rgba(79,195,247,0.2)' }}>
            <Smartphone size={22} color="#4FC3F7" />
            <div>
              <p className="font-heading font-black text-base" style={{ color: 'var(--gf-text-primary)' }}>Health Connect</p>
              <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
                Sync activity data to earn XP automatically
              </p>
            </div>
          </div>

          {/* How it works */}
          <div className="rounded-2xl p-4 space-y-2" style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)' }}>
            <p className="font-heading font-black text-sm mb-2" style={{ color: 'var(--gf-text-primary)' }}>How it works</p>
            {[
              { Icon: Link2, text: 'Connect your fitness app below' },
              { Icon: BarChart3, text: 'Your activities sync automatically' },
              { Icon: Zap, text: 'Earn XP & coins for every activity' },
              { Icon: VenetianMask, text: 'Your avatar evolves with your progress' },
            ].map((step, i) => (
              <div key={i} className="flex items-center gap-3">
                <step.Icon size={17} strokeWidth={2.1} className="flex-shrink-0"
                  style={{ color: 'var(--gf-gold-text)' }} aria-hidden="true" />
                <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>{step.text}</p>
              </div>
            ))}
          </div>

          {/* App list */}
          {HEALTH_APPS.map(app => {
            const isConnected = connectedApps.includes(app.id);
            const isConnecting = connectingApp === app.id;
            // "Coming soon" and "connected" stopped being mutually exclusive when
            // Strava — which had already shipped — was put back behind the flag.
            // An account still holding a live token must not be shown a dimmed,
            // disabled row badged SOON; it stays live so it can be disconnected.
            const isGated = app.comingSoon && !isConnected;
            return (
              <button key={app.id} onClick={() => handleConnect(app)} disabled={isConnecting || isGated}
                className="w-full flex items-center justify-between px-4 py-4 rounded-2xl transition-all active:scale-98 text-left"
                style={{
                  backgroundColor: isConnected ? `${app.color}12` : 'var(--gf-bg-elevated)',
                  border: `1.5px solid ${isConnected ? app.color : 'var(--gf-border)'}`,
                  opacity: isGated ? 0.5 : 1,
                }}>
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-xl flex items-center justify-center"
                    style={{ backgroundColor: `${app.color}20` }}>
                    <app.Icon size={20} strokeWidth={2.1} style={{ color: app.color }} aria-hidden="true" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-body font-semibold text-sm" style={{ color: 'var(--gf-text-primary)' }}>{app.name}</p>
                      {isGated && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded font-body font-semibold"
                          style={{ backgroundColor: 'rgba(255, 107, 0, 0.15)', color: 'var(--gf-ember-text)' }}>SOON</span>
                      )}
                    </div>
                    <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>{app.desc}</p>
                  </div>
                </div>
                <div>
                  {isConnecting ? (
                    <span className="text-xs font-body px-3 py-1.5 rounded-xl" style={{ backgroundColor: `${app.color}20`, color: app.color }}>
                      Connecting...
                    </span>
                  ) : isConnected ? (
                    <span className="text-xs font-body font-semibold px-3 py-1.5 rounded-xl flex items-center gap-1"
                      style={{ backgroundColor: `${app.color}20`, color: app.color }}>
                      <Check size={12} strokeWidth={3} aria-hidden="true" /> Connected
                    </span>
                  ) : isGated ? (
                    <span className="text-xs font-body px-3 py-1.5 rounded-xl" style={{ backgroundColor: 'var(--gf-border)', color: 'var(--gf-text-secondary)' }}>
                      Soon
                    </span>
                  ) : (
                    <span className="text-xs font-body font-semibold px-3 py-1.5 rounded-xl"
                      style={{ backgroundColor: 'var(--gf-bg-primary)', border: '1px solid var(--gf-border)', color: 'var(--gf-text-secondary)' }}>
                      Connect
                    </span>
                  )}
                </div>
              </button>
            );
          })}

          {connectedApps.includes('strava') && user.strava_athlete && (
            <div className="rounded-2xl p-4 flex items-center gap-3"
              style={{ backgroundColor: 'rgba(252,76,2,0.08)', border: '1px solid rgba(252,76,2,0.2)' }}>
              {user.strava_athlete.profile && (
                <img src={user.strava_athlete.profile} alt="athlete" className="w-10 h-10 rounded-full object-cover" />
              )}
              <div>
                <p className="font-body font-semibold text-sm" style={{ color: '#FC4C02' }}>
                  Connected as {user.strava_athlete.firstname} {user.strava_athlete.lastname}
                </p>
                <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
                  <Check size={11} strokeWidth={3} className="inline-block align-[-1px] mr-0.5" aria-hidden="true" />
                  Activities syncing automatically
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'shop' && (
        <div className="px-5 pt-5 pb-6">
          <KitBagShop
            athlete={athlete}
            tier={currentTier}
            coins={user.coins}
            owned={user.owned_accessories || []}
            equipped={kit}
            onAction={kitBag}
          />
        </div>
      )}

      {activeTab === 'avatar' && (
        <div className="px-5 pt-6 space-y-6 pb-4">
          {/* Avatar display */}
          {(() => {
            const tierCfg = TIER_CONFIG[currentTier] || TIER_CONFIG[1];
            return (
              <motion.div className="rounded-3xl p-6 flex flex-col items-center relative overflow-hidden"
                style={{ backgroundColor: 'var(--gf-bg-elevated)', border: `1.5px solid ${tierCfg.border}`, background: `linear-gradient(160deg, var(--gf-bg-elevated) 60%, ${tierCfg.bg} 100%)` }}
                initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}>
                <div className="absolute inset-0 opacity-10" style={{ background: `radial-gradient(circle at 50% 40%, ${tierCfg.color}, transparent 60%)` }} />

                {/* Tier badge top right. The chip keeps the tier fill; the
                    name uses the tier's text colour for this theme. */}
                <div className="absolute top-4 right-4 flex items-center gap-1.5 px-3 py-1 rounded-full font-body text-xs font-bold"
                  style={{ backgroundColor: `${tierCfg.color}20`, color: tierCfg.text, border: `1px solid ${tierCfg.border}` }}>
                  <span>{tierCfg.label}</span>
                </div>

                {/* The athlete, wearing the equipped Kit Bag items */}
                <div className="relative z-10 mt-2">
                  <AthleteAvatar athleteId={athlete.id} tier={currentTier} size={160}
                    kit={kit} interactive priority />
                </div>

                <div className="text-center mt-3 z-10">
                  <div className="flex items-center justify-center gap-2 mb-1">
                    <span className="px-3 py-1 rounded-full font-heading font-black text-sm"
                      style={{ backgroundColor: tierCfg.color, color: currentTier >= 4 ? '#1A1A1A' : '#141416' }}>
                      LVL {level}
                    </span>
                    <span className="font-heading font-black text-xl" style={{ color: 'var(--gf-text-primary)' }}>{rank.display}</span>
                  </div>
                  <p className="font-body text-sm font-semibold" style={{ color: 'var(--gf-text-primary)' }}>
                    {athlete.name} <span style={{ color: 'var(--gf-text-secondary)' }}>· {disciplineOf(athlete)}</span>
                  </p>
                  <p className="font-body text-xs mt-1" style={{ color: tierCfg.text }}>
                    {currentTier === 1 && 'Reach Level 3 to move up to Novice.'}
                    {currentTier === 2 && 'Intermediate unlocks at Level 5.'}
                    {currentTier === 3 && 'Advanced unlocks at Level 7.'}
                    {currentTier === 4 && 'Reach Level 10 for Elite and the elite kit.'}
                    {currentTier === 5 && 'Top rank reached. Elite kit unlocked.'}
                  </p>
                </div>
              </motion.div>
            );
          })()}

          {/* XP Bar */}
          <div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
            <div className="flex justify-between font-body text-sm mb-2">
              <span style={{ color: 'var(--gf-text-secondary)' }}>{user.total_xp.toLocaleString()} XP</span>
              <span style={{ color: 'var(--gf-text-secondary)' }}>{nextLevelXP.toLocaleString()} XP</span>
            </div>
            <div className="h-3 rounded-full overflow-hidden mb-2" style={{ backgroundColor: 'var(--gf-border)' }}>
              <motion.div className="h-full rounded-full" style={{ backgroundColor: 'var(--gf-green)' }}
                initial={{ width: 0 }} animate={{ width: `${Math.min(xpProgress, 100)}%` }}
                transition={{ duration: 1, ease: 'easeOut' }} />
            </div>
            <p className="font-body text-xs text-center" style={{ color: 'var(--gf-text-secondary)' }}>
              {xpToNext > 0 ? `${xpToNext.toLocaleString()} XP to next level` : 'Max level reached!'}
            </p>
            {/* Gold as text takes --gf-gold-text. This was the gold fill at
                50% alpha: 1.36:1 on the light card and 3.20:1 on the dark. */}
            <p className="font-body text-[10px] text-center mt-1" style={{ color: 'var(--gf-gold-text)' }}>
              <Zap size={10} strokeWidth={2.6} className="inline-block align-[-1px] mr-0.5" aria-hidden="true" />
              XP synced from your real workout logs
            </p>
          </div>

          {/* Athlete picker. The ten preset people replaced the body, class,
              skin, and hair controls of the drawn rig. */}
          <div>
            <h2 className="font-heading font-black text-xl mb-1" style={{ color: 'var(--gf-text-primary)' }}>Your athlete</h2>
            <p className="font-body text-xs mb-3" style={{ color: 'var(--gf-text-secondary)' }}>
              Pick who you train as. Your level, rank, and coins stay the same.
            </p>
            <div className="grid grid-cols-5 gap-2 mb-3" role="radiogroup" aria-label="Choose your athlete">
              {ATHLETES.map(a => {
                const selected = athlete.id === a.id;
                return (
                  <button key={a.id} type="button" role="radio" aria-checked={selected}
                    aria-label={`${a.name}, ${disciplineOf(a)}`}
                    onClick={() => pickAthlete(a.id)}
                    className="flex flex-col items-center gap-1 py-2 rounded-xl transition-all"
                    style={{
                      backgroundColor: selected ? 'rgba(244, 176, 68,0.10)' : 'var(--gf-bg-elevated)',
                      border: `1.5px solid ${selected ? 'var(--gf-green)' : 'var(--gf-border)'}`,
                    }}>
                    <AthleteAvatar athleteId={a.id} tier={currentTier} size={44} variant="face" frame={false} />
                    <span className="font-body text-[11px] font-semibold leading-none"
                      style={{ color: selected ? 'var(--gf-gold-text)' : 'var(--gf-text-primary)' }}>
                      {a.name}
                    </span>
                    <span className="font-body text-[9px] leading-none" style={{ color: 'var(--gf-text-secondary)' }}>
                      {disciplineOf(a)}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
              {athlete.name}, {athlete.age}. {athlete.line}
            </p>
          </div>

          {/* Body Analysis */}
          <div>
            <h2 className="font-heading font-black text-xl mb-3" style={{ color: 'var(--gf-text-primary)' }}>Body Analysis</h2>
            <BodyAnalysis workouts={workouts} />
          </div>

          {/* Rank path */}
          <div>
            <h2 id="rank-path-heading" className="font-heading font-black text-xl mb-3" style={{ color: 'var(--gf-text-primary)' }}>Rank path</h2>
            {/* The row scrolls sideways and holds nothing focusable, so it
                takes focus itself: without tabIndex a keyboard user could
                not reach the ranks past the screen edge.
                `relative` is load-bearing. Each locked card carries a
                visually hidden ", locked" (sr-only, which is position:
                absolute). An overflow box clips an absolute child only when
                it is that child's containing block, so without `relative`
                the hidden text past the edge escaped the clip: on the Elite
                card it ended at x=436 on a 430 px phone, and Chrome widened
                the whole page to fit it, pushing the bottom nav off screen
                (tests/ui-polish.spec.js). */}
            <div className="relative flex gap-3 overflow-x-auto pb-2 no-scrollbar rounded-2xl"
              tabIndex={0} role="region" aria-labelledby="rank-path-heading">
              {[1,2,3,4,5].map(tier => {
                const unlocked = tier <= currentTier;
                const tc = TIER_CONFIG[tier];
                const firstLevel = AVATAR_TIER_LEVELS[tier][0];
                // A locked rank used to fade the whole card to 45%, which
                // took its text to about 2.2:1. Now only the emblem fades,
                // the border goes dashed, and the text keeps full contrast.
                return (
                  <div key={tier} className="flex-shrink-0 flex flex-col items-center gap-1.5 p-3 rounded-2xl transition-all"
                    style={{
                      backgroundColor: unlocked ? `${tc.color}10` : 'var(--gf-bg-surface)',
                      border: `1.5px ${unlocked ? 'solid' : 'dashed'} ${unlocked ? tc.border : 'var(--gf-border)'}`,
                      minWidth: 84,
                    }}>
                    <span style={{ opacity: unlocked ? 1 : 0.45 }}>
                      <RankEmblem level={firstLevel} size={32} />
                    </span>
                    <span className="font-body text-[11px] font-semibold text-center leading-tight"
                      style={{ color: unlocked ? tc.text : 'var(--gf-text-secondary)' }}>
                      {tc.label}
                    </span>
                    <span className="font-body text-[10px] leading-none flex items-center gap-1" style={{ color: 'var(--gf-text-secondary)' }}>
                      {!unlocked && <Lock size={9} strokeWidth={2.6} aria-hidden="true" />}
                      Level {firstLevel}
                      {!unlocked && <span className="sr-only">, locked</span>}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* What the top rank looks like, so the goal has a picture. */}
            <div className="mt-3 flex items-center gap-4 rounded-2xl p-3"
              style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
              <AthleteAvatar athleteId={athlete.id} tier={5} pose="elite" size={64}
                style={{ opacity: currentTier >= 5 ? 1 : 0.6 }} />
              <div>
                <p className="font-heading font-black text-base" style={{ color: 'var(--gf-text-primary)' }}>Elite kit</p>
                <p className="font-body text-xs mt-0.5" style={{ color: 'var(--gf-text-secondary)' }}>
                  {currentTier >= 5
                    ? `${athlete.name} wears the elite kit now.`
                    : `${athlete.name} switches to the elite kit at Elite rank, Level 10.`}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

    </main>
    <BottomNav />
    </>
  );
}