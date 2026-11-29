import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Check, Clock, Mail, Send, UserMinus, UserPlus, X } from 'lucide-react';
import { callRpc } from '@/api/supabase';
import { friendEmailSchema, FRIEND_EMAIL_MAX_LENGTH, validate } from '@/lib/validation';
import { pluralize } from '@/lib/plural';

// The one sentence shown after every invite that reaches the server. It is
// the same whether or not the address belongs to an account, on purpose: a
// different sentence for "sent" and "no such user" would let anyone test
// which email addresses are registered. Do not add a second variant.
export const INVITE_SENT_MESSAGE =
  'If that email belongs to a GameFit account, they will see your invite.';

// The database refuses in a few fixed phrases (see invite_friend in the
// friends migration). Each one depends only on what this player typed or on
// their own invites, so wording them tells them nothing about anyone else.
const INVITE_ERRORS = {
  'daily invite limit reached': 'You have used all 20 invites for today. Try again tomorrow.',
  'too many pending invites': 'You have 20 invites waiting for an answer. Cancel one to send another.',
  'invalid email': 'Enter a valid email address, like name@example.com',
};

const card = { backgroundColor: 'var(--gf-bg-surface)', border: '1px solid var(--gf-border)' };
const quietButton = {
  backgroundColor: 'var(--gf-bg-elevated)',
  border: '1px solid var(--gf-border)',
  color: 'var(--gf-text-primary)',
};
const buttonCls =
  'min-h-[44px] px-3 rounded-xl font-body font-semibold text-sm flex items-center justify-center gap-1.5 transition-all active:scale-95 disabled:opacity-50';

function SectionTitle({ children, count }) {
  return (
    <h2 className="font-heading font-extrabold text-base mb-2 flex items-baseline gap-2"
      style={{ color: 'var(--gf-text-primary)' }}>
      {children}
      {count != null && (
        <span className="font-mono text-xs font-medium tabular-nums" style={{ color: 'var(--gf-text-secondary)' }}>
          {count}
        </span>
      )}
    </h2>
  );
}

/**
 * Everything on the Friends tab except the ranking itself, which the
 * Leaderboard page passes in as `children` so it sits between the invites
 * (above) and the lists the player manages (below).
 *
 * All reads and writes are database functions that take the player from the
 * session. This component never sends a user id of its own, and never learns
 * whether an address it invited is registered.
 *
 * @param {object[]} friends   board entries other than the player
 * @param {string}   ownEmail  the signed-in player's address, to catch a self-invite early
 * @param {number}   refreshKey bump to reload the invite lists (pull to refresh)
 * @param {Function} onChanged called when the set of friends changed
 */
export default function FriendsPanel({ friends, ownEmail, refreshKey, onChanged, children }) {
  const emailId = useId();
  const hintId = useId();
  const errorId = useId();
  const inputRef = useRef(null);

  const [email, setEmail] = useState('');
  const [formError, setFormError] = useState('');
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);

  const [invites, setInvites] = useState({ incoming: [], outgoing: [] });
  const [listError, setListError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);

  const loadInvites = useCallback(async () => {
    try {
      const res = await callRpc('get_friend_invites');
      setInvites({ incoming: res?.incoming || [], outgoing: res?.outgoing || [] });
      setListError('');
    } catch {
      setListError('Could not load your invites. Pull down to retry.');
    }
  }, []);

  useEffect(() => { loadInvites(); }, [loadInvites, refreshKey]);

  const handleInvite = async (e) => {
    e.preventDefault();
    if (sending) return;
    setSent(false);

    const checked = validate(friendEmailSchema, email);
    if (!checked.ok) {
      setFormError(checked.message);
      inputRef.current?.focus();
      return;
    }
    // The player's own address is theirs to know, so this can be said plainly.
    if (ownEmail && checked.data === ownEmail.trim().toLowerCase()) {
      setFormError('That is your own email address.');
      inputRef.current?.focus();
      return;
    }

    setFormError('');
    setSending(true);
    try {
      await callRpc('invite_friend', { p_email: checked.data });
      setEmail('');
      setSent(true);
      await loadInvites();
    } catch (err) {
      setFormError(INVITE_ERRORS[err.message] || 'Could not send the invite. Please try again.');
    } finally {
      setSending(false);
    }
  };

  // One action at a time: `busyId` disables every row button while a call is
  // in flight, so a double tap cannot accept and decline the same invite.
  const run = async (id, fn) => {
    if (busyId) return;
    setBusyId(id);
    setListError('');
    try {
      await fn();
    } catch {
      setListError('That did not go through. Please try again.');
    } finally {
      setBusyId(null);
    }
  };

  const respond = (invite, accept) => run(invite.id, async () => {
    await callRpc('respond_to_friend_invite', { p_invite_id: invite.id, p_accept: accept });
    await loadInvites();
    if (accept) await onChanged?.();
  });

  const cancel = (invite) => run(invite.id, async () => {
    await callRpc('cancel_friend_invite', { p_invite_id: invite.id });
    await loadInvites();
  });

  const remove = (friend) => run(friend.user_id, async () => {
    await callRpc('remove_friend', { p_friend_id: friend.user_id });
    setConfirmRemove(null);
    await onChanged?.();
  });

  return (
    <div className="px-5 pt-5 space-y-5">
      {/* Invite by email */}
      <section className="rounded-2xl p-4" style={card} aria-labelledby={`${emailId}-title`}>
        <h2 id={`${emailId}-title`} className="font-heading font-extrabold text-base flex items-center gap-2"
          style={{ color: 'var(--gf-text-primary)' }}>
          <UserPlus size={18} aria-hidden="true" style={{ color: 'var(--gf-ember-text)' }} />
          Invite a friend
        </h2>
        <p id={hintId} className="font-body text-xs mt-1 mb-3" style={{ color: 'var(--gf-text-secondary)' }}>
          Use the email address they signed up to GameFit with. Nothing is shared until they accept.
        </p>
        <form onSubmit={handleInvite} noValidate className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <label htmlFor={emailId} className="sr-only">Friend&apos;s email address</label>
            <Mail size={16} aria-hidden="true" className="absolute left-3 top-3.5"
              style={{ color: 'var(--gf-text-secondary)' }} />
            <input
              ref={inputRef}
              id={emailId}
              type="email"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={FRIEND_EMAIL_MAX_LENGTH}
              placeholder="friend@example.com"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setFormError(''); setSent(false); }}
              aria-invalid={formError ? 'true' : undefined}
              aria-describedby={formError ? `${hintId} ${errorId}` : hintId}
              className="w-full min-h-[44px] pl-9 pr-4 py-3 rounded-xl font-body text-sm outline-none transition-all focus-visible:ring-2 focus-visible:ring-[var(--gf-ember)]"
              style={{
                backgroundColor: 'var(--gf-bg-elevated)',
                color: 'var(--gf-text-primary)',
                border: `1px solid ${formError ? 'var(--gf-error)' : 'var(--gf-border)'}`,
              }}
            />
          </div>
          <button type="submit" disabled={sending} className={`${buttonCls} gf-cta px-4`}>
            <Send size={15} aria-hidden="true" />
            {sending ? 'Sending' : 'Send invite'}
          </button>
        </form>
        {formError && (
          <p id={errorId} role="alert" className="font-body text-sm mt-2" style={{ color: 'var(--gf-error)' }}>
            {formError}
          </p>
        )}
        {/* Always in the DOM so a screen reader announces the text when it
            arrives; a live region that mounts already filled is often skipped. */}
        <p role="status" className={sent ? 'font-body text-sm mt-2 flex items-start gap-1.5' : 'sr-only'}
          style={{ color: 'var(--gf-text-primary)' }}>
          {sent && <Check size={16} aria-hidden="true" className="mt-0.5 shrink-0" style={{ color: 'var(--gf-success)' }} />}
          {sent ? INVITE_SENT_MESSAGE : ''}
        </p>
      </section>

      {listError && (
        <p role="alert" className="font-body text-sm" style={{ color: 'var(--gf-error)' }}>{listError}</p>
      )}

      {/* Invites waiting for this player's answer */}
      {invites.incoming.length > 0 && (
        <section aria-label="Invites for you">
          <SectionTitle count={invites.incoming.length}>Invites for you</SectionTitle>
          <ul className="space-y-2">
            {invites.incoming.map((invite) => (
              <li key={invite.id} className="rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3" style={card}>
                <p className="flex-1 min-w-[8rem] font-body text-sm" style={{ color: 'var(--gf-text-primary)' }}>
                  <span className="font-semibold">{invite.display_name}</span>{' '}
                  <span style={{ color: 'var(--gf-text-secondary)' }}>wants to compare XP with you</span>
                </p>
                <div className="flex gap-2">
                  <button type="button" disabled={!!busyId} onClick={() => respond(invite, true)}
                    aria-label={`Accept the invite from ${invite.display_name}`}
                    className={`${buttonCls} gf-cta`}>
                    <Check size={15} aria-hidden="true" />Accept
                  </button>
                  <button type="button" disabled={!!busyId} onClick={() => respond(invite, false)}
                    aria-label={`Decline the invite from ${invite.display_name}`}
                    className={buttonCls} style={quietButton}>
                    <X size={15} aria-hidden="true" />Decline
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* The ranking, supplied by the page */}
      {children}

      {/* Friends, each removable */}
      {friends.length > 0 && (
        <section aria-label="Your friends">
          <SectionTitle count={friends.length}>Your friends</SectionTitle>
          <ul className="space-y-2">
            {friends.map((friend) => {
              const asking = confirmRemove === friend.user_id;
              return (
                <li key={friend.user_id} className="rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3" style={card}>
                  <p className="flex-1 min-w-[8rem] font-body text-sm font-semibold truncate"
                    style={{ color: 'var(--gf-text-primary)' }}>
                    {asking ? `Remove ${friend.display_name}?` : friend.display_name}
                  </p>
                  {asking ? (
                    <div className="flex gap-2">
                      <button type="button" disabled={!!busyId} onClick={() => remove(friend)}
                        aria-label={`Yes, remove ${friend.display_name} from your friends`}
                        className={buttonCls}
                        // A filled error button: as text on the elevated ground
                        // the dark theme's coral was 4.3:1 (axe, 29 November 2026).
                        style={{ backgroundColor: 'var(--gf-error)', color: 'var(--gf-on-error)', border: '1px solid var(--gf-error)' }}>
                        <UserMinus size={15} aria-hidden="true" />Remove
                      </button>
                      <button type="button" disabled={!!busyId} onClick={() => setConfirmRemove(null)}
                        aria-label={`Keep ${friend.display_name} as a friend`}
                        className={buttonCls} style={quietButton}>
                        Keep
                      </button>
                    </div>
                  ) : (
                    <button type="button" disabled={!!busyId} onClick={() => setConfirmRemove(friend.user_id)}
                      aria-label={`Remove ${friend.display_name} from your friends`}
                      className={buttonCls} style={quietButton}>
                      <UserMinus size={15} aria-hidden="true" />Remove
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="font-body text-xs mt-2" style={{ color: 'var(--gf-text-secondary)' }}>
            Removing a friend takes you off each other&apos;s board. They are not notified.
          </p>
        </section>
      )}

      {/* Invites this player sent. Every row reads "Waiting", whatever
          happened to it on the other side: see INVITE_SENT_MESSAGE. */}
      {invites.outgoing.length > 0 && (
        <section aria-label="Invites you sent">
          <SectionTitle count={invites.outgoing.length}>Invites you sent</SectionTitle>
          <ul className="space-y-2">
            {invites.outgoing.map((invite) => (
              <li key={invite.id} className="rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3" style={card}>
                <div className="flex-1 min-w-[8rem]">
                  <p className="font-body text-sm font-semibold break-all" style={{ color: 'var(--gf-text-primary)' }}>
                    {invite.email}
                  </p>
                  <p className="font-body text-xs flex items-center gap-1 mt-0.5" style={{ color: 'var(--gf-text-secondary)' }}>
                    <Clock size={12} aria-hidden="true" />Waiting
                  </p>
                </div>
                <button type="button" disabled={!!busyId} onClick={() => cancel(invite)}
                  aria-label={`Cancel the invite to ${invite.email}`}
                  className={buttonCls} style={quietButton}>
                  <X size={15} aria-hidden="true" />Cancel
                </button>
              </li>
            ))}
          </ul>
          <p className="font-body text-xs mt-2" style={{ color: 'var(--gf-text-secondary)' }}>
            {pluralize(invites.outgoing.length, 'invite')} waiting. An invite lapses after 30 days.
          </p>
        </section>
      )}
    </div>
  );
}
