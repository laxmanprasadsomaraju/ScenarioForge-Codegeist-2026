import { useEffect, useRef, useState } from 'react';
import type { CrisisRoomSnapshot } from '@shared/crisis/api';
import { CRISIS_PATH, crisisRoomPath, parseCrisisLink } from '@shared/links/crisisLink';
import { OriginBadge, StatusBadge } from '../components/Badge';
import { PageHeader } from '../components/PageHeader';
import { ErrorPanel, Notice, SkeletonRows } from '../components/States';
import { Lobby } from '../components/crisis/Lobby';
import { Running } from '../components/crisis/Running';
import { JoinRoom, StartRoom, Unavailable } from '../components/crisis/StartRoom';
import { TeamDebrief } from '../components/crisis/TeamDebrief';
import {
  CloseRoom,
  NewEventsAnnouncer,
  ROLE_NAME,
  SyncLine,
  useExpired,
} from '../components/crisis/parts';
import { useRouter } from '../lib/router';
import { useCrisisRoom, type CrisisRoomHandle, type IssuedInvite } from '../lib/useCrisisRoom';
import '../styles/screens/crisis.css';

const HELP = { guide: 'crisis', label: 'Help for the Crisis room' } as const;
const LEAD = 'A shared rehearsal: one clock, one incident commander, everyone in a role.';

/** Crisis room: start or join a team room, then lobby, running exercise and debrief. */
export function CrisisRoomPage() {
  const { search, navigatePath } = useRouter();
  const link = parseCrisisLink(search);
  // Invite tokens issued in this tab, shown once in the lobby.
  const [issued, setIssued] = useState<{
    roomId: string;
    invites: IssuedInvite[];
    missed: number;
  }>({ roomId: '', invites: [], missed: 0 });

  if (link.kind === 'room') {
    return (
      <RoomScreen
        key={link.roomId}
        roomId={link.roomId}
        issued={issued.roomId === link.roomId ? issued.invites : []}
        missedInvites={issued.roomId === link.roomId ? issued.missed : 0}
        onIssued={(invite) =>
          setIssued((prev) => ({
            roomId: link.roomId,
            invites: [...(prev.roomId === link.roomId ? prev.invites : []), invite],
            missed: prev.roomId === link.roomId ? prev.missed : 0,
          }))
        }
      />
    );
  }

  return (
    <>
      <PageHeader title="Crisis room" lead={LEAD} help={HELP} />
      {link.kind === 'rejected' ? (
        <Notice tone="warning" title="This room link was not opened">
          <p>{link.reason}</p>
        </Notice>
      ) : null}
      {link.kind === 'invite' ? (
        <JoinRoom
          roomId={link.roomId}
          token={link.token}
          // The token leaves the URL as soon as it is used.
          onJoined={() => navigatePath(crisisRoomPath(link.roomId))}
          onCancel={() => navigatePath(CRISIS_PATH)}
        />
      ) : (
        <StartRoom
          onCreated={(roomId, invites, missedInvites) => {
            setIssued({ roomId, invites, missed: missedInvites });
            navigatePath(crisisRoomPath(roomId));
          }}
        />
      )}
    </>
  );
}

const STATUS_LABEL = {
  lobby: 'In the lobby',
  running: 'Exercise running',
  debrief: 'Debrief',
  closed: 'Closed',
} as const;

/** Where focus goes when the room moves on to a new phase (the old controls are gone). */
const PHASE_FOCUS: Record<string, string> = {
  running: '#crisis-situation',
  debrief: '#debrief-result',
  closed: 'h1',
};

function useFocusOnPhase(status: string | null) {
  const previous = useRef<string | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = status;
    const target = status ? PHASE_FOCUS[status] : undefined;
    if (before === null || before === status || !target) return;
    const el = document.querySelector<HTMLElement>(target);
    if (!el) return;
    el.setAttribute('tabindex', '-1');
    el.focus();
  }, [status]);
}

function RoomScreen({
  roomId,
  issued,
  missedInvites,
  onIssued,
}: {
  roomId: string;
  issued: IssuedInvite[];
  missedInvites: number;
  onIssued: (invite: IssuedInvite) => void;
}) {
  const handle = useCrisisRoom(roomId);
  const { navigatePath } = useRouter();
  const { state } = handle;

  if (state.kind !== 'ready') {
    return (
      <>
        <PageHeader title="Crisis room" lead={LEAD} help={HELP} />
        {state.kind === 'loading' ? <SkeletonRows rows={4} label="Opening the room" /> : null}
        {state.kind === 'gate' ? <Unavailable detail={state.detail} /> : null}
        {state.kind === 'error' ? (
          <ErrorPanel error={state.error} onRetry={handle.refresh} />
        ) : null}
        {state.kind === 'denied' ? (
          <Notice
            tone="warning"
            title="You are not in this room"
            action={{ label: 'Open a new room', onClick: () => navigatePath(CRISIS_PATH) }}
          >
            <p>{state.message}</p>
          </Notice>
        ) : null}
      </>
    );
  }
  return (
    <ReadyRoom
      room={state.room}
      handle={handle}
      issued={issued}
      missedInvites={missedInvites}
      onIssued={onIssued}
    />
  );
}

function ReadyRoom({
  room,
  handle,
  issued,
  missedInvites,
  onIssued,
}: {
  room: CrisisRoomSnapshot;
  handle: CrisisRoomHandle;
  issued: IssuedInvite[];
  missedInvites: number;
  onIssued: (invite: IssuedInvite) => void;
}) {
  const { view } = room;
  useFocusOnPhase(view.status);
  const expired = useExpired(room.expiresAt, handle.clockSkewMs) && view.status !== 'closed';
  // After a hand-over the control the person used may be gone; focus the role they now hold.
  const [handedOff, setHandedOff] = useState(0);
  useEffect(() => {
    if (handedOff > 0) document.getElementById('crisis-role')?.focus();
  }, [handedOff]);
  const onHandedOff = () => setHandedOff((n) => n + 1);
  // Past its expiry the server refuses every change, so the controls say so
  // up front instead of waiting for a refusal.
  const live: CrisisRoomHandle = expired ? { ...handle, busy: true } : handle;
  const closable =
    room.isOwner && !expired && (view.status === 'lobby' || view.status === 'running');
  return (
    <>
      <PageHeader
        title={room.scenarioTitle}
        lead={`Crisis room. You are ${ROLE_NAME[view.role]}${room.isOwner ? ' and the room owner' : ''}.`}
        aside={
          <span className="crisis-header-badges">
            <StatusBadge tone={view.status === 'running' ? 'info' : 'unknown'}>
              {STATUS_LABEL[view.status]}
            </StatusBadge>
            {room.synthetic ? <OriginBadge origin="synthetic">Synthetic demo</OriginBadge> : null}
          </span>
        }
        help={HELP}
      />
      <NewEventsAnnouncer timeline={room.timeline} role={view.role} />
      <div className="rehearsal-bar crisis-bar">
        {view.status === 'running' || view.status === 'debrief' ? (
          <span className="clock">
            <span className="clock-label">Simulated time</span>
            <span className="clock-value num">T+{view.elapsedMinutes} min</span>
          </span>
        ) : null}
        <span className="crisis-bar-role" id="crisis-role" tabIndex={-1}>
          Your role <strong>{ROLE_NAME[view.role]}</strong>
        </span>
        <SyncLine
          updatedAt={handle.updatedAt}
          offline={handle.offline}
          onRefresh={handle.refresh}
        />
      </div>
      {expired ? (
        <Notice tone="warning" title="This room has expired">
          <p>
            It can still be read
            {room.isOwner && room.debrief !== null ? ', and the owner can save the debrief' : ''},
            but nothing more can be added.
          </p>
        </Notice>
      ) : null}
      {/* Always present so a refusal is announced when it appears. */}
      <div role="alert">
        {handle.notice ? (
          <Notice
            tone="warning"
            title="Not done"
            action={{ label: 'Dismiss', onClick: handle.dismissNotice }}
          >
            <p>{handle.notice}</p>
          </Notice>
        ) : null}
      </div>
      {view.status === 'lobby' && room.isOwner && missedInvites > 0 ? (
        <Notice tone="warning" title="Some invite links were not created">
          <p>
            {missedInvites === 1
              ? 'One invite link you asked for was not created.'
              : `${missedInvites} invite links you asked for were not created.`}{' '}
            Create them below; nothing else about the room is affected.
          </p>
        </Notice>
      ) : null}
      {view.status === 'lobby' ? (
        <Lobby
          room={room}
          handle={live}
          issued={issued}
          onIssued={onIssued}
          onHandedOff={onHandedOff}
        />
      ) : view.status === 'running' ? (
        <Running room={room} handle={live} onHandedOff={onHandedOff} />
      ) : room.debrief ? (
        <TeamDebrief room={room} handle={live} />
      ) : (
        <Notice tone="information" title="This room is closed">
          <p>It was closed before the exercise finished, so there is no debrief.</p>
        </Notice>
      )}
      {closable ? (
        <CloseRoom busy={handle.busy} onClose={() => void handle.run({ type: 'close' })} />
      ) : null}
    </>
  );
}
