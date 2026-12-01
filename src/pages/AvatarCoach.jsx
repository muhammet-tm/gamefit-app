import React, { useState, useEffect, useRef } from 'react';
import { callRpc, invokeFunction } from '@/api/supabase';
import { useGameFit } from '@/lib/GameFitContext';
import { Send, Loader2, Swords, Wind, Zap, Heart } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import UserAvatar from '@/components/avatar/UserAvatar';
import BottomNav from '@/components/gamefit/BottomNav';
import ScreenHeader from '@/components/gamefit/ScreenHeader';
import ScreenTransition from '@/components/gamefit/ScreenTransition';
import CoachMarkdown from '@/components/gamefit/CoachMarkdown';
import { COACH_NAME, toCoachHistory } from '@/lib/coach';

// The four stats are a data series, so they take the chart series tokens
// (src/index.css), set per theme. They were the dark theme's literals, and
// STR, END and REC measured 3.4, 2.1 and 2.3:1 on the light theme's white
// (axe, 29 November 2026).
const STAT_CONFIG = [
  { key: 'strength', label: 'STR', name: 'Strength', icon: Swords, color: 'var(--chart-5)', fontSize: 'text-xs' },
  { key: 'endurance', label: 'END', name: 'Endurance', icon: Wind, color: 'var(--chart-2)', fontSize: 'text-xs' },
  { key: 'agility', label: 'AGI', name: 'Agility', icon: Zap, color: 'var(--chart-1)', fontSize: 'text-xs' },
  { key: 'recovery', label: 'REC', name: 'Recovery', icon: Heart, color: 'var(--chart-4)', fontSize: 'text-xs' },
];

function StatBar({ stat, value }) {
  const Icon = stat.icon;
  return (
    <div className="flex flex-col items-center gap-1.5 flex-1">
      <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
        <Icon size={16} aria-hidden="true" style={{ color: stat.color }} />
      </div>
      <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--gf-border)' }}>
        <motion.div
          className="h-full rounded-full"
          style={{ backgroundColor: stat.color }}
          initial={{ width: 0 }}
          animate={{ width: `${value}%` }}
          transition={{ duration: 1, ease: 'easeOut', delay: 0.2 }}
        />
      </div>
      <abbr title={stat.name} className={`font-heading font-black no-underline ${stat.fontSize}`} style={{ color: stat.color }}>{stat.label}</abbr>
      <span className="font-body text-[10px]" style={{ color: 'var(--gf-text-secondary)' }}>{value}</span>
    </div>
  );
}

function MessageBubble({ message }) {
  const isUser = message.role === 'user';
  return (
    <motion.div
      className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
    >
      {!isUser && (
        <div className="w-8 h-8 rounded-xl flex-shrink-0 flex items-center justify-center text-sm font-heading font-black"
          style={{ backgroundColor: 'rgba(244, 176, 68,0.15)', color: 'var(--gf-gold-text)', border: '1px solid rgba(244, 176, 68,0.3)' }}>
          G
        </div>
      )}
      <div className={`max-w-[80%] rounded-2xl px-4 py-3 text-sm font-body leading-relaxed ${isUser ? 'rounded-tr-sm' : 'rounded-tl-sm'}`}
        style={{
          backgroundColor: isUser ? 'var(--gf-gold)' : 'var(--gf-bg-elevated)',
          color: isUser ? 'var(--gf-on-accent)' : 'var(--gf-text-primary)',
          border: isUser ? 'none' : '1px solid var(--gf-border)',
        }}>
        {isUser ? message.content : (
          // The shared renderer: it never loads an image and never makes a
          // link clickable, whatever the answer contains.
          <CoachMarkdown text={message.content} />
        )}
      </div>
    </motion.div>
  );
}

// The request carries the chat turns only, never the four stats above (they
// are read for the bars on this screen and go nowhere else), so no prompt asks
// the coach about them: an answer to "Which stat is weakest?" could only be a
// guess (final audit of 1 December 2026, n19). A text request can carry a
// summary of recent workouts and ratings (adaptation.ts), so the prompts that
// remain are about training. Sending the stats too would change the request
// the server builds and its recordings; this is the smaller change.
const QUICK_PROMPTS = [
  'Give me a plan for this week',
  'What should I train today?',
  'How do I build more endurance?',
  'How do I level up faster?',
];

export default function AvatarCoach() {
  const { user, workouts } = useGameFit();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState({ strength: 0, endurance: 0, agility: 0, recovery: 0 });
  const [statsLoading, setStatsLoading] = useState(true);
  const messagesEndRef = useRef(null);

  useEffect(() => {
    // Load RPG stats (computed server-side from the workout history)
    callRpc('get_workout_stats').then(res => {
      if (res?.stats) setStats(res.stats);
    }).catch(() => {}).finally(() => setStatsLoading(false));
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Chat runs through the same server-enforced coach-g function as the
  // Coach tab (conversation state lives in this screen).
  const sendMessage = async (text) => {
    if (!text.trim() || loading) return;
    const msg = text.trim();
    setInput('');
    const updated = [...messages, { role: 'user', content: msg }];
    setMessages(updated);
    setLoading(true);
    try {
      const res = await invokeFunction('coach-g', {
        type: 'chat',
        messages: toCoachHistory(updated),
      });
      // The tag is the server's proof that it wrote this answer. It goes back
      // with the turn, or the server leaves the turn out of the history.
      setMessages(prev => [...prev, res?.reply
        ? { role: 'assistant', content: res.reply, tag: res.tag }
        : { role: 'assistant', content: 'Sorry, try again.', local: true }]);
    } catch (e) {
      setMessages(prev => [...prev, {
        role: 'assistant',
        // invokeFunction always sets a friendly message (server JSON body or
        // a generic fallback) — same pattern Coach.jsx uses.
        content: e.message || 'Sorry, I could not respond right now.',
        local: true,
      }]);
    } finally {
      setLoading(false);
    }
  };

  const level = user.current_level || 1;
  const tier = level <= 2 ? 1 : level <= 4 ? 2 : level <= 6 ? 3 : level <= 9 ? 4 : 5;

  return (
    <>
    <main className="min-h-screen flex flex-col pb-20" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <ScreenTransition direction="forward">
        <ScreenHeader
          title="Avatar Coach"
          subtitle="AI-powered RPG stat coaching"
          rightAction={<div className="w-10 h-10 overflow-hidden">
            <UserAvatar user={user} tier={tier} size={40} variant="face" />
          </div>}
        />
      </ScreenTransition>

      {/* Stats Panel */}
      <div className="mx-5 mt-4 rounded-2xl p-4" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
        {/* Was an emoji (U+2694): drawn by the OS, unthemed. */}
        <h2 className="font-heading font-black text-sm mb-3 flex items-center gap-1.5" style={{ color: 'var(--gf-text-primary)' }}>
          <Swords size={14} strokeWidth={2.4} aria-hidden="true" style={{ color: 'var(--gf-gold-text)' }} />
          Avatar RPG Stats
        </h2>
        {statsLoading ? (
          <div className="flex justify-center py-2"><Loader2 size={18} className="animate-spin" style={{ color: 'var(--gf-text-secondary)' }} /></div>
        ) : (
          <div className="flex gap-3">
            {STAT_CONFIG.map(s => <StatBar key={s.key} stat={s} value={stats[s.key] || 0} />)}
          </div>
        )}
      </div>

      {/* Messages */}
      <div className="flex-1 px-5 py-4 space-y-4 overflow-y-auto">
        {messages.length === 0 && !loading && (
          <motion.div className="text-center pt-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="w-16 h-16 mx-auto rounded-2xl mb-3 flex items-center justify-center text-2xl font-heading font-black"
              style={{ backgroundColor: 'rgba(244, 176, 68,0.15)', color: 'var(--gf-gold-text)', border: '1px solid rgba(244, 176, 68,0.3)' }}>
              G
            </div>
            <p className="font-heading font-black text-lg mb-1" style={{ color: 'var(--gf-text-primary)' }}>{COACH_NAME} is ready</p>
            <p className="font-body text-sm mb-6" style={{ color: 'var(--gf-text-secondary)' }}>
              Ask me anything about your training
            </p>
            <div className="flex flex-col gap-2">
              {QUICK_PROMPTS.map(p => (
                <button key={p} onClick={() => sendMessage(p)}
                  className="w-full text-left px-4 py-3 rounded-xl font-body text-sm transition-all active:scale-98"
                  style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)', color: 'var(--gf-text-primary)' }}>
                  {p}
                </button>
              ))}
            </div>
          </motion.div>
        )}

        <AnimatePresence>
          {messages.filter(m => m.role === 'user' || m.role === 'assistant').map((msg, i) => (
            <MessageBubble key={i} message={msg} />
          ))}
        </AnimatePresence>

        {loading && (
          <motion.div className="flex gap-3" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="w-8 h-8 rounded-xl flex-shrink-0 flex items-center justify-center text-sm font-heading font-black"
              style={{ backgroundColor: 'rgba(244, 176, 68,0.15)', color: 'var(--gf-gold-text)', border: '1px solid rgba(244, 176, 68,0.3)' }}>
              G
            </div>
            <div className="px-4 py-3 rounded-2xl rounded-tl-sm flex items-center gap-2"
              style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)' }}>
              <Loader2 size={14} className="animate-spin" style={{ color: 'var(--gf-gold-text)' }} />
              <span className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>Thinking...</span>
            </div>
          </motion.div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="px-5 pb-4" style={{ backgroundColor: 'var(--gf-bg-surface)', borderTop: '1px solid var(--gf-border)' }}>
        <div className="flex gap-3 pt-3">
          <input
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && !e.shiftKey && sendMessage(input)}
            placeholder={`Ask ${COACH_NAME} about your training...`}
            aria-label={`Ask ${COACH_NAME} about your training`}
            maxLength={500}
            className="flex-1 rounded-xl px-4 py-3 font-body text-sm outline-none"
            style={{
              backgroundColor: 'var(--gf-bg-elevated)',
              border: '1px solid var(--gf-border)',
              color: 'var(--gf-text-primary)',
            }}
          />
          {/* `|| !conversation` used to sit in this condition, naming a
              variable that does not exist: typing one character threw a
              ReferenceError and took the screen down. */}
          <button
            type="button"
            onClick={() => sendMessage(input)}
            disabled={!input.trim() || loading}
            aria-label="Send message"
            className="gf-cta w-12 h-12 rounded-xl flex items-center justify-center transition-all active:scale-95 disabled:opacity-40">
            <Send size={16} aria-hidden="true" style={{ color: 'var(--gf-on-cta)' }} />
          </button>
        </div>
      </div>
    </main>
    <BottomNav />
    </>
  );
}