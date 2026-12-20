import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CommunicationKind, CrisisRole, RoleView, TimelineEntry } from '@shared/crisis/types';
import { ROLE_NAME } from '@shared/crisis/timeline';
import { Button } from '../Button';
import { StatusBadge } from '../Badge';
import { formatRelative } from '../../lib/format';

export { ROLE_NAME };

/**
 * People are shown by role and join order, never by account id: the app has
 * no permission to look up names, and ids are not for display.
 */
export function namer(view: Pick<RoleView, 'participants' | 'viewer'>) {
  const index = new Map(view.participants.map((p, i) => [p.participantId, i + 1]));
  return (participantId: string) =>
    participantId === view.viewer ? 'You' : `Participant ${index.get(participantId) ?? '?'}`;
}

/** "Participant 2, Engineering responder": a seat by join order and role, never an account. */
export function seatLabeller(view: Pick<RoleView, 'participants' | 'viewer'>) {
  const name = namer(view);
  const roles = new Map(view.participants.map((p) => [p.participantId, p.role]));
  return (participantId: string) => {
    const role = roles.get(participantId);
    return role ? `${name(participantId)}, ${ROLE_NAME[role]}` : name(participantId);
  };
}

export const KIND_LABEL: Record<CommunicationKind, string> = {
  'status-update': 'Status update',
  'stakeholder-notice': 'Stakeholder notice',
};

/** Polling status, a manual refresh, and the offline note. Never says "live". */
export function SyncLine({
  updatedAt,
  offline,
  onRefresh,
}: {
  updatedAt: number | null;
  offline: boolean;
  onRefresh: () => void;
}) {
  return (
    <span className="crisis-sync">
      <span role="status">
        {offline ? (
          <StatusBadge tone="warning">Connection lost, retrying</StatusBadge>
        ) : (
          <span className="crisis-sync-note">Updates every few seconds</span>
        )}
      </span>
      {updatedAt ? (
        <span className="crisis-sync-time">
          Checked {formatRelative(new Date(updatedAt).toISOString())}
        </span>
      ) : null}
      <Button spacing="compact" onClick={onRefresh}>
        Refresh
      </Button>
    </span>
  );
}

const HOUSEKEEPING = new Set<TimelineEntry['type']>(['invite-issued', 'invite-revoked']);

/**
 * Announces events that arrived since the last poll, once each. The first
 * load is not announced: it is the page, not news.
 */
export function NewEventsAnnouncer({
  timeline,
  role,
}: {
  timeline: TimelineEntry[];
  /** The viewer's own role; a change is announced even when the events say nothing about "you". */
  role?: CrisisRole;
}) {
  // What was on screen last time, kept in state so the comparison happens while rendering.
  const [seen, setSeen] = useState<{
    last: number;
    role: CrisisRole | null;
    message: string;
  } | null>(null);
  const last = timeline.at(-1)?.seq ?? 0;
  const nowRole = role ?? null;
  if (seen === null || seen.last !== last || seen.role !== nowRole) {
    const parts: string[] = [];
    if (seen !== null) {
      if (seen.role !== null && nowRole !== null && nowRole !== seen.role) {
        parts.push(`Your role is now ${ROLE_NAME[nowRole]}.`);
      }
      if (last > seen.last) {
        // Invite housekeeping is not news for the room (the timeline hides it too).
        const fresh = timeline.filter((e) => e.seq > seen.last && !HOUSEKEEPING.has(e.type));
        if (fresh.length) {
          parts.push(
            fresh.length === 1
              ? `New in the room: ${fresh[0]!.summary}`
              : `${fresh.length} new events. Latest: ${fresh.at(-1)!.summary}`,
          );
        }
      }
    }
    setSeen({
      last,
      role: nowRole,
      message: parts.length ? parts.join(' ') : (seen?.message ?? ''),
    });
  }
  return (
    <div className="visually-hidden" role="status" aria-live="polite">
      {seen?.message ?? ''}
    </div>
  );
}

export function ParticipantList({ view, isOwnerOf }: { view: RoleView; isOwnerOf: string | null }) {
  const name = namer(view);
  return (
    <ul className="crisis-people" aria-label="Participants and roles">
      {view.participants.map((p) => (
        <li key={p.participantId} className={p.active ? undefined : 'crisis-person-left'}>
          <span className="crisis-person-name">{name(p.participantId)}</span>
          <span className="crisis-person-role">{ROLE_NAME[p.role]}</span>
          <span className="crisis-person-tags">
            {p.participantId === view.commander && p.active ? (
              <StatusBadge tone="info">In command</StatusBadge>
            ) : null}
            {p.participantId === isOwnerOf ? <StatusBadge tone="info">Owner</StatusBadge> : null}
            {p.active ? null : <StatusBadge tone="unknown">Left</StatusBadge>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Timeline({ entries, view }: { entries: TimelineEntry[]; view: RoleView }) {
  const name = namer(view);
  // Room housekeeping (invites) stays out of the shared exercise log.
  const shown = entries.filter((e) => !HOUSEKEEPING.has(e.type));
  return (
    <ol className="crisis-timeline" aria-label="Incident timeline">
      {shown.map((e) => (
        <li key={e.seq} className={`crisis-event crisis-event-${e.type}`}>
          <span className="crisis-event-time num">
            {e.atMinute === null ? 'Lobby' : `T+${e.atMinute}`}
          </span>
          <span className="crisis-event-body">
            <span className="crisis-event-who">
              {name(e.actor)}
              {e.role ? `, ${ROLE_NAME[e.role]}` : ''}
            </span>
            <span>{e.summary}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function Communications({
  view,
  busy,
  onPost,
}: {
  view: RoleView;
  busy: boolean;
  onPost: (kind: CommunicationKind, text: string) => Promise<boolean>;
}) {
  const name = namer(view);
  const kinds = view.can.communicate;
  const [kind, setKind] = useState<CommunicationKind>(kinds[0] ?? 'status-update');
  const [text, setText] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    if (await onPost(kinds.includes(kind) ? kind : kinds[0]!, text.trim())) setText('');
  };
  return (
    <div className="crisis-comms">
      {view.communications.length ? (
        <ol className="crisis-comms-list" aria-label="Messages">
          {view.communications.map((c) => (
            <li key={c.seq}>
              <span className="crisis-comms-meta">
                <span className="num">T+{c.atMinute}</span> {KIND_LABEL[c.kind]} from{' '}
                {name(c.actor)}, {ROLE_NAME[c.role]}
              </span>
              <p>{c.text}</p>
            </li>
          ))}
        </ol>
      ) : (
        <p className="region-body">No messages yet.</p>
      )}
      {kinds.length ? (
        <form className="crisis-form" onSubmit={submit}>
          {kinds.length > 1 ? (
            <label className="field">
              <span className="field-label">Message type</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as CommunicationKind)}>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="field">
            <span className="field-label">
              {kinds.length > 1 ? 'Message' : `${KIND_LABEL[kinds[0]!]}`}
            </span>
            <textarea
              value={text}
              maxLength={1000}
              rows={2}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <div>
            <Button type="submit" isDisabled={busy || !text.trim()}>
              Post
            </Button>
          </div>
        </form>
      ) : (
        <p className="region-body">Your role reads messages but does not post.</p>
      )}
    </div>
  );
}

export const ROLE_CHOICES: CrisisRole[] = [
  'engineering-responder',
  'security-responder',
  'communications-lead',
  'observer',
];

/**
 * True once `expiresAt` has passed on the SERVER clock; re-checked every 15
 * seconds so an open tab notices. `skewMs` is server time minus device time
 * from the last answer, so a device clock that is hours out neither shows a
 * live room as expired nor hides an expired one. The server stays
 * authoritative: it refuses every write past expiry whatever this says.
 */
export function useExpired(expiresAt: string, skewMs = 0): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);
  return Date.parse(expiresAt) <= now + skewMs;
}

/**
 * Owner-only way to end a room. Closing is permanent for everyone, so it takes
 * a second, plainly worded step, and focus lands on the safe choice. Escape
 * backs out. `inline` is the same two steps without a section of its own, for
 * the debrief's "Keep the record" row.
 */
export function CloseRoom({
  busy,
  onClose,
  inline = false,
}: {
  busy: boolean;
  onClose: () => void;
  inline?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    // The control that was focused is replaced each way: follow the person.
    if (asking) keep.current?.focus();
    else if (asked.current) opener.current?.focus();
    asked.current = asking;
  }, [asking]);
  const question = (
    <div
      role="group"
      aria-label="Confirm closing the room"
      className="crisis-confirm"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setAsking(false);
      }}
    >
      <p className="region-body">
        Close this room for everyone? The exercise stops, nobody can add to it, and it cannot be
        reopened.
      </p>
      <div className="crisis-save-row">
        <Button variant="danger" isDisabled={busy} onClick={onClose}>
          Close room for everyone
        </Button>
        <Button ref={keep} onClick={() => setAsking(false)}>
          Keep it open
        </Button>
      </div>
    </div>
  );
  const opening = (
    <Button ref={opener} isDisabled={busy} onClick={() => setAsking(true)}>
      Close room
    </Button>
  );
  if (inline) return asking ? question : opening;
  return (
    <section className="region crisis-close" aria-labelledby="crisis-close-title">
      <h2 id="crisis-close-title" className="section-title">
        End the room
      </h2>
      {asking ? (
        question
      ) : (
        <>
          <p className="region-body">Only the owner can close a room.</p>
          <div>{opening}</div>
        </>
      )}
    </section>
  );
}
