import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrisisRoomSnapshot } from '@shared/crisis/api';
import { useCrisisRoom } from '../src/lib/useCrisisRoom';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({
  api: { crisisView: vi.fn(), crisisCommand: vi.fn(), crisisInviteToken: vi.fn() },
}));

const room = (version: number) =>
  ({ view: { version, roomId: 'r1' }, timeline: [] }) as unknown as CrisisRoomSnapshot;
const ok = (version: number) =>
  ({ ok: true, data: { status: 'OK', room: room(version) } }) as never;
const POLL = 1000;

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  setVisibility('visible');
});
afterEach(() => {
  vi.useRealTimers();
});

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const tick = (ms = POLL) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe('useCrisisRoom polling', () => {
  it('polls with the known version while visible, and treats UNCHANGED as fresh', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(3));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    expect(result.current.state.kind).toBe('ready');
    vi.mocked(api.crisisView).mockResolvedValue({
      ok: true,
      data: { status: 'UNCHANGED' },
    } as never);
    await tick();
    expect(vi.mocked(api.crisisView).mock.calls.at(-1)![0]).toMatchObject({ knownVersion: 3 });
    expect(result.current.offline).toBe(false);
  });

  it('does not poll while the tab is hidden, and catches up when it becomes visible', async () => {
    vi.mocked(api.crisisView).mockResolvedValue(ok(1));
    renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    const before = vi.mocked(api.crisisView).mock.calls.length;
    act(() => setVisibility('hidden'));
    await tick(POLL * 5);
    expect(vi.mocked(api.crisisView).mock.calls.length).toBe(before);
    vi.mocked(api.crisisView).mockResolvedValue(ok(4));
    act(() => setVisibility('visible'));
    await flush();
    expect(vi.mocked(api.crisisView).mock.calls.length).toBe(before + 1);
  });

  it('keeps the last room on screen when offline, then recovers on the next good poll', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    vi.mocked(api.crisisView).mockResolvedValue({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'Could not reach the ScenarioForge backend.' },
    });
    await tick();
    expect(result.current.offline).toBe(true);
    expect(result.current.state.kind).toBe('ready');
    vi.mocked(api.crisisView).mockResolvedValue(ok(5));
    await tick();
    expect(result.current.offline).toBe(false);
    expect(result.current.state.kind === 'ready' && result.current.state.room.view.version).toBe(5);
  });

  it('shows an error, not a blank room, when the first load fails', async () => {
    vi.mocked(api.crisisView).mockResolvedValue({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'down' },
    });
    const { result } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    expect(result.current.state.kind).toBe('error');
  });

  it('stops polling after unmount', async () => {
    vi.mocked(api.crisisView).mockResolvedValue(ok(1));
    const { unmount } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    unmount();
    const n = vi.mocked(api.crisisView).mock.calls.length;
    await tick(POLL * 5);
    expect(vi.mocked(api.crisisView).mock.calls.length).toBe(n);
  });

  it('on a stale write it says so and re-reads the room instead of overwriting', async () => {
    vi.mocked(api.crisisView).mockResolvedValue(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    vi.mocked(api.crisisCommand).mockResolvedValue({
      ok: true,
      data: { status: 'REJECTED', reason: 'STALE_VERSION', message: 'stale', version: 2 },
    } as never);
    const before = vi.mocked(api.crisisView).mock.calls.length;
    await act(async () => void (await result.current.run({ type: 'start' })));
    await flush();
    expect(result.current.notice).toBeTruthy();
    expect(vi.mocked(api.crisisView).mock.calls.length).toBe(before + 1);
  });

  it('a slow poll that answers after a newer write never rolls the screen back', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    // The next poll is slow: it was read at version 2 and answers late.
    let late: (v: unknown) => void = () => undefined;
    vi.mocked(api.crisisView).mockImplementationOnce(() => new Promise((r) => (late = r)) as never);
    await tick();
    vi.mocked(api.crisisCommand).mockResolvedValue(ok(3));
    await act(async () => void (await result.current.run({ type: 'start' })));
    expect(result.current.state.kind === 'ready' && result.current.state.room.view.version).toBe(3);
    await act(async () => late(ok(2)));
    expect(result.current.state.kind === 'ready' && result.current.state.room.view.version).toBe(3);
    // The next write is made at version 3, not the stale 2.
    vi.mocked(api.crisisCommand).mockClear();
    vi.mocked(api.crisisCommand).mockResolvedValue(ok(4));
    await act(async () => void (await result.current.run({ type: 'close' })));
    expect(vi.mocked(api.crisisCommand).mock.calls[0]![0]).toMatchObject({ expectedVersion: 3 });
  });

  it('a write that succeeds but is answered after a newer poll still reports success', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    // The command is slow; someone else writes first and a poll shows version 4.
    let answer: (v: unknown) => void = () => undefined;
    vi.mocked(api.crisisCommand).mockImplementationOnce(
      () => new Promise((r) => (answer = r)) as never,
    );
    let outcome: boolean | null = null;
    await act(async () => {
      void result.current
        .run({ type: 'communicate', kind: 'status-update', text: 'hi' })
        .then((v) => (outcome = v));
    });
    vi.mocked(api.crisisView).mockResolvedValue(ok(4));
    await tick();
    await act(async () => answer(ok(3)));
    // Our message landed (version 3); the screen keeps the newer room.
    expect(outcome).toBe(true);
    expect(result.current.notice).toBeNull();
    expect(result.current.state.kind === 'ready' && result.current.state.room.view.version).toBe(4);
  });

  it('does not stack polls while one is still in flight', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(1));
    renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    vi.mocked(api.crisisView).mockReset();
    vi.mocked(api.crisisView).mockImplementation(() => new Promise(() => undefined) as never);
    await tick(POLL * 6);
    expect(vi.mocked(api.crisisView).mock.calls.length).toBe(1);
  });

  it('a storage blip while a room is open keeps the room and shows the offline note', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    vi.mocked(api.crisisView).mockResolvedValue({
      ok: true,
      data: {
        status: 'UNAVAILABLE',
        detail: 'Room storage could not be reached. Try again shortly.',
      },
    } as never);
    await tick();
    expect(result.current.state.kind).toBe('ready');
    expect(result.current.offline).toBe(true);
    // A write during the blip is refused in words, and the room stays.
    vi.mocked(api.crisisCommand).mockResolvedValue({
      ok: true,
      data: {
        status: 'UNAVAILABLE',
        detail: 'Room storage could not be reached. Try again shortly.',
      },
    } as never);
    await act(async () => void (await result.current.run({ type: 'start' })));
    expect(result.current.state.kind).toBe('ready');
    expect(result.current.notice).toMatch(/could not be reached/);
    vi.mocked(api.crisisView).mockResolvedValue(ok(2));
    await tick();
    expect(result.current.offline).toBe(false);
  });

  it('storage that is not enabled at the first load still shows the plain gate', async () => {
    vi.mocked(api.crisisView).mockResolvedValue({
      ok: true,
      data: { status: 'UNAVAILABLE', detail: 'Team rooms need storage that is not enabled here.' },
    } as never);
    const { result } = renderHook(() => useCrisisRoom('r1', POLL));
    await flush();
    expect(result.current.state.kind).toBe('gate');
  });
});

const TIMEOUT = 3000;
const never = () => new Promise(() => undefined) as never;

describe('useCrisisRoom: a call that never answers cannot wedge the screen', () => {
  it('a poll that never resolves times out, shows the offline note, and polling resumes', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL, TIMEOUT));
    await flush();
    vi.mocked(api.crisisView).mockImplementationOnce(never);
    await tick(POLL);
    expect(result.current.offline).toBe(false);
    await tick(TIMEOUT);
    expect(result.current.offline).toBe(true);
    expect(result.current.state.kind).toBe('ready');
    // The next tick polls again instead of waiting for the lost call.
    vi.mocked(api.crisisView).mockResolvedValue(ok(3));
    await tick(POLL);
    expect(result.current.offline).toBe(false);
    expect(result.current.state.kind === 'ready' && result.current.state.room.view.version).toBe(3);
  });

  it('a timed-out poll that answers much later cannot roll the screen back', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL, TIMEOUT));
    await flush();
    let late: (v: unknown) => void = () => undefined;
    vi.mocked(api.crisisView).mockImplementationOnce(() => new Promise((r) => (late = r)) as never);
    await tick(POLL + TIMEOUT);
    vi.mocked(api.crisisView).mockResolvedValue(ok(5));
    await tick(POLL);
    await act(async () => late(ok(3)));
    expect(result.current.state.kind === 'ready' && result.current.state.room.view.version).toBe(5);
  });

  it('a command that never answers frees the screen, says so, and re-reads the room', async () => {
    vi.mocked(api.crisisView).mockResolvedValue(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL, TIMEOUT));
    await flush();
    vi.mocked(api.crisisCommand).mockImplementationOnce(never);
    const reads = vi.mocked(api.crisisView).mock.calls.length;
    let outcome: boolean | null = null;
    await act(async () => {
      void result.current.run({ type: 'start' }).then((v) => (outcome = v));
    });
    expect(result.current.busy).toBe(true);
    await tick(TIMEOUT);
    expect(outcome).toBe(false);
    expect(result.current.busy).toBe(false);
    expect(result.current.notice).toMatch(/did not answer in time/i);
    expect(result.current.notice).toMatch(/may or may not/i);
    expect(vi.mocked(api.crisisView).mock.calls.length).toBeGreaterThan(reads);
  });

  it('an invite that never answers frees the screen too', async () => {
    vi.mocked(api.crisisView).mockResolvedValue(ok(2));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL, TIMEOUT));
    await flush();
    vi.mocked(api.crisisInviteToken).mockImplementationOnce(never);
    let invite: unknown = 'pending';
    await act(async () => {
      void result.current.invite('observer').then((v) => (invite = v));
    });
    await tick(TIMEOUT);
    expect(invite).toBeNull();
    expect(result.current.busy).toBe(false);
    expect(result.current.notice).toMatch(/did not answer in time/i);
  });

  it('a first load that never answers shows an error with a retry, not an endless skeleton', async () => {
    vi.mocked(api.crisisView).mockImplementation(never);
    const { result } = renderHook(() => useCrisisRoom('r1', POLL, TIMEOUT));
    await flush();
    expect(result.current.state.kind).toBe('loading');
    await tick(TIMEOUT);
    expect(result.current.state.kind).toBe('error');
    vi.mocked(api.crisisView).mockResolvedValue(ok(1));
    await act(async () => result.current.refresh());
    await flush();
    expect(result.current.state.kind).toBe('ready');
  });
});

describe('useCrisisRoom: server clock', () => {
  const withServer = (version: number, serverTime: string) =>
    ({
      ok: true,
      data: { status: 'OK', room: { ...room(version), serverTime } },
    }) as never;

  it('exposes how far the device clock is from the server clock', async () => {
    const ahead = new Date(Date.now() + 3 * 3_600_000).toISOString();
    vi.mocked(api.crisisView).mockResolvedValueOnce(withServer(1, ahead));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL, TIMEOUT));
    await flush();
    expect(Math.abs(result.current.clockSkewMs - 3 * 3_600_000)).toBeLessThan(5_000);
  });

  it('is zero when the server did not say what time it is', async () => {
    vi.mocked(api.crisisView).mockResolvedValueOnce(ok(1));
    const { result } = renderHook(() => useCrisisRoom('r1', POLL, TIMEOUT));
    await flush();
    expect(result.current.clockSkewMs).toBe(0);
  });
});
