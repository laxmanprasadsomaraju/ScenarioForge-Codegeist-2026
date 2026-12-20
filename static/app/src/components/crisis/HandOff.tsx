import { useEffect, useId, useRef, useState } from 'react';
import type { CrisisRoomSnapshot } from '@shared/crisis/api';
import { Button } from '../Button';
import type { CrisisRoomHandle } from '../../lib/useCrisisRoom';
import { ROLE_NAME, namer, seatLabeller } from './parts';

/**
 * Hand over command (the incident commander, or the room owner, who can also
 * take command back). People are named by seat, "Participant 2, Engineering
 * responder", never by account. Handing over is a second, plainly worded step
 * that defaults to keeping things as they are; the outgoing commander takes
 * the incoming one's former role, which the words say before anything happens.
 */
export function HandOffCommand({
  room,
  handle,
  onHandedOff,
}: {
  room: CrisisRoomSnapshot;
  handle: CrisisRoomHandle;
  /** Called after a successful hand-over, so the screen can move focus to the new role. */
  onHandedOff: () => void;
}) {
  const { view } = room;
  const name = namer(view);
  const seat = seatLabeller(view);
  const id = useId();
  const [target, setTarget] = useState('');
  const [asking, setAsking] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  const skipRestore = useRef(false);

  useEffect(() => {
    // The control that was focused is replaced each way: follow the person.
    if (asking) keep.current?.focus();
    else if (asked.current && !skipRestore.current) opener.current?.focus();
    skipRestore.current = false;
    asked.current = asking;
  }, [asking]);

  const holdsCommand = view.viewer === view.commander;
  if (!holdsCommand && !room.isOwner) return null;
  const candidates = view.participants.filter(
    (p) => p.active && p.participantId !== view.commander,
  );
  if (candidates.length === 0) return null;
  const chosen = candidates.find((p) => p.participantId === target);
  // The person asked about left, or took command, while the question was open:
  // the question is void, and the picker must not stay locked behind it.
  if (asking && !chosen) setAsking(false);

  const confirm = async () => {
    if (!chosen) return;
    const ok = await handle.run({
      type: 'hand-off-command',
      toParticipantId: chosen.participantId,
    });
    // Whatever happened, the question is answered; a refusal is read in the alert region.
    skipRestore.current = ok;
    setAsking(false);
    if (ok) {
      setTarget('');
      onHandedOff();
    }
  };

  const takingBack = chosen?.participantId === view.viewer;
  const outgoing = holdsCommand ? 'You become' : `${seat(view.commander)} becomes`;

  return (
    <div className="crisis-handoff">
      <h3 className="crisis-subtitle" id={`${id}-title`}>
        Hand over command
      </h3>
      <p className="region-body">
        Only the incident commander commits decisions. Hand command to someone else when
        responsibility changes; whoever holds it now takes their seat.
      </p>
      <label className="field">
        <span className="field-label">Hand command to</span>
        <select
          value={chosen ? chosen.participantId : ''}
          disabled={handle.busy || asking}
          onChange={(e) => setTarget(e.target.value)}
        >
          <option value="">Choose a person</option>
          {candidates.map((p) => (
            <option key={p.participantId} value={p.participantId}>
              {seat(p.participantId)}
            </option>
          ))}
        </select>
      </label>
      {asking && chosen ? (
        <div
          role="group"
          aria-label="Confirm hand-over"
          className="crisis-confirm"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAsking(false);
          }}
        >
          <p className="region-body">
            {takingBack
              ? 'Take command yourself?'
              : `Hand command to ${seat(chosen.participantId)}?`}{' '}
            {takingBack ? 'You become' : `${name(chosen.participantId)} becomes`} Incident commander
            and can commit decisions. {outgoing} {ROLE_NAME[chosen.role]}. The hand-over is recorded
            in the timeline for everyone.
          </p>
          <div className="crisis-save-row">
            <Button variant="primary" isDisabled={handle.busy} onClick={() => void confirm()}>
              Confirm hand-over
            </Button>
            <Button ref={keep} onClick={() => setAsking(false)}>
              Keep command
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button ref={opener} isDisabled={handle.busy || !chosen} onClick={() => setAsking(true)}>
            Hand over command
          </Button>
        </div>
      )}
    </div>
  );
}
