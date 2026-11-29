import React, { useState, useRef, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  Send, Zap, Lock, ClipboardList, Salad, MessageCircle, ThumbsUp, ThumbsDown,
  Check, Stethoscope, Loader2,
} from 'lucide-react';
import { useGameFit } from '@/lib/GameFitContext';
import BottomNav from '@/components/gamefit/BottomNav';
import PremiumModal from '@/components/gamefit/PremiumModal';
import NutritionTab from '@/components/gamefit/NutritionTab';
import ScreenHeader from '@/components/gamefit/ScreenHeader';
import ActionSheet, { SelectTrigger } from '@/components/gamefit/ActionSheet';
import ScreenTransition from '@/components/gamefit/ScreenTransition';
import CoachMarkdown from '@/components/gamefit/CoachMarkdown';
import { invokeFunction, saveCoachFeedback } from '@/api/supabase';
import { track } from '@/lib/analytics';
import CoachPup from '@/components/brand/CoachPup';
import { COACH_NAME, toCoachHistory } from '@/lib/coach';

const AI_LIMIT = 10;

const QUICK_PROMPTS = [
  "What should I eat today?",
  "Help me recover from leg day",
  "Am I overtraining?",
  "Suggest a warm-up routine",
];

const EQUIPMENT_OPTIONS = ['No Equipment', 'Dumbbells', 'Barbell', 'Machines', 'Full Gym'];

const MOCK_AI_RESPONSES = {
  plan: (days, duration, equipment) =>
    `Here's your personalized ${days}-day workout plan (${duration} min sessions, ${equipment.join(', ')}):\n\nDay 1 — Push\nWarm-up: 5 min light cardio + dynamic stretches\n• Bench Press / Push-ups: 4×10\n• Shoulder Press: 3×12\n• Tricep Dips: 3×15\nCooldown: 5 min stretch\n\nDay 2 — Pull\nWarm-up: 5 min\n• Rows / Pull-ups: 4×10\n• Bicep Curls: 3×12\n• Face Pulls: 3×15\n\nDay 3 — Legs\nWarm-up: 5 min\n• Squats: 4×10\n• Lunges: 3×12 each\n• Calf Raises: 3×20\n\nRest on remaining days. Stay hydrated and prioritize sleep for recovery. This is general guidance only — not medical advice. Consult a healthcare professional before starting any new exercise program.`,
  chat: [
    "Great question! For optimal recovery, focus on protein intake within 30 minutes post-workout (0.3g/kg of bodyweight). Prioritize sleep and consider light active recovery like walking or yoga on rest days. This is general guidance only — not medical advice.",
    "Based on your recent workouts, you're doing great! I recommend ensuring at least 1-2 rest days per week to avoid overtraining. Watch for signs like persistent fatigue, declining performance, or mood changes. This is general guidance only — not medical advice.",
    "For pre-workout fuel, try a light meal 1-2 hours before: complex carbs + lean protein works well. Think oats with banana, or rice cakes with peanut butter. Post-workout, prioritize protein + carbs for glycogen replenishment. This is general guidance only — not medical advice.",
    "A solid warm-up routine: 5 min light cardio, leg swings (10 each side), arm circles (10 each), hip circles (10 each), bodyweight squats (10), then 2 lighter sets of your first exercise. This primes your nervous system and reduces injury risk. This is general guidance only — not medical advice.",
  ]
};

export default function Coach() {
  const { user, incrementAIRequests } = useGameFit();
  const [tab, setTab] = useState('plan');
  const [showPremium, setShowPremium] = useState(false);
  const isPremium = user.account_type === 'premium';
  const requestsLeft = AI_LIMIT - user.ai_requests_this_month;
  const atLimit = !isPremium && user.ai_requests_this_month >= AI_LIMIT;

  // Plan state
  const [days, setDays] = useState(3);
  const [sessionDuration, setSessionDuration] = useState('45');
  const [equipment, setEquipment] = useState(['No Equipment']);
  const [injuries, setInjuries] = useState('');
  const [planLoading, setPlanLoading] = useState(false);
  const [planResult, setPlanResult] = useState('');
  const [planRating, setPlanRating] = useState(null);
  // True only while planResult is a real plan from the coach. The same card also
  // shows error messages, and those must not be rateable now that a rating is
  // stored and steers later coaching.
  const [planRateable, setPlanRateable] = useState(false);

  // Chat state
  const [messages, setMessages] = useState([
    { role: 'ai', local: true, content: `Hey! I'm ${COACH_NAME}, your AI fitness coach. Ask me anything about workouts, nutrition, recovery, or training plans. I'm here to help you level up!` }
  ]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const chatEndRef = useRef(null);
  const [showDurationSheet, setShowDurationSheet] = useState(false);

  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

  // The newest coach reply gets a talking face for about as long as it would
  // take to say a short version of it, then the face goes quiet. Replies
  // arrive whole (no streaming), so this is timed, not tied to the text.
  const [talkingIdx, setTalkingIdx] = useState(0);
  useEffect(() => {
    const last = messages.length - 1;
    if (messages[last]?.role !== 'ai') return undefined;
    setTalkingIdx(last);
    const ms = Math.min(600 + messages[last].content.length * 18, 3200);
    const t = setTimeout(() => setTalkingIdx(-1), ms);
    return () => clearTimeout(t);
  }, [messages]);

  const toggleEquipment = (e) => {
    setEquipment(prev => prev.includes(e) ? prev.filter(x => x !== e) : [...prev, e]);
  };

  const handleGeneratePlan = async () => {
    if (atLimit) { setShowPremium(true); return; }
    setPlanLoading(true);
    setPlanResult('');
    setPlanRateable(false);
    const eq = equipment.length ? equipment : ['No Equipment'];
    try {
      const res = await invokeFunction('coach-g', {
        type: 'plan', days, sessionDuration, equipment: eq, injuries,
      });
      setPlanResult(res?.reply || 'Failed to generate plan. Please try again.');
      setPlanRateable(Boolean(res?.reply));
      track('ai_request', { type: 'plan' });
      // Only an answered request costs a credit: the server refuses a capped
      // one and refunds a failed one, so counting in the catch would put the
      // counter ahead of the cap until the next reload.
      incrementAIRequests();
    } catch (err) {
      if (err.premium_required) { setShowPremium(true); setPlanResult(''); }
      else setPlanResult(err.message || 'Failed to generate plan. Please try again.');
    }
    setPlanLoading(false);
    setPlanRating(null);
  };

  const handleChat = async (msg) => {
    if (atLimit) { setShowPremium(true); return; }
    const userMsg = msg || chatInput.trim();
    if (!userMsg) return;
    setChatInput('');
    const updatedMessages = [...messages, { role: 'user', content: userMsg }];
    setMessages(updatedMessages);
    setChatLoading(true);
    try {
      const res = await invokeFunction('coach-g', {
        type: 'chat',
        messages: toCoachHistory(updatedMessages),
      });
      // The tag is the server's proof that it wrote this answer. It is kept
      // with the turn and sent back with it; a coach turn without a valid tag
      // is left out of the history the model sees.
      setMessages(prev => [...prev, res?.reply
        ? { role: 'ai', content: res.reply, tag: res.tag, showRating: true, rated: null }
        : { role: 'ai', local: true, content: 'Sorry, I could not respond right now.' }]);
      track('ai_request', { type: 'chat' });
      incrementAIRequests();
    } catch (err) {
      if (err.premium_required) {
        setShowPremium(true);
        setMessages(prev => prev.slice(0, -1));
      } else {
        setMessages(prev => [...prev, {
          role: 'ai',
          local: true,
          content: err.message || 'Sorry, I could not respond right now.',
        }]);
      }
    } finally {
      setChatLoading(false);
    }
  };

  // Ratings are stored so the server can adapt later coaching: coach-g reads
  // the user's recent ratings itself, so nothing here is sent along with a
  // coaching request. The UI stays optimistic. The thank-you shows at once and
  // a failed save is logged and otherwise ignored, because a rating is never
  // worth interrupting the user for.
  const saveRating = (requestType, rating) => {
    saveCoachFeedback(requestType, rating)
      .catch(err => console.warn('Coach feedback save failed:', err.message));
  };

  const ratePlan = (rating) => {
    setPlanRating(rating);
    saveRating('plan', rating);
  };

  const rateMessage = (idx, rating) => {
    setMessages(prev => prev.map((m, i) => i === idx ? { ...m, rated: rating } : m));
    saveRating('chat', rating);
  };

  const inputStyle = { backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' };

  return (
    <>
    <main className="min-h-screen pb-20 flex flex-col" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <ScreenTransition direction="forward">
        <ScreenHeader 
          title={COACH_NAME}
          subtitle="Your AI fitness coach"
          showBackButton={false}
          rightAction={!isPremium && (
            <div className="px-3 py-1.5 rounded-xl font-body text-xs font-medium"
              style={{ backgroundColor: atLimit ? 'rgba(239,68,68,0.15)' : 'var(--gf-bg-elevated)', color: atLimit ? 'var(--gf-error)' : 'var(--gf-text-secondary)' }}>
              {user.ai_requests_this_month} / {AI_LIMIT}
            </div>
          )}
        />
        
        {/* Medical disclaimer — always visible on the coaching surface */}
        <p className="px-5 pt-2 font-body text-[10px] leading-snug" style={{ color: 'var(--gf-text-secondary)' }}>
          <Stethoscope size={11} strokeWidth={2.2} className="inline-block align-[-1px] mr-0.5" aria-hidden="true" />
          {COACH_NAME} gives general fitness guidance only, not medical advice. Consult a
          professional before starting a new program.
        </p>

        {/* Tabs */}
        <div className="px-5 pt-2 pb-2">
          <div className="flex rounded-xl p-1" style={{ backgroundColor: 'var(--gf-bg-elevated)' }}>
            {[['plan', 'Plan', ClipboardList], ['nutrition', 'Nutrition', Salad], ['chat', 'Chat', MessageCircle]].map(([t, label, TabIcon]) => (
              <button key={t} type="button" onClick={() => setTab(t)} aria-pressed={tab === t}
                className="flex-1 py-2.5 rounded-lg font-body font-medium text-sm transition-all"
                style={{ backgroundColor: tab === t ? 'var(--gf-text-primary)' : 'transparent', color: tab === t ? 'var(--gf-bg-primary)' : 'var(--gf-text-secondary)' }}>
                <span className="flex items-center justify-center gap-1.5">
                  <TabIcon size={15} strokeWidth={2.2} aria-hidden="true" />
                  {label}
                </span>
              </button>
            ))}
          </div>
        </div>
      </ScreenTransition>

      {/* Plan Tab */}
      {tab === 'plan' && (
        <div className="flex-1 overflow-y-auto px-5 pt-5 pb-4 space-y-5">
          {/* Days */}
          <div>
            <label className="font-heading font-black text-base mb-3 block" style={{ color: 'var(--gf-text-primary)' }}>
              Days per week: <span style={{ color: 'var(--gf-gold-text)' }}>{days}</span>
            </label>
            <div className="flex items-center gap-4">
              <button onClick={() => setDays(d => Math.max(1, d - 1))} aria-label="One day fewer"
                className="w-10 h-10 rounded-xl font-heading font-black text-xl flex items-center justify-center"
                style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)' }}>−</button>
              <div className="flex-1 flex gap-1">
                {[1,2,3,4,5,6,7].map(d => (
                  <div key={d} className="flex-1 h-2 rounded-full transition-all"
                    style={{ backgroundColor: d <= days ? 'var(--gf-ember)' : 'var(--gf-border)' }} />
                ))}
              </div>
              <button onClick={() => setDays(d => Math.min(7, d + 1))} aria-label="One day more"
                className="w-10 h-10 rounded-xl font-heading font-black text-xl flex items-center justify-center"
                style={{ backgroundColor: 'var(--gf-bg-elevated)', color: 'var(--gf-text-primary)' }}>+</button>
            </div>
          </div>

          {/* Session Duration */}
          <div>
            <label className="font-heading font-black text-base mb-3 block" style={{ color: 'var(--gf-text-primary)' }}>Session Duration</label>
            <SelectTrigger 
              value={`${sessionDuration} min`}
              label="Select duration"
              onClick={() => setShowDurationSheet(true)}
            />
          </div>

          {/* Equipment */}
          <div>
            <label className="font-heading font-black text-base mb-3 block" style={{ color: 'var(--gf-text-primary)' }}>Equipment Available</label>
            <div className="flex flex-wrap gap-2">
              {EQUIPMENT_OPTIONS.map(e => (
                <button key={e} onClick={() => toggleEquipment(e)}
                  className="px-3 py-2 rounded-xl font-body text-sm font-medium transition-all"
                  style={{
                    backgroundColor: equipment.includes(e) ? 'rgba(255, 107, 0, 0.12)' : 'var(--gf-bg-elevated)',
                    color: equipment.includes(e) ? 'var(--gf-ember-text)' : 'var(--gf-text-secondary)',
                    border: `1px solid ${equipment.includes(e) ? 'var(--gf-ember)' : 'var(--gf-border)'}`,
                  }}>
                  {e}
                </button>
              ))}
            </div>
          </div>

          {/* Injuries */}
          <div>
            <label className="font-heading font-black text-base mb-3 block" style={{ color: 'var(--gf-text-primary)' }}>Injuries / Limitations</label>
            <input type="text" placeholder="e.g. bad knees, shoulder injury (optional)"
              value={injuries} onChange={e => setInjuries(e.target.value)}
              className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none transition-colors"
              style={{ 
                ...inputStyle,
                borderColor: injuries ? 'var(--gf-ember)' : 'var(--gf-border)'
              }} />
          </div>

          {/* Premium locked plans */}
          <div>
            <p className="font-body text-sm mb-2" style={{ color: 'var(--gf-text-secondary)' }}>Premium Plans</p>
            <div className="space-y-2">
              {/* Locked, and shown as locked by the lock badge and a dashed
                  edge. These cards used to be drawn at 60% opacity, which took
                  both labels to 2.3 to 3.2:1. */}
              {['Marathon Training', 'Competition Prep', 'Advanced Powerlifting'].map(plan => (
                <div key={plan} className="rounded-xl p-3 flex items-center justify-between"
                  style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px dashed var(--gf-border)' }}>
                  <span className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>{plan}</span>
                  <span className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium"
                    style={{ backgroundColor: 'rgba(244, 176, 68, 0.14)', color: 'var(--gf-gold-text)' }}>
                    <Lock size={12} aria-hidden="true" /> Premium
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Generate button */}
          <button onClick={handleGeneratePlan} disabled={planLoading}
            className={`w-full py-4 rounded-2xl font-heading font-black text-xl flex items-center justify-center gap-2 transition-all active:scale-95 ${atLimit ? '' : 'gf-cta'}`}
            style={{ ...(atLimit ? { backgroundColor: 'var(--gf-border)', color: 'var(--gf-text-primary)' } : {}), opacity: planLoading ? 0.7 : 1 }}>
            {planLoading ? (
              <><motion.span className="inline-flex" animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: 'linear' }}><Loader2 size={18} strokeWidth={2.4} aria-hidden="true" /></motion.span> Generating...</>
            ) : atLimit ? (<><Lock size={20} /> Limit Reached</>) : (<><Zap size={20} /> Generate Plan</>)}
          </button>

          {/* Plan result */}
          {planResult && (
            <motion.div className="rounded-2xl p-5" style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)' }}
              initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
              <CoachMarkdown text={planResult} />
              {planRateable && !planRating && (
                <div className="flex gap-2 mt-4 pt-4" style={{ borderTop: '1px solid var(--gf-border)' }}>
                  <p className="font-body text-xs mr-auto" style={{ color: 'var(--gf-text-secondary)' }}>Rate this plan:</p>
                  {[{ label: 'Too Easy', Icon: ThumbsUp, val: 'too_easy' }, { label: 'Just Right', Icon: Check, val: 'just_right' }, { label: 'Too Hard', Icon: ThumbsDown, val: 'too_hard' }].map(r => (
                    <button key={r.val} onClick={() => ratePlan(r.val)}
                      className="px-2 py-1 rounded-lg font-body text-xs transition-all active:scale-95"
                      style={{ backgroundColor: 'var(--gf-bg-surface)', color: 'var(--gf-text-secondary)', border: '1px solid var(--gf-border)' }}>
                      <span className="flex items-center gap-1">
                        <r.Icon size={12} strokeWidth={2.4} aria-hidden="true" />{r.label}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {planRating && (
                <p className="text-center text-sm mt-3 font-body" style={{ color: 'var(--gf-gold-text)' }}><Check size={12} strokeWidth={3} className="inline-block align-[-1px] mr-0.5" aria-hidden="true" />Thanks for your feedback!</p>
              )}
            </motion.div>
          )}
        </div>
      )}

      {/* Nutrition Tab */}
      {tab === 'nutrition' && (
        <NutritionTab
          user={user}
          atLimit={atLimit}
          onLimitHit={() => setShowPremium(true)}
          incrementAIRequests={incrementAIRequests}
        />
      )}

      {/* Chat Tab */}
      {tab === 'chat' && (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Quick prompts */}
          <div className="px-5 pt-3 pb-2 overflow-x-auto flex gap-2 no-scrollbar">
            {QUICK_PROMPTS.map(p => (
              <button key={p} onClick={() => handleChat(p)}
                className="flex-shrink-0 px-3 py-1.5 rounded-xl font-body text-xs font-medium whitespace-nowrap transition-all"
                style={{ backgroundColor: 'var(--gf-bg-surface)', color: 'var(--gf-text-primary)', border: '1px solid var(--gf-border)' }}>
                {p}
              </button>
            ))}
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto px-5 py-2 space-y-3">
            {messages.map((msg, i) => (
              <div key={i} className={`flex items-end gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                {msg.role !== 'user' && (
                  <CoachPup variant="face" size={30} decorative talking={i === talkingIdx}
                    pose={i === 0 ? 'wave' : 'idle'} className="mb-0.5 flex-shrink-0" />
                )}
                <div className="max-w-[85%]">
                  <div className={`px-4 py-3 rounded-2xl font-body text-sm leading-relaxed ${msg.role === 'user' ? 'gf-cta' : ''}`}
                    style={msg.role === 'user'
                      ? { borderRadius: '18px 18px 4px 18px' }
                      : {
                        backgroundColor: 'var(--gf-bg-surface)',
                        color: 'var(--gf-text-primary)',
                        border: '1px solid var(--gf-border)',
                        borderRadius: '18px 18px 18px 4px',
                      }}>
                    {msg.role === 'user' ? msg.content : <CoachMarkdown text={msg.content} />}
                  </div>
                  {msg.showRating && !msg.rated && (
                    <div className="flex gap-1 mt-1 justify-end">
                      {[{ label: 'Too easy', Icon: ThumbsUp, val: 'too_easy' }, { label: 'Just right', Icon: Check, val: 'just_right' }, { label: 'Too hard', Icon: ThumbsDown, val: 'too_hard' }].map(r => (
                        <button key={r.val} onClick={() => rateMessage(i, r.val)}
                          className="w-8 h-8 rounded-full text-sm flex items-center justify-center transition-all"
                          style={{ backgroundColor: 'var(--gf-bg-elevated)', border: '1px solid var(--gf-border)' }}>
                          <r.Icon size={14} strokeWidth={2.3} aria-label={r.label}
                            style={{ color: 'var(--gf-text-secondary)' }} />
                        </button>
                      ))}
                    </div>
                  )}
                  {msg.rated && (
                    <p className="text-xs text-right mt-1 font-body" style={{ color: 'var(--gf-text-secondary)' }}>Feedback saved</p>
                  )}
                </div>
              </div>
            ))}
            {chatLoading && (
              <div className="flex items-end gap-2 justify-start">
                {/* Eyes up while the reply is on its way: the face is thinking. */}
                <CoachPup variant="face" size={30} decorative pose="think" className="mb-0.5 flex-shrink-0" />
                <div className="px-4 py-3 rounded-2xl" style={{ backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' }}>
                  <div className="flex gap-1">
                    {[0, 0.2, 0.4].map((d, i) => (
                      <motion.div key={i} className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--gf-text-secondary)' }}
                        animate={{ opacity: [0.3, 1, 0.3] }} transition={{ repeat: Infinity, duration: 1, delay: d }} />
                    ))}
                  </div>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Input */}
          <div className="px-5 py-3 flex gap-2" style={{ borderTop: '1px solid var(--gf-border)', backgroundColor: 'var(--gf-bg-surface)' }}>
            <input value={chatInput} maxLength={500}
              onChange={e => setChatInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleChat()}
              placeholder={atLimit ? 'Upgrade to send more messages' : `Ask ${COACH_NAME} anything...`}
              disabled={atLimit}
              className="flex-1 px-4 py-3 rounded-xl font-body text-sm outline-none"
              style={{ ...inputStyle, opacity: atLimit ? 0.5 : 1 }} />
            <button onClick={() => handleChat()} disabled={!chatInput.trim() || atLimit}
              aria-label="Send message"
              className={`w-12 h-12 rounded-xl flex items-center justify-center transition-all active:scale-90 ${chatInput.trim() && !atLimit ? 'gf-cta' : ''}`}
              style={chatInput.trim() && !atLimit ? undefined : { backgroundColor: 'var(--gf-bg-elevated)' }}>
              <Send size={18} color={chatInput.trim() && !atLimit ? '#FFFFFF' : 'var(--gf-text-secondary)'} />
            </button>
          </div>
        </div>
      )}

      {showPremium && <PremiumModal onClose={() => setShowPremium(false)} />}

      <ActionSheet
        isOpen={showDurationSheet}
        onClose={() => setShowDurationSheet(false)}
        title="Session Duration"
        options={['20','30','45','60','90'].map(d => ({
          label: `${d} minutes`,
          selected: sessionDuration === d,
          onSelect: () => setSessionDuration(d)
        }))}
      />
    </main>
    <BottomNav />
    </>
  );
}