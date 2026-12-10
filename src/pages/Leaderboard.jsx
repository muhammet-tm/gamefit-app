import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Crown, Flag, Globe, Radio, RefreshCw, Users } from 'lucide-react';
import ScreenHeader from '@/components/gamefit/ScreenHeader';
import ScreenTransition from '@/components/gamefit/ScreenTransition';
import PullToRefresh from '@/components/gamefit/PullToRefresh';
import { useGameFit } from '@/lib/GameFitContext';
import { callRpc } from '@/api/supabase';
import AthleteAvatar from '@/components/avatar/AthleteAvatar';
import { athleteForConfig } from '@/components/avatar/athletes';
import { normalizeKit } from '@/components/avatar/kitbag';
import RankEmblem from '@/components/gamefit/RankEmblem';
import { getRank } from '@/lib/ranks';
import { normalizeAvatarConfig } from '@/components/avatar/migrate';
import BottomNav from '@/components/gamefit/BottomNav';
import FriendsPanel from '@/components/gamefit/FriendsPanel';
import { ABSENCE_COPY, boardAbsence } from '@/lib/leaderboardView';

// Ignition podium. Each block carries a colored top edge rather than a
// colored fill, so the rank number and XP inside it stay on the surface
// color and keep their contrast in both themes. First place gets the heat
// gradient; second and third reuse the Silver and Bronze tier hues.
const PODIUM = {
  1: { height: 'h-28', edge: '#FF6B00', fill: 'linear-gradient(180deg, rgba(229,62,62,0.22), var(--gf-bg-surface))', avatar: 92 },
  2: { height: 'h-20', edge: '#B9C4CC', fill: 'var(--gf-bg-surface)', avatar: 72 },
  3: { height: 'h-16', edge: '#C08657', fill: 'var(--gf-bg-surface)', avatar: 72 },
};

// Podium places get the portrait card; list rows get the round face.
function EntryAvatar({ entry, size }) {
  const athlete = athleteForConfig(normalizeAvatarConfig(entry.avatar_config));
  // equipped_kit comes from the server (only kit_bag() writes it), so other
  // players' gear is drawn as stored, after dropping anything unknown.
  return <AthleteAvatar athleteId={athlete.id} tier={entry.avatar_tier || 1} size={size}
    kit={normalizeKit(entry.equipped_kit)} />;
}

function RowSkeleton({ i }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl px-4 py-3 animate-pulse"
      style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)', opacity: 1 - i * 0.12 }}>
      <div className="w-6 h-5 rounded" style={{ backgroundColor: 'var(--gf-border)' }} />
      <div className="w-9 h-12 rounded-lg" style={{ backgroundColor: 'var(--gf-border)' }} />
      <div className="flex-1 space-y-2">
        <div className="h-3 w-28 rounded" style={{ backgroundColor: 'var(--gf-border)' }} />
        <div className="h-2.5 w-16 rounded" style={{ backgroundColor: 'var(--gf-border)' }} />
      </div>
      <div className="h-4 w-12 rounded" style={{ backgroundColor: 'var(--gf-border)' }} />
    </div>
  );
}

// Global and Friends are the two boards; the period applies to either.
const VIEWS = [
  ['global', 'Global', Globe],
  ['friends', 'Friends', Users],
];
const SCOPES = [
  ['alltime', 'All-Time'],
  ['weekly', 'This Week'],
];
const EMPTY = { entries: [], me: null, total_players: 0 };

export default function Leaderboard() {
  const { user } = useGameFit();
  const [view, setView] = useState('global'); // 'global' | 'friends'
  const [scope, setScope] = useState('alltime'); // 'alltime' | 'weekly'
  const [refreshing, setRefreshing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState(EMPTY);
  // Only the newest request may write to the screen. Without this, switching
  // from Friends to Global while Friends is still loading could paint the
  // friends list under the Global tab when the slower answer lands.
  const latest = useRef(0);
  const tabRefs = useRef({});

  const load = useCallback(async () => {
    const request = ++latest.current;
    setError('');
    try {
      // Both are database functions that work out who is asking from the
      // session. The friends one takes no user id, so there is nobody else's
      // circle to ask for.
      const res = view === 'friends'
        ? await callRpc('get_friends_leaderboard', { p_scope: scope })
        : await callRpc('get_leaderboard', { p_scope: scope, p_limit: 50 });
      if (request !== latest.current) return;
      setData({
        view,
        scope,
        entries: res?.entries || [],
        me: res?.me || null,
        total_players: res?.total_players || 0,
      });
    } catch (e) {
      if (request !== latest.current) return;
      setData({ ...EMPTY, view, scope });
      setError(view === 'friends'
        ? 'Could not load your friends. Pull down to retry.'
        : 'Could not load the leaderboard. Pull to retry.');
    } finally {
      if (request === latest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [view, scope]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  const handlePullRefresh = async () => {
    setRefreshing(true);
    setRefreshKey(k => k + 1);
    await load();
  };

  // Left and right arrows move between the two tabs, as the tab pattern
  // expects; Tab moves on into the panel.
  const handleTabKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = view === 'global' ? 'friends' : 'global';
    setView(next);
    tabRefs.current[next]?.focus();
  };

  // `data` remembers which board and period it was loaded for. Until the
  // answer for the tab on screen arrives, the old rows are not drawn, so the
  // Friends tab can never show Global players as if they were friends.
  const fresh = data.view === view && data.scope === scope;
  const showLoading = loading || !fresh;
  const entries = fresh ? data.entries : [];
  const myEntry = fresh ? data.me : null;
  const top3 = entries.slice(0, 3);
  const rest = entries.slice(3);
  const inList = myEntry && myEntry.rank <= entries.length;
  // A share of the board on screen. total_players comes with the answer for
  // this board and period. The weekly board still sends the all-time count,
  // so its "Top N%" is too flattering, until the held migration
  // 20261211150001_weekly_board_total.sql (branch
  // feat/weekly-board-total-2026-12-11) makes it count this week's players.
  // The share is only shown on the pinned row, which appears when the list
  // stops before the player (50 entries), so the client cannot count the
  // board itself.
  const topPct = myEntry && fresh && data.total_players > 0
    ? Math.max(1, Math.round((myEntry.rank / data.total_players) * 100))
    : null;
  const isFriends = view === 'friends';
  // The friends board always contains the player, so "nobody yet" is one row.
  // The set of friends is the same for both periods, so the list under the
  // board stays put while the period changes.
  const friends = isFriends && data.view === 'friends' && data.me
    ? data.entries.filter(e => e.user_id !== data.me.user_id)
    : [];
  // The player is not on this board: say why, instead of a board with no
  // trace of them (src/lib/leaderboardView.js).
  const absence = boardAbsence({ view, scope, settled: !showLoading && !error, me: myEntry, entriesCount: entries.length, user });
  const absenceCopy = absence ? ABSENCE_COPY[absence] : null;
  const subtitle = scope === 'weekly'
    ? 'This week · resets Monday (UAE time)'
    : isFriends ? 'You and your friends, all-time' : 'All-time rankings';

  const board = showLoading ? (
        <div className={isFriends ? 'space-y-2' : 'px-5 pt-5 space-y-2'}>
          {[0, 1, 2, 3, 4, 5].map(i => <RowSkeleton key={i} i={i} />)}
        </div>
      ) : error ? (
        <div className="flex flex-col items-center justify-center py-20 px-5 text-center">
          <Radio size={46} strokeWidth={1.5} aria-hidden="true" className="mb-4" style={{ color: 'var(--gf-text-secondary)' }} />
          <p className="font-body" style={{ color: 'var(--gf-text-secondary)' }}>{error}</p>
        </div>
      ) : isFriends && entries.length <= 1 ? (
        <div className="flex flex-col items-center justify-center py-10 px-5 text-center rounded-2xl"
          style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px dashed var(--gf-border)' }}>
          <Users size={40} strokeWidth={1.5} aria-hidden="true" className="mb-3" style={{ color: 'var(--gf-text-secondary)' }} />
          <h2 className="font-heading font-black text-xl mb-2" style={{ color: 'var(--gf-text-primary)' }}>No friends here yet</h2>
          <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>
            Invite someone with the email address they use for GameFit. Once they accept, you will see each other&apos;s rank and XP here, and nobody else will.
          </p>
        </div>
      ) : entries.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 px-5 text-center">
          <Flag size={46} strokeWidth={1.5} aria-hidden="true" className="mb-4" style={{ color: 'var(--gf-text-secondary)' }} />
          <h2 className="font-heading font-black text-2xl mb-2" style={{ color: 'var(--gf-text-primary)' }}>
            {scope === 'weekly' ? 'No workouts yet this week' : 'The board is empty'}
          </h2>
          <p className="font-body" style={{ color: 'var(--gf-text-secondary)' }}>
            Log a workout and claim the #1 spot
          </p>
        </div>
      ) : (
        <div className={isFriends ? '' : 'px-5 pt-5'}>
          {/* Top 3 podium: the avatars stand on the blocks, and the block
              height is the ranking. */}
          <div className="flex items-end justify-center gap-2 mb-5">
            {[top3[1], top3[0], top3[2]].filter(Boolean).map((entry) => {
              const podiumRank = entry.rank;
              const p = PODIUM[podiumRank] || PODIUM[3];
              const r = getRank(entry.current_level);
              return (
                <motion.div key={entry.user_id}
                  className="flex flex-1 max-w-[124px] flex-col items-center"
                  initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: podiumRank * 0.08, ease: [0.16, 1, 0.3, 1] }}>
                  {podiumRank === 1 && (
                    <Crown size={24} aria-hidden="true" style={{ color: 'var(--gf-gold-text)' }} fill="var(--gf-gold)" />
                  )}
                  <EntryAvatar entry={entry} size={p.avatar} />
                  <p className="mt-1 max-w-full truncate px-1 font-body text-xs font-semibold" style={{ color: 'var(--gf-text-primary)' }}>
                    {entry.display_name}
                  </p>
                  <div className={`mt-1.5 flex w-full flex-col items-center justify-center rounded-t-2xl ${p.height}`}
                    style={{ background: p.fill, borderTop: `3px solid ${p.edge}` }}>
                    <span className="font-heading text-2xl font-extrabold leading-none" style={{ color: 'var(--gf-text-primary)' }}>
                      {podiumRank}
                    </span>
                    <span className="mt-1 font-mono text-[11px] tabular-nums" style={{ color: 'var(--gf-text-secondary)' }}>
                      {(entry.total_xp || 0).toLocaleString()}
                    </span>
                    <span className="sr-only">{r.display}</span>
                  </div>
                </motion.div>
              );
            })}
          </div>

          {/* Ranked list */}
          <div className="space-y-2 mb-4">
            {rest.map((entry, i) => {
              const isMe = entry.user_id === user.id;
              const r = getRank(entry.current_level);
              return (
                <motion.div key={entry.user_id}
                  className="flex items-center gap-3 rounded-2xl px-4 py-3"
                  style={{
                    backgroundColor: 'var(--gf-bg-surface)',
                    border: isMe ? '1.5px solid var(--gf-ember)' : '1px solid var(--gf-border)',
                  }}
                  initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(0.05 * i, 0.4) }}>
                  <span className="font-mono font-bold text-sm w-6 text-center tabular-nums" style={{ color: isMe ? 'var(--gf-ember-text)' : 'var(--gf-text-secondary)' }}>
                    {entry.rank}
                  </span>
                  <EntryAvatar entry={entry} size={36} />
                  <div className="flex-1 min-w-0">
                    <p className="font-body font-semibold text-sm truncate" style={{ color: 'var(--gf-text-primary)' }}>
                      {entry.display_name} {isMe && '(You)'}
                    </p>
                    <p className="font-body text-xs uppercase" style={{ color: r.text, letterSpacing: '0.05em' }}>
                      {r.display}
                    </p>
                  </div>
                  <p className="font-mono font-bold text-sm tabular-nums" style={{ color: 'var(--gf-text-primary)' }}>
                    {(entry.total_xp || 0).toLocaleString()}
                  </p>
                </motion.div>
              );
            })}
          </div>

          {/* My rank pinned when outside the visible list */}
          {myEntry && !inList && (
            <div className="sticky bottom-20">
              <div className="rounded-2xl px-4 py-3 flex items-center gap-3"
                style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1.5px solid var(--gf-ember)' }}>
                <RankEmblem level={myEntry.current_level} size={26} />
                <div className="flex-1">
                  <p className="font-body font-semibold text-sm" style={{ color: 'var(--gf-text-primary)' }}>
                    {myEntry.display_name} (You)
                  </p>
                  <p className="font-body text-xs" style={{ color: 'var(--gf-text-secondary)' }}>
                    {(myEntry.total_xp || 0).toLocaleString()} XP
                  </p>
                </div>
                <p className="font-mono font-bold text-sm tabular-nums" style={{ color: 'var(--gf-ember-text)' }}>
                  #{myEntry.rank}{topPct ? ` · Top ${topPct}%` : ''}
                </p>
              </div>
            </div>
          )}
        </div>
      );

  return (
    <PullToRefresh onRefresh={handlePullRefresh} disabled={refreshing}>
      <main className="min-h-screen pb-20" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <ScreenTransition direction="forward">
      <ScreenHeader
        title="Leaderboard"
        subtitle={subtitle}
        showBackButton={false}
        rightAction={<button type="button" onClick={handlePullRefresh} aria-label="Refresh"
          className="w-10 h-10 rounded-xl flex items-center justify-center"
          style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
          <motion.div animate={{ rotate: refreshing ? 360 : 0 }} transition={{ duration: 0.5 }}>
            <RefreshCw size={16} color="var(--gf-text-secondary)" />
          </motion.div>
        </button>}
      />
        {/* Which board. These are real tabs (role, selected state, arrow
            keys), the same pattern as the Sign In / Sign Up switch on Login. */}
        <div role="tablist" aria-label="Leaderboard" onKeyDown={handleTabKey}
          className="flex rounded-xl p-1 mt-3 mx-5" style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
          {VIEWS.map(([v, label, Icon]) => (
            <button key={v} type="button" role="tab"
              id={`leaderboard-tab-${v}`}
              ref={el => { tabRefs.current[v] = el; }}
              aria-selected={view === v}
              aria-controls="leaderboard-panel"
              tabIndex={view === v ? 0 : -1}
              onClick={() => setView(v)}
              className="flex-1 min-h-[44px] py-2 rounded-lg font-body font-medium text-sm transition-all flex items-center justify-center gap-1.5"
              style={{ backgroundColor: view === v ? 'var(--gf-text-primary)' : 'transparent', color: view === v ? 'var(--gf-bg-primary)' : 'var(--gf-text-secondary)' }}>
              <Icon size={15} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        {/* Which period. A pair of toggle buttons, not a second tablist: it
            filters the board in view instead of replacing it. */}
        <div role="group" aria-label="Time period" className="flex gap-2 mt-3 mx-5">
          {SCOPES.map(([sc, label]) => (
            <button key={sc} type="button" aria-pressed={scope === sc} onClick={() => setScope(sc)}
              className="min-h-[36px] px-3.5 rounded-full font-body font-medium text-xs transition-all"
              style={{
                backgroundColor: scope === sc ? 'var(--gf-bg-surface)' : 'transparent',
                border: `1px solid ${scope === sc ? 'var(--gf-ember)' : 'var(--gf-border)'}`,
                color: scope === sc ? 'var(--gf-text-primary)' : 'var(--gf-text-secondary)',
              }}>
              {label}
            </button>
          ))}
        </div>
      </ScreenTransition>

      <div role="tabpanel" id="leaderboard-panel" aria-labelledby={`leaderboard-tab-${view}`}>
        {isFriends ? (
          <FriendsPanel friends={friends} ownEmail={user.email} refreshKey={refreshKey} onChanged={load}>
            {board}
          </FriendsPanel>
        ) : (
          <>
            {absenceCopy && (
              <section aria-labelledby="board-absence-title" className="mx-5 mt-5 rounded-2xl px-4 py-4"
                style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
                <h2 id="board-absence-title" className="font-heading font-black text-base mb-1" style={{ color: 'var(--gf-text-primary)' }}>
                  {absenceCopy.title}
                </h2>
                <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>{absenceCopy.body}</p>
                {absenceCopy.action && (
                  <Link to="/onboarding" className="mt-3 inline-flex min-h-[40px] items-center rounded-xl px-4 font-heading font-black text-sm"
                    style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' }}>
                    {absenceCopy.action}
                  </Link>
                )}
              </section>
            )}
            {board}
          </>
        )}
      </div>
      </main>
      <BottomNav />
    </PullToRefresh>
  );
}
