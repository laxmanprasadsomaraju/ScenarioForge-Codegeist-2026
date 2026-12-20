import { useEffect, type ReactNode } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryStorage } from '@shared/agents/storage';
import type { ApiResult } from '@shared/api';
import { CRISIS_NOT_ENABLED } from '@shared/crisis/api';
import type { CrisisClientCommand, CrisisRoomSnapshot } from '@shared/crisis/api';
import type { CrisisRole } from '@shared/crisis/types';
import { crisisInvitePath, crisisRoomPath } from '@shared/links/crisisLink';
import { authBackupRetiredScenario } from '@shared/simulation/scenarios/authBackupRetired';
import { authBackupRetiredRemediation } from '@shared/simulation/scenarios/authBackupRetiredRemediation';
import { createCrisisResolvers } from '../../../src/crisis/resolvers';
import { CrisisRoomPage } from '../src/pages/CrisisRoom';
import { useRouter } from '../src/lib/router';
import { renderInApp } from './helpers';

// The real crisis resolvers over in-memory storage stand in for the backend,
// so every state below is one the server can actually produce.
const OWNER = 'acc-owner';
const ENG = 'acc-eng';
const OBS = 'acc-obs';
const INSTALL = 'install-1';

const env = vi.hoisted(() => ({
  me: 'acc-owner',
  storage: null as unknown,
  enabled: true,
  failInvites: false,
}));

let n = 0;
function makeResolvers() {
  return createCrisisResolvers({
    crisisStorage: () => (env.enabled ? (env.storage as InMemoryStorage) : null),
    historyStorage: () => null,
    trustedScenario: async () => ({
      ok: true,
      trusted: {
        scenario: authBackupRetiredScenario,
        remediation: authBackupRetiredRemediation,
        provenance: null,
      },
    }),
    random: (bytes) => `id${String(++n).padStart(6, '0')}`.padEnd(Math.ceil((bytes * 4) / 3), 'x'),
  });
}
let resolvers = makeResolvers();

const call =
  (fn: keyof ReturnType<typeof makeResolvers>) =>
  (payload?: object): Promise<ApiResult<unknown>> =>
    (resolvers[fn] as (q: object) => Promise<ApiResult<unknown>>)({
      payload,
      context: { accountId: env.me, installContext: INSTALL },
    });

vi.mock('../src/lib/api', () => ({
  api: {
    crisisStatus: (...a: [object?]) => call('crisisStatus')(...a),
    crisisMyRooms: (...a: [object?]) => call('crisisMyRooms')(...a),
    crisisOpenRoom: (p: object) => call('crisisOpenRoom')(p),
    crisisView: (p: object) => call('crisisView')(p),
    crisisCommand: (p: object) => call('crisisCommand')(p),
    crisisInviteToken: (p: object) =>
      env.failInvites
        ? Promise.resolve({
            ok: false,
            error: { code: 'UPSTREAM_ERROR', message: 'Room storage could not be reached.' },
          })
        : call('crisisInviteToken')(p),
    crisisSaveDebrief: (p: object) => call('crisisSaveDebrief')(p),
  },
}));

// Direct backend calls as another participant (a second browser).
async function as(accountId: string, fn: keyof ReturnType<typeof makeResolvers>, payload: object) {
  const r = await (resolvers[fn] as (q: object) => Promise<ApiResult<unknown>>)({
    payload,
    context: { accountId, installContext: INSTALL },
  });
  if (!r.ok) throw new Error('call failed');
  return r.data as { status: string; room: CrisisRoomSnapshot; invite?: { token: string } };
}

async function makeRoom(stage: 'lobby' | 'running' | 'debrief') {
  let r = await as(OWNER, 'crisisOpenRoom', {
    source: { kind: 'demo', scenarioId: authBackupRetiredScenario.id },
  });
  const roomId = r.room.view.roomId;
  const cmd = async (who: string, command: CrisisClientCommand) => {
    r = await as(who, 'crisisCommand', { roomId, expectedVersion: r.room.view.version, command });
    if (r.status !== 'OK') throw new Error(JSON.stringify(r));
  };
  const join = async (who: string, role: CrisisRole) => {
    const inv = await as(OWNER, 'crisisInviteToken', {
      roomId,
      expectedVersion: r.room.view.version,
      role,
    });
    r = await as(who, 'crisisCommand', {
      roomId,
      expectedVersion: 0,
      command: { type: 'join', token: inv.invite!.token },
    });
  };
  await join(ENG, 'engineering-responder');
  await join(OBS, 'observer');
  if (stage !== 'lobby') await cmd(OWNER, { type: 'start' });
  if (stage === 'debrief') {
    while (r.room.view.status === 'running') {
      const owner = await as(OWNER, 'crisisView', { roomId });
      r = owner;
      await cmd(OWNER, { type: 'commit-decision', decisionId: owner.room.view.options[0]!.id });
    }
  }
  return { roomId, version: () => r.room.view.version, cmd };
}

function At({ path, children }: { path: string; children: ReactNode }) {
  const { navigatePath, search } = useRouter();
  useEffect(() => navigatePath(path), [navigatePath, path]);
  return search ? <>{children}</> : null;
}

function renderAt(path: string, me = OWNER) {
  env.me = me;
  return renderInApp(
    <At path={path}>
      <CrisisRoomPage />
    </At>,
  );
}

beforeEach(() => {
  env.storage = new InMemoryStorage();
  env.enabled = true;
  env.failInvites = false;
  env.me = OWNER;
  resolvers = makeResolvers();
});

describe('Crisis room: availability and creation', () => {
  it('says plainly that storage is not enabled, and offers nothing operable', async () => {
    env.enabled = false;
    env.me = OWNER;
    renderInApp(<CrisisRoomPage />);
    expect(await screen.findByText(CRISIS_NOT_ENABLED)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open room' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rehearse solo instead' })).toBeInTheDocument();
  });

  it('opens a room from the demo scenario and shows each invite link once', async () => {
    const user = userEvent.setup();
    renderInApp(<CrisisRoomPage />);
    expect(await screen.findByRole('heading', { name: 'Open a team room' })).toBeInTheDocument();
    // No generated rehearsal is selected, so only the demo can be chosen.
    expect(screen.getByRole('radio', { name: /generated from a change/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Demo scenario/ })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'Observer' }));
    await user.click(screen.getByRole('button', { name: 'Open room' }));

    expect(await screen.findByRole('heading', { name: 'Participants' })).toBeInTheDocument();
    const links = within(screen.getByRole('list', { name: 'New invite links' }));
    expect(links.getAllByRole('textbox')).toHaveLength(3);
    expect(links.getAllByText(/Shown once/)).toHaveLength(3);
    expect((links.getAllByRole('textbox')[0] as HTMLInputElement).value).toMatch(
      /^\/crisis-room\?room=[\w-]+&invite=[\w-]{32,}$/,
    );
    expect(screen.getByText('Synthetic demo')).toBeInTheDocument();
    expect(screen.getByText('Updates every few seconds')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start exercise' })).toBeInTheDocument();
  });

  it('joins from an invite link, then drops the token from the URL', async () => {
    const user = userEvent.setup();
    const created = await as(OWNER, 'crisisOpenRoom', {
      source: { kind: 'demo', scenarioId: authBackupRetiredScenario.id },
    });
    const roomId = created.room.view.roomId;
    const inv = await as(OWNER, 'crisisInviteToken', {
      roomId,
      expectedVersion: 1,
      role: 'engineering-responder',
    });
    renderAt(crisisInvitePath(roomId, inv.invite!.token), ENG);
    await user.click(await screen.findByRole('button', { name: 'Join room' }));
    expect(await screen.findByRole('heading', { name: 'Waiting to start' })).toBeInTheDocument();
    expect(screen.getByText(/You are in as Engineering responder/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start exercise' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(inv.invite!.token);
  });

  it('refuses a reused invite with one plain message', async () => {
    const user = userEvent.setup();
    const created = await as(OWNER, 'crisisOpenRoom', {
      source: { kind: 'demo', scenarioId: authBackupRetiredScenario.id },
    });
    const roomId = created.room.view.roomId;
    const inv = await as(OWNER, 'crisisInviteToken', {
      roomId,
      expectedVersion: 1,
      role: 'observer',
    });
    await as(ENG, 'crisisCommand', {
      roomId,
      expectedVersion: 0,
      command: { type: 'join', token: inv.invite!.token },
    });
    renderAt(crisisInvitePath(roomId, inv.invite!.token), OBS);
    await user.click(await screen.findByRole('button', { name: 'Join room' }));
    expect(await screen.findByText(/This invite is not valid/)).toBeInTheDocument();
  });

  it('tells a non-participant they are not in the room', async () => {
    const { roomId } = await makeRoom('lobby');
    renderAt(crisisRoomPath(roomId), 'acc-stranger');
    expect(await screen.findByText('You are not in this room')).toBeInTheDocument();
  });
});

describe('Crisis room: running', () => {
  it('lets only the incident commander commit', async () => {
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), ENG);
    expect(await screen.findByRole('heading', { name: 'Propose a decision' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Commit a decision' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Adopt and commit/ })).not.toBeInTheDocument();
  });

  it('keeps observers read-only', async () => {
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OBS);
    expect(await screen.findByText(/You are observing/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Propose' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Commit a decision' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Post' })).not.toBeInTheDocument();
    expect(screen.getByText(/Your role reads messages but does not post/)).toBeInTheDocument();
  });

  it('names its lists and regions for assistive technology', async () => {
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), ENG);
    await screen.findByRole('heading', { name: 'Propose a decision' });
    for (const name of ['Incident timeline', 'Participants and roles', 'Objectives']) {
      expect(screen.getByRole('list', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('complementary', { name: /Objectives, messages/ })).toBeInTheDocument();
  });

  it('a responder proposes; the commander adopts the proposal', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('running');
    const view = renderAt(crisisRoomPath(roomId), ENG);
    const option = await screen.findAllByRole('radio');
    await user.click(option[0]!);
    await user.type(screen.getByRole('textbox', { name: 'Why (optional)' }), 'Check the tenant');
    await user.click(screen.getByRole('button', { name: 'Propose' }));
    expect(await screen.findByText('Check the tenant')).toBeInTheDocument();
    view.unmount();

    renderAt(crisisRoomPath(roomId), OWNER);
    expect(await screen.findByRole('heading', { name: 'Commit a decision' })).toBeInTheDocument();
    expect(screen.getByText(/from Participant 2, Engineering responder/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Adopt and commit' }));
    const log = within(screen.getByRole('region', { name: 'Shared timeline' }));
    await waitFor(() => expect(log.getByText(/\(adopted proposal\)/)).toBeInTheDocument());
  });

  it('explains a stale version and refreshes instead of overwriting', async () => {
    const user = userEvent.setup();
    const { roomId, version } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    const decisions = within(await screen.findByRole('list', { name: 'Your options' }));
    // Another participant writes first.
    await as(ENG, 'crisisCommand', {
      roomId,
      expectedVersion: version(),
      command: { type: 'communicate', kind: 'status-update', text: 'Paging the IdP team' },
    });
    await user.click(decisions.getAllByRole('button')[0]!);
    expect(await screen.findByText(/Someone else changed the room first/)).toBeInTheDocument();
    expect(await screen.findByText('Paging the IdP team')).toBeInTheDocument();
    // Nothing was committed by the refused click.
    expect(screen.queryByText(/^Committed/)).not.toBeInTheDocument();
  });

  it('announces new events once, after a refresh', async () => {
    const user = userEvent.setup();
    const { roomId, version } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OBS);
    await screen.findByText(/You are observing/);
    const live = () =>
      screen.getAllByRole('status').find((el) => el.className.includes('visually-hidden'))!;
    expect(live()).toHaveTextContent('');
    await as(ENG, 'crisisCommand', {
      roomId,
      expectedVersion: version(),
      command: { type: 'communicate', kind: 'status-update', text: 'Rollback started' },
    });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(live()).toHaveTextContent(/New in the room: Status update: Rollback started/),
    );
  });
});

describe('Crisis room: debrief', () => {
  it('shows who decided what and says plainly when history is not enabled', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('debrief');
    renderAt(crisisRoomPath(roomId), OWNER);
    expect(await screen.findByRole('heading', { name: 'Who decided what' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Contributions by role' })).toBeInTheDocument();
    expect(screen.getAllByText(/Committed by You/).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Save to history' }));
    expect(
      await screen.findByText('Not saved: history is not enabled in this environment.'),
    ).toBeInTheDocument();
  });

  it('participants other than the owner see the debrief without the save action', async () => {
    const { roomId } = await makeRoom('debrief');
    renderAt(crisisRoomPath(roomId), ENG);
    expect(await screen.findByRole('heading', { name: 'Who decided what' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save to history' })).not.toBeInTheDocument();
  });
});

describe('Crisis room: closing, expiry, focus and live regions', () => {
  afterEach(() => vi.useRealTimers());

  it('the owner can close a lobby room, after a second plain step that defaults to keeping it', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('lobby');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.click(await screen.findByRole('button', { name: 'Close room' }));
    const keep = screen.getByRole('button', { name: 'Keep it open' });
    expect(keep).toHaveFocus();
    expect(screen.getByText(/cannot be reopened/)).toBeInTheDocument();
    await user.click(keep);
    // Backing out puts focus back on the control that opened the question, not on the page.
    expect(screen.getByRole('button', { name: 'Close room' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Close room' }));
    await user.click(screen.getByRole('button', { name: 'Close room for everyone' }));
    expect(await screen.findByText('This room is closed')).toBeInTheDocument();
    // The control that had focus is gone; focus moves to the page heading, not to nowhere.
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Close room' })).not.toBeInTheDocument();
  });

  it('only the owner is offered Close room', async () => {
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), ENG);
    await screen.findByRole('heading', { name: 'Propose a decision' });
    expect(screen.queryByRole('button', { name: 'Close room' })).not.toBeInTheDocument();
  });

  it('moves focus to the new situation when the owner starts the exercise', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('lobby');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.click(await screen.findByRole('button', { name: 'Start exercise' }));
    await waitFor(() => expect(document.getElementById('crisis-situation')).toHaveFocus());
  });

  it('says a room has expired and turns its controls off; reading still works', async () => {
    const { roomId } = await makeRoom('running');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 9 * 3_600_000);
    renderAt(crisisRoomPath(roomId), OWNER);
    expect(await screen.findByText('This room has expired')).toBeInTheDocument();
    const decisions = within(screen.getByRole('list', { name: 'Your options' }));
    for (const b of decisions.getAllByRole('button')) expect(b).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Close room' })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Incident timeline' })).toBeInTheDocument();
  });

  it('does not announce invite housekeeping, which the timeline hides too', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('lobby');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.click(await screen.findByRole('button', { name: 'Create invite link' }));
    await screen.findByRole('list', { name: 'New invite links' });
    const live = screen
      .getAllByRole('status')
      .find((el) => el.className.includes('visually-hidden'))!;
    expect(live).toHaveTextContent('');
  });

  it('a refusal appears inside an alert region so it is announced', async () => {
    const user = userEvent.setup();
    const { roomId, version } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    const decisions = within(await screen.findByRole('list', { name: 'Your options' }));
    await as(ENG, 'crisisCommand', {
      roomId,
      expectedVersion: version(),
      command: { type: 'communicate', kind: 'status-update', text: 'Paging' },
    });
    await user.click(decisions.getAllByRole('button')[0]!);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Someone else changed the room first/);
  });
});

describe('Crisis room: hand over command', () => {
  const liveText = () =>
    screen
      .getAllByRole('status')
      .filter((el) => el.className.includes('visually-hidden'))
      .map((el) => el.textContent)
      .join(' ');

  it('is offered to the commander, with a plain second step that defaults to keeping command', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    const pick = await screen.findByRole('combobox', { name: 'Hand command to' });
    expect(
      within(pick)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      'Choose a person',
      'Participant 2, Engineering responder',
      'Participant 3, Observer',
    ]);
    expect(screen.getByRole('button', { name: 'Hand over command' })).toBeDisabled();
    await user.selectOptions(pick, 'Participant 2, Engineering responder');
    await user.click(screen.getByRole('button', { name: 'Hand over command' }));
    const group = screen.getByRole('group', { name: 'Confirm hand-over' });
    expect(group).toHaveTextContent(/Participant 2, Engineering responder/);
    expect(group).toHaveTextContent(/You become Engineering responder/);
    expect(screen.getByRole('button', { name: 'Keep command' })).toHaveFocus();
    // Nothing has been handed over yet.
    const before = await as(OWNER, 'crisisView', { roomId });
    expect(before.room.view.commander).toBe(before.room.view.viewer);
  });

  it('Escape backs out and focus returns to the control that opened the question', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Hand command to' }),
      'Participant 2, Engineering responder',
    );
    await user.click(screen.getByRole('button', { name: 'Hand over command' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Confirm hand-over' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hand over command' })).toHaveFocus();
  });

  it('confirming by keyboard hands command over, announces the role change and moves focus to it', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Hand command to' }),
      'Participant 2, Engineering responder',
    );
    await user.click(screen.getByRole('button', { name: 'Hand over command' }));
    // From "Keep command", shift+Tab reaches the confirming button.
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Confirm hand-over' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(liveText()).toMatch(/Your role is now Engineering responder/));
    expect(liveText()).toMatch(/Command handed off/);
    await waitFor(() => expect(document.getElementById('crisis-role')).toHaveFocus());
    expect(document.getElementById('crisis-role')).toHaveTextContent(/Engineering responder/);
    // The old commander can no longer commit; the new one can.
    expect(screen.queryByRole('heading', { name: 'Commit a decision' })).not.toBeInTheDocument();
    const eng = await as(ENG, 'crisisView', { roomId });
    expect(eng.room.view.can.commit).toBe(true);
    expect(eng.room.view.role).toBe('incident-commander');
  });

  it('the room owner keeps the control after handing command away', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Hand command to' }),
      'Participant 2, Engineering responder',
    );
    await user.click(screen.getByRole('button', { name: 'Hand over command' }));
    await user.click(screen.getByRole('button', { name: 'Confirm hand-over' }));
    await waitFor(() => expect(liveText()).toMatch(/Command handed off/));
    const pick = await screen.findByRole('combobox', { name: 'Hand command to' });
    // The owner is no longer in command, so the plain words say who gives it up.
    await user.selectOptions(pick, within(pick).getAllByRole('option')[1]!);
    await user.click(screen.getByRole('button', { name: 'Hand over command' }));
    expect(screen.getByRole('group', { name: 'Confirm hand-over' })).toHaveTextContent(
      /Participant 2, Incident commander/,
    );
  });

  it('is not offered to a responder or an observer who is not the owner', async () => {
    const { roomId } = await makeRoom('running');
    const eng = renderAt(crisisRoomPath(roomId), ENG);
    await screen.findByRole('heading', { name: 'Propose a decision' });
    expect(screen.queryByRole('combobox', { name: 'Hand command to' })).not.toBeInTheDocument();
    eng.unmount();
    renderAt(crisisRoomPath(roomId), OBS);
    await screen.findByText(/You are observing/);
    expect(screen.queryByRole('combobox', { name: 'Hand command to' })).not.toBeInTheDocument();
  });

  it('a stale hand-over is refused in words and the question closes', async () => {
    const user = userEvent.setup();
    const { roomId, version } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Hand command to' }),
      'Participant 2, Engineering responder',
    );
    await user.click(screen.getByRole('button', { name: 'Hand over command' }));
    await as(ENG, 'crisisCommand', {
      roomId,
      expectedVersion: version(),
      command: { type: 'communicate', kind: 'status-update', text: 'Paging' },
    });
    await user.click(screen.getByRole('button', { name: 'Confirm hand-over' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Someone else changed the room/);
    expect(screen.queryByRole('group', { name: 'Confirm hand-over' })).not.toBeInTheDocument();
    const after = await as(OWNER, 'crisisView', { roomId });
    expect(after.room.view.role).toBe('incident-commander');
  });

  it('if the chosen person leaves while the question is open, the question closes and the picker works again', async () => {
    const user = userEvent.setup();
    const { roomId, version } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Hand command to' }),
      'Participant 2, Engineering responder',
    );
    await user.click(screen.getByRole('button', { name: 'Hand over command' }));
    expect(screen.getByRole('group', { name: 'Confirm hand-over' })).toBeInTheDocument();
    await as(ENG, 'crisisCommand', {
      roomId,
      expectedVersion: version(),
      command: { type: 'leave' },
    });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Confirm hand-over' })).not.toBeInTheDocument(),
    );
    // Not stuck: the picker is usable, and the other person needs a fresh second step.
    const pick = screen.getByRole('combobox', { name: 'Hand command to' });
    expect(pick).toBeEnabled();
    await user.selectOptions(pick, 'Participant 3, Observer');
    expect(screen.queryByRole('group', { name: 'Confirm hand-over' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hand over command' })).toBeEnabled();
  });

  it('is available in the lobby', async () => {
    const { roomId } = await makeRoom('lobby');
    renderAt(crisisRoomPath(roomId), OWNER);
    expect(await screen.findByRole('combobox', { name: 'Hand command to' })).toBeInTheDocument();
  });

  it('marks who is in command and who is you, by seat, never by account', async () => {
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), ENG);
    const people = within(await screen.findByRole('list', { name: 'Participants and roles' }));
    const items = people.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Participant 1');
    expect(items[0]).toHaveTextContent('In command');
    expect(items[1]).toHaveTextContent('You');
    expect(items[1]).toHaveTextContent('Engineering responder');
    expect(document.body.textContent).not.toMatch(/acc-owner|acc-eng|acc-obs/);
  });
});

describe('Crisis room: debrief close takes the same second step', () => {
  it('Close room in the debrief asks first, defaults to keeping the room, and then closes', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('debrief');
    renderAt(crisisRoomPath(roomId), OWNER);
    await user.click(await screen.findByRole('button', { name: 'Close room' }));
    expect(screen.getByText(/cannot be reopened/)).toBeInTheDocument();
    const keep = screen.getByRole('button', { name: 'Keep it open' });
    expect(keep).toHaveFocus();
    // Nothing was closed by the first click.
    expect((await as(OWNER, 'crisisView', { roomId })).room.view.status).toBe('debrief');
    await user.click(keep);
    expect(screen.getByRole('button', { name: 'Close room' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Close room' }));
    await user.click(screen.getByRole('button', { name: 'Close room for everyone' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close room' })).toBeNull());
    expect((await as(OWNER, 'crisisView', { roomId })).room.view.status).toBe('closed');
  });
});

describe('Crisis room: expiry is judged by the server clock', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a device clock far ahead does not show a live room as expired', async () => {
    const { roomId } = await makeRoom('running');
    const real = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(real + 12 * 3_600_000);
    renderAt(crisisRoomPath(roomId), OWNER);
    const decisions = within(await screen.findByRole('list', { name: 'Your options' }));
    expect(screen.queryByText('This room has expired')).not.toBeInTheDocument();
    for (const b of decisions.getAllByRole('button')) expect(b).toBeEnabled();
  });
});

describe('Crisis room: modelled consequences and decision trail', () => {
  it('before any commit, says so plainly and shows objective progress', async () => {
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    expect(await screen.findByText(/No decision committed yet/)).toBeInTheDocument();
    expect(screen.getByText(/0 of \d+ met/)).toBeInTheDocument();
    expect(screen.getByText(/Decisions appear here/)).toBeInTheDocument();
  });

  it('a commit shows what happened, labelled modelled, with the trail on the simulated clock', async () => {
    const user = userEvent.setup();
    const { roomId } = await makeRoom('running');
    renderAt(crisisRoomPath(roomId), OWNER);
    const options = within(await screen.findByRole('list', { name: 'Your options' }));
    const first =
      authBackupRetiredScenario.steps[authBackupRetiredScenario.startStepId]!.decisions[0]!;
    await user.click(options.getAllByRole('button')[0]!);
    const what = await screen.findByRole('region', { name: `What happened: ${first.label}` });
    expect(within(what).getByText('Modelled result, not observed')).toBeInTheDocument();
    expect(within(what).getByText(first.consequence.narrative)).toBeInTheDocument();
    expect(within(what).getByText(`T+0 to T+${first.consequence.minutes} min`)).toBeInTheDocument();
    const trail = within(screen.getByRole('list', { name: 'Decisions taken' }));
    expect(trail.getByText('T+0')).toBeInTheDocument();
    expect(trail.getByText(first.label)).toBeInTheDocument();
    expect(trail.getByText(/Committed by You\./)).toBeInTheDocument();
  });

  it('other participants see the same consequence by seat, never by account', async () => {
    const { roomId, cmd } = await makeRoom('running');
    const first =
      authBackupRetiredScenario.steps[authBackupRetiredScenario.startStepId]!.decisions[0]!;
    await cmd(OWNER, { type: 'commit-decision', decisionId: first.id });
    const { container } = renderAt(crisisRoomPath(roomId), OBS);
    expect(
      await screen.findByRole('region', { name: `What happened: ${first.label}` }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Committed by Participant 1\./)).toBeInTheDocument();
    for (const id of [OWNER, ENG, OBS]) expect(container.innerHTML).not.toContain(id);
    // Observers have no evidence, so no evidence disclosure.
    expect(screen.queryByText(/Why, from the evidence/)).not.toBeInTheDocument();
  });

  it('evidence behind a consequence opens; synthetic sources say there is nothing to open', async () => {
    const user = userEvent.setup();
    const { roomId, cmd } = await makeRoom('running');
    const d = authBackupRetiredScenario.steps[
      authBackupRetiredScenario.startStepId
    ]!.decisions.find((x) => x.consequence.evidenceIds.length)!;
    await cmd(OWNER, { type: 'commit-decision', decisionId: d.id });
    renderAt(crisisRoomPath(roomId), OWNER);
    const summary = await screen.findByText(/Why, from the evidence/);
    await user.click(summary);
    const details = summary.closest('details')!;
    expect(details.open).toBe(true);
    expect(
      within(details).getAllByText('Synthetic demo source; there is nothing to open.').length,
    ).toBeGreaterThan(0);
    expect(within(details).queryByRole('button', { name: /^Open / })).not.toBeInTheDocument();
  });

  it('a failed commit (storage unavailable) keeps the room and the trail on screen', async () => {
    const user = userEvent.setup();
    const { roomId, cmd } = await makeRoom('running');
    const first =
      authBackupRetiredScenario.steps[authBackupRetiredScenario.startStepId]!.decisions[0]!;
    await cmd(OWNER, { type: 'commit-decision', decisionId: first.id });
    renderAt(crisisRoomPath(roomId), OWNER);
    const options = within(await screen.findByRole('list', { name: 'Your options' }));
    env.enabled = false;
    await user.click(options.getAllByRole('button')[0]!);
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Decisions taken' })).toBeInTheDocument(),
    );
    expect(
      within(screen.getByRole('list', { name: 'Decisions taken' })).getAllByRole('listitem'),
    ).toHaveLength(1);
    expect(screen.getByRole('list', { name: 'Your options' })).toBeInTheDocument();
    env.enabled = true;
  });
});

describe('Crisis room: evidence links back to the source', () => {
  it('a live source on this site offers to open it; one without a link says so', async () => {
    const { CrisisEvidenceList } = await import('../src/components/crisis/Consequences');
    renderInApp(
      <CrisisEvidenceList
        items={[
          { id: 'e1', origin: 'live', kind: 'jira-issue', title: 'OPS-12', url: '/browse/OPS-12' },
          { id: 'e2', origin: 'live', kind: 'jsm-service', title: 'Auth service' },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Open OPS-12 in Jira' })).toBeInTheDocument();
    expect(screen.getByText('No link was returned for this source.')).toBeInTheDocument();
  });
});

describe('Crisis room: your open rooms and creation feedback', () => {
  it('lists only your own open rooms, with a seat count, and returns you to one', async () => {
    const user = userEvent.setup();
    const mine = await as(OWNER, 'crisisOpenRoom', {
      source: { kind: 'demo', scenarioId: authBackupRetiredScenario.id },
    });
    await as(ENG, 'crisisOpenRoom', {
      source: { kind: 'demo', scenarioId: authBackupRetiredScenario.id },
    });
    renderInApp(<CrisisRoomPage />);
    const section = await screen.findByRole('region', { name: 'Your open rooms' });
    const items = within(section).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(/In the lobby, 1 person seated/);
    expect(within(items[0]!).getByText('Synthetic demo')).toBeInTheDocument();
    expect(section.textContent).not.toContain(OWNER);
    await user.click(within(section).getByRole('button', { name: /Return to room/ }));
    expect(await screen.findByRole('heading', { name: 'Participants' })).toBeInTheDocument();
    // Back in the room you own (the only room you opened).
    expect(screen.getByText(/and the room owner/)).toBeInTheDocument();
    expect(mine.room.isOwner).toBe(true);
  });

  it('shows no list when you have no open room, and the form still works', async () => {
    renderInApp(<CrisisRoomPage />);
    expect(await screen.findByRole('heading', { name: 'Open a team room' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Your open rooms' })).not.toBeInTheDocument();
  });

  it('offers a way to Readiness checks when no generated rehearsal is selected', async () => {
    renderInApp(<CrisisRoomPage />);
    expect(
      await screen.findByRole('button', { name: 'Go to Readiness checks' }),
    ).toBeInTheDocument();
  });

  it('says in the lobby when invite links could not be created, instead of skipping them silently', async () => {
    const user = userEvent.setup();
    env.failInvites = true;
    renderInApp(<CrisisRoomPage />);
    await user.click(await screen.findByRole('button', { name: 'Open room' }));
    expect(await screen.findByRole('heading', { name: 'Participants' })).toBeInTheDocument();
    expect(screen.getByText('Some invite links were not created')).toBeInTheDocument();
    expect(screen.getByText(/2 invite links you asked for were not created/)).toBeInTheDocument();
  });

  it('shows no invite warning when every link was created', async () => {
    const user = userEvent.setup();
    renderInApp(<CrisisRoomPage />);
    await user.click(await screen.findByRole('button', { name: 'Open room' }));
    expect(await screen.findByRole('heading', { name: 'Participants' })).toBeInTheDocument();
    expect(screen.queryByText('Some invite links were not created')).not.toBeInTheDocument();
  });
});
