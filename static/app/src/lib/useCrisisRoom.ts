import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError } from '@shared/api';
import type {
  CrisisClientCommand,
  CrisisRoomResponse,
  CrisisRoomSnapshot,
} from '@shared/crisis/api';
import { CRISIS_POLL_MS, CRISIS_REJECT_TEXT } from '@shared/crisis/api';
import type { CrisisRole } from '@shared/crisis/types';
import { api } from './api';

/** A token issued in this tab. It is shown once and never fetched again. */
export interface IssuedInvite {
  inviteId: string;
  role: CrisisRole;
  expiresAt: string;
  token: string;
}

/**
 * How long one call may stay unanswered before the screen stops waiting. A
 * bridge call that never settles would otherwise hold the poller (or the busy
 * flag) forever.
 */
export const CRISIS_CALL_TIMEOUT_MS = 15_000;

const TIMED_OUT: unique symbol = Symbol('timed out');

/**
 * Resolves with TIMED_OUT if `work` has not settled within `ms`, or if it
 * throws (the api wrapper already turns bridge failures into results, so a
 * throw here is a bug or a dead bridge: treated as no answer). A late answer
 * is dropped.
 */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve) => {
    const id = window.setTimeout(() => resolve(TIMED_OUT), ms);
    work.then(
      (value) => {
        window.clearTimeout(id);
        resolve(value);
      },
      () => {
        window.clearTimeout(id);
        resolve(TIMED_OUT);
      },
    );
  });
}

/** Server clock minus device clock; 0 when the server sent no (or an unreadable) time. */
function skewOf(serverTime: string | undefined): number {
  const server = serverTime ? Date.parse(serverTime) : Number.NaN;
  return Number.isNaN(server) ? 0 : server - Date.now();
}

export const NO_ANSWER_TEXT =
  'The room did not answer in time. The change may or may not have gone through; the room is being read again, so check it before trying again.';

export type RoomState =
  | { kind: 'loading' }
  | { kind: 'ready'; room: CrisisRoomSnapshot }
  /** Storage or identity is missing here: say so plainly, no room is shown. */
  | { kind: 'gate'; detail: string }
  | { kind: 'denied'; message: string }
  | { kind: 'error'; error: ApiError };

export interface CrisisRoomHandle {
  state: RoomState;
  /** Set when the last poll failed while a room was shown; the room stays on screen. */
  offline: boolean;
  updatedAt: number | null;
  /**
   * Server clock minus device clock, in ms, from the last answer (0 when the
   * server did not say). Add it to Date.now() to judge expiry.
   */
  clockSkewMs: number;
  busy: boolean;
  /** A refused action, in words. Cleared by the next successful action. */
  notice: string | null;
  refresh: () => void;
  run: (command: CrisisClientCommand) => Promise<boolean>;
  invite: (role: CrisisRole) => Promise<IssuedInvite | null>;
  dismissNotice: () => void;
}

/**
 * One room, kept fresh by polling crisisView every few seconds while the tab
 * is visible. There is no realtime channel. Each answer is the server's
 * rebuild of the stored log, so reconnecting after a gap is just the next
 * successful poll.
 */
export function useCrisisRoom(
  roomId: string,
  pollMs = CRISIS_POLL_MS,
  callTimeoutMs = CRISIS_CALL_TIMEOUT_MS,
): CrisisRoomHandle {
  const [state, setState] = useState<RoomState>({ kind: 'loading' });
  const [offline, setOffline] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [clockSkewMs, setClockSkewMs] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const version = useRef<number | null>(null);
  const alive = useRef(true);
  const polling = useRef(false);

  const accept = useCallback((response: CrisisRoomResponse): boolean => {
    if (!alive.current) return false;
    switch (response.status) {
      case 'OK':
        // A slow answer to an older read must never roll the screen back. It is
        // still a success (a write that landed before a newer poll): the screen
        // just keeps the newer room.
        if (version.current !== null && response.room.view.version < version.current) return true;
        version.current = response.room.view.version;
        setState({ kind: 'ready', room: response.room });
        setClockSkewMs(skewOf(response.room.serverTime));
        setOffline(false);
        setUpdatedAt(Date.now());
        return true;
      case 'UNAVAILABLE':
      case 'IDENTITY_UNAVAILABLE':
        // A storage blip while a room is open is the same as being offline:
        // keep the room on screen. Only a room that never loaded shows the gate.
        if (version.current !== null) {
          setOffline(true);
          return false;
        }
        setState({ kind: 'gate', detail: response.detail });
        return false;
      case 'REJECTED':
        if (response.reason === 'NOT_PARTICIPANT' || response.reason === 'ROOM_INVALID') {
          version.current = null;
          setState({ kind: 'denied', message: response.message });
        }
        return false;
    }
  }, []);

  const load = useCallback(
    async (full: boolean) => {
      // One background poll at a time; a slow answer must not queue up more.
      if (!full && polling.current) return;
      const known = full ? undefined : (version.current ?? undefined);
      if (!full) polling.current = true;
      let result;
      try {
        result = await withTimeout(
          api.crisisView({
            roomId,
            ...(known !== undefined ? { knownVersion: known } : {}),
          }),
          callTimeoutMs,
        );
      } finally {
        if (!full) polling.current = false;
      }
      if (!alive.current) return;
      if (result === TIMED_OUT) {
        if (version.current !== null) setOffline(true);
        else {
          setState({
            kind: 'error',
            error: { code: 'UPSTREAM_ERROR', message: 'The room did not answer in time.' },
          });
        }
        return;
      }
      if (!result.ok) {
        // Keep the last good room on screen; the next poll reconnects.
        if (version.current !== null) setOffline(true);
        else setState({ kind: 'error', error: result.error });
        return;
      }
      if (result.data.status === 'UNCHANGED') {
        setOffline(false);
        setUpdatedAt(Date.now());
        return;
      }
      accept(result.data);
    },
    [roomId, accept, callTimeoutMs],
  );

  const refresh = useCallback(() => void load(true), [load]);

  useEffect(() => {
    // The screen is keyed by room id, so a new room starts from fresh state.
    alive.current = true;
    void Promise.resolve().then(() => load(true));
    return () => {
      alive.current = false;
    };
  }, [load]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void load(false);
    };
    const id = window.setInterval(tick, pollMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load, pollMs]);

  const refused = useCallback(
    (response: CrisisRoomResponse) => {
      if (response.status === 'UNAVAILABLE' || response.status === 'IDENTITY_UNAVAILABLE') {
        setNotice(response.detail);
        return;
      }
      if (response.status !== 'REJECTED') return;
      if (response.reason === 'STALE_VERSION') {
        setNotice(CRISIS_REJECT_TEXT.STALE_VERSION);
        void load(true);
      } else {
        setNotice(response.message);
      }
    },
    [load],
  );

  const run = useCallback(
    async (command: CrisisClientCommand) => {
      setBusy(true);
      try {
        const result = await withTimeout(
          api.crisisCommand({
            roomId,
            expectedVersion: version.current ?? 1,
            command,
          }),
          callTimeoutMs,
        );
        if (result === TIMED_OUT) {
          // The write may have landed: say so, and read the room again.
          if (alive.current) {
            setNotice(NO_ANSWER_TEXT);
            void load(true);
          }
          return false;
        }
        if (!result.ok) {
          setNotice(result.error.message);
          return false;
        }
        if (accept(result.data)) {
          setNotice(null);
          return true;
        }
        refused(result.data);
        return false;
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [roomId, accept, refused, callTimeoutMs, load],
  );

  const invite = useCallback(
    async (role: CrisisRole) => {
      setBusy(true);
      try {
        const result = await withTimeout(
          api.crisisInviteToken({
            roomId,
            expectedVersion: version.current ?? 1,
            role,
          }),
          callTimeoutMs,
        );
        if (result === TIMED_OUT) {
          if (alive.current) {
            setNotice(NO_ANSWER_TEXT);
            void load(true);
          }
          return null;
        }
        if (!result.ok) {
          setNotice(result.error.message);
          return null;
        }
        const data = result.data;
        if (data.status === 'OK') {
          accept({ status: 'OK', room: data.room });
          setNotice(null);
          return data.invite;
        }
        if (data.status !== 'REJECTED') accept(data);
        refused(data);
        return null;
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [roomId, accept, refused, callTimeoutMs, load],
  );

  return {
    state,
    offline,
    updatedAt,
    clockSkewMs,
    busy,
    notice,
    refresh,
    run,
    invite,
    dismissNotice: () => setNotice(null),
  };
}
