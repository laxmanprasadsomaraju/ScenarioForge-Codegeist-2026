import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import type { PrepareRemediationRequest } from '../shared/api';
import {
  buildDuplicateJql,
  FIXED_ISSUE_TYPES,
  hasHiddenText,
  MAX_DESCRIPTION_LENGTH,
  REMEDIATION_LABEL,
  validateDraft,
  type WorkItemDraft,
} from '../shared/remediation';
import {
  approvalRecordKey,
  approveRemediation,
  handleApproveRemediation,
} from '../src/remediation/approvals';
import {
  createRemediationWorkItem,
  handleCreateRemediationWorkItem,
  LOCK_EXPIRY_MS,
  remediationRecordKey,
} from '../src/remediation/create';
import { createJiraWriteGateway } from '../src/remediation/writeGateway';
import { prepareRemediationRequest } from '../src/remediation/prepare';
import {
  parseApproveRemediationRequest,
  parseCreateRemediationWorkItemRequest,
  parsePrepareRemediationRequest,
} from '../src/remediation/validation';
import { ForgeEntityStorage } from '../src/ai/forgeStorage';
import { fakeStore } from './helpers/fakeKvs';
import {
  AT,
  created,
  creates,
  INPUT,
  ME,
  respond,
  setup,
  SOMEONE_ELSE,
} from './helpers/remediationHarness';

/**
 * Lane 4 hardening of the human-approved remediation workflow. Everything here
 * runs against fakes: no Jira, no Confluence, no network, no real storage.
 */

afterEach(() => vi.restoreAllMocks());

const HIDDEN = {
  'zero width space': 'a​b',
  'zero width non-joiner': 'a‌b',
  'left-to-right mark': 'a‎b',
  'right-to-left override': 'Update ‮knil‬ step',
  'left-to-right isolate': 'a⁦b⁩',
  'word joiner': 'a⁠b',
  'byte order mark': '﻿a',
  'line separator': 'a b',
  'paragraph separator': 'a b',
  'next line': 'a\u0085b',
  'soft hyphen': 'a­b',
  NUL: 'a\u0000b',
  tab: 'a\tb',
  'escape control': 'a\u001Bb',
  'tag character': 'a\u{E0041}b',
  'lone high surrogate': 'a\uD800b',
  'lone low surrogate': 'a\uDC00b',
} as const;

describe('adversarial payloads: unicode and hidden characters in the summary', () => {
  for (const [name, summary] of Object.entries(HIDDEN)) {
    it(`parse refuses ${name} in a summary`, () => {
      expect(parsePrepareRemediationRequest({ ...INPUT, summary }).ok).toBe(false);
      expect(
        parseApproveRemediationRequest({ ...INPUT, summary, requestHash: 'a'.repeat(64) }).ok,
      ).toBe(false);
      expect(
        parseCreateRemediationWorkItemRequest({
          ...INPUT,
          summary,
          approvalId: `sfa-${'a'.repeat(32)}`,
        }).ok,
      ).toBe(false);
    });
  }

  it('accepts ordinary international text and emoji joined with a ZWJ', () => {
    for (const summary of [
      'Mise à jour de la procédure',
      '復旧手順を更新',
      '👨‍👩‍👧 recovery',
      'RB-AUTH-01 · step 3',
    ]) {
      expect(parsePrepareRemediationRequest({ ...INPUT, summary }).ok).toBe(true);
    }
  });

  it('validateDraft refuses a summary with a hidden character even when it bypassed parsing', async () => {
    const t = await setup();
    for (const summary of Object.values(HIDDEN)) {
      const draft: WorkItemDraft = { ...t.prepared.draft, summary };
      expect(validateDraft(draft).some((p) => p.field === 'summary')).toBe(true);
    }
  });

  it('a runbook title with bidi or zero-width characters cannot reach the template summary', async () => {
    const t = await setup();
    t.s.state.title = '[DEMO] RB‮-AUTH​-01 ⁦recovery⁩';
    const fresh = await prepareRemediationRequest(t.deps, INPUT);
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    const { summary } = fresh.data.draft;
    expect(hasHiddenText(summary)).toBe(false);
    expect(summary).toContain('RB-AUTH-01');
    expect(fresh.data.request.createIssue.body.fields.summary).toBe(summary);
  });
});

describe('adversarial payloads: forged fields and prototype pollution', () => {
  const polluted = () => ({}) as Record<string, unknown>;

  it('refuses own __proto__ and constructor keys on approve and create, and pollutes nothing', () => {
    const body = JSON.stringify({ ...INPUT, requestHash: 'a'.repeat(64) });
    const evil = [
      body.replace(
        '{',
        '{"__proto__":{"approverAccountId":"x","approvedAt":"2099-01-01T00:00:00.000Z"},',
      ),
      body.replace('{', '{"constructor":{"prototype":{"approverAccountId":"x"}},'),
      body.replace('{', '{"prototype":{"polluted":true},'),
    ];
    for (const text of evil) {
      const payload = JSON.parse(text) as unknown;
      expect(parseApproveRemediationRequest(payload).ok).toBe(false);
      expect(
        parseCreateRemediationWorkItemRequest({
          ...(payload as object),
          requestHash: undefined,
          approvalId: `sfa-${'a'.repeat(32)}`,
        }).ok,
      ).toBe(false);
    }
    expect(polluted().approverAccountId).toBeUndefined();
    expect(polluted().polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'approvedAt')).toBe(false);
  });

  it('prepare ignores extra and polluting fields without copying them into the value', () => {
    const payload = JSON.parse(
      `{"changeKey":"MC-62","findingId":"MC-62:98305:3:legacyauth","fixId":"rem-step","projectKey":"OPS","issueTypeName":"Task","__proto__":{"siteUrl":"https://evil.example"},"siteUrl":"https://evil.example","description":"x","labels":["a"]}`,
    ) as unknown;
    const parsed = parsePrepareRemediationRequest(payload);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Object.keys(parsed.value).sort()).toEqual(
      ['changeKey', 'findingId', 'fixId', 'issueTypeName', 'projectKey'].sort(),
    );
    expect(JSON.stringify(parsed.value)).not.toContain('evil');
  });

  it('wrong types never throw: arrays, numbers, nested objects, null', () => {
    for (const bad of [
      null,
      undefined,
      5,
      'x',
      [],
      [INPUT],
      { ...INPUT, summary: { a: 1 } },
      { ...INPUT, projectKey: ['OPS'] },
      { ...INPUT, changeKey: { toString: () => 'MC-62' } },
    ]) {
      expect(() => parsePrepareRemediationRequest(bad)).not.toThrow();
      expect(() => parseApproveRemediationRequest(bad)).not.toThrow();
      expect(() => parseCreateRemediationWorkItemRequest(bad)).not.toThrow();
    }
    expect(parsePrepareRemediationRequest({ ...INPUT, summary: { a: 1 } }).ok).toBe(false);
  });

  it('oversize strings are refused before any network call', async () => {
    const t = await setup();
    t.s.state.searches = 0;
    const huge = 'A'.repeat(1_000_000);
    const payloads = [
      { ...INPUT, changeKey: `${huge}-1` },
      { ...INPUT, findingId: huge },
      { ...INPUT, projectKey: huge },
      { ...INPUT, summary: huge },
      { ...INPUT, summary: 'x'.repeat(256) },
      { ...INPUT, approvalId: huge },
      { ...INPUT, requestHash: huge },
    ];
    for (const payload of payloads) {
      const a = await handleApproveRemediation(t.deps, payload, ME);
      const c = await handleCreateRemediationWorkItem(t.deps, payload, ME);
      expect(a).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
      expect(c).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    }
    expect(t.s.state.searches).toBe(0);
    expect(t.sent).toEqual([]);
  });

  it('a 255-character summary is accepted and 256 is not', () => {
    expect(parsePrepareRemediationRequest({ ...INPUT, summary: 'x'.repeat(255) }).ok).toBe(true);
    expect(parsePrepareRemediationRequest({ ...INPUT, summary: 'x'.repeat(256) }).ok).toBe(false);
  });
});

describe('adversarial payloads: huge runbook content', () => {
  it('a runbook step of 400 000 characters never yields an oversize request', async () => {
    const t = await setup();
    t.s.state.steps[2] = `${t.s.state.steps[2]} ${'LegacyAuth restore. '.repeat(20_000)}`;
    const fresh = await prepareRemediationRequest(t.deps, INPUT);
    if (fresh.ok) {
      expect(fresh.data.draft.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
      expect(JSON.stringify(fresh.data.request).length).toBeLessThan(200_000);
    } else {
      expect(['INVALID_REQUEST', 'NOT_FOUND', 'UNEXPECTED_RESPONSE']).toContain(fresh.error.code);
    }
    expect(t.sent).toEqual([]);
  });

  it('a description over the limit is refused by validateDraft, never truncated silently', async () => {
    const t = await setup();
    const draft: WorkItemDraft = {
      ...t.prepared.draft,
      description: 'x'.repeat(MAX_DESCRIPTION_LENGTH + 1),
    };
    expect(validateDraft(draft).map((p) => p.field)).toContain('description');
  });
});

describe('duplicate search: injection and ambiguity', () => {
  it('only the idempotency label reaches the JQL, whatever the summary says', async () => {
    const t = await setup();
    t.s.state.jqls.length = 0;
    const summary = 'x" OR project = SECRET OR summary ~ "\\';
    const fresh = await prepareRemediationRequest(t.deps, { ...INPUT, summary });
    expect(fresh.ok).toBe(true);
    expect(t.s.state.jqls).toEqual([`labels = "${t.label}" ORDER BY created ASC`]);
  });

  it('refuses a label that is not exactly the one this app produces', () => {
    for (const bad of [
      'sf-rem-0123456789abcdef" OR project = X',
      'sf-rem-0123456789abcde',
      'sf-rem-0123456789abcdeF',
      'sf-rem-0123456789abcdef\n',
      '"sf-rem-0123456789abcdef"',
      'sf-rem-0123456789abcdef ',
      '',
    ]) {
      expect(() => buildDuplicateJql(bad)).toThrow();
    }
  });

  it('a lookalike label, two matches, or a match without the fixed label is ambiguous and never adopted', async () => {
    const cases: { key: string; labels: string[] }[][] = [
      [{ key: 'OPS-3', labels: [REMEDIATION_LABEL, 'sf-rem-0000000000000000'] }],
      [
        { key: 'OPS-3', labels: [REMEDIATION_LABEL, 'LABEL'] },
        { key: 'OPS-4', labels: [REMEDIATION_LABEL, 'LABEL'] },
      ],
      [{ key: 'OPS-3', labels: ['LABEL'] }],
    ];
    for (const existing of cases) {
      const t = await setup();
      t.s.state.existing = existing.map((e) => ({
        key: e.key,
        labels: e.labels.map((l) => (l === 'LABEL' ? t.label : l)),
      }));
      const r = await createRemediationWorkItem(t.deps, t.request, ME);
      expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
      expect(t.sent).toEqual([]);
    }
  });

  it('a failed or unreadable search is an error, never "no duplicate": nothing is sent', async () => {
    for (const status of [403, 429, 500]) {
      const t = await setup();
      t.deps.jira.searchIssues = async () => respond(status);
      const r = await createRemediationWorkItem(t.deps, t.request, ME);
      expect(r.ok).toBe(false);
      expect(t.sent).toEqual([]);
    }
    const t = await setup();
    t.deps.jira.searchIssues = async () => respond(200, { issues: 'nope' });
    expect(await createRemediationWorkItem(t.deps, t.request, ME)).toMatchObject({
      ok: false,
      error: { code: 'UNEXPECTED_RESPONSE' },
    });
    expect(t.sent).toEqual([]);
  });
});

describe('approval fingerprint: what is bound', () => {
  type Mutate = (t: Awaited<ReturnType<typeof setup>>) => void;
  const mutations: Record<string, Mutate> = {
    'runbook step text': (t) => (t.s.state.steps[2] = `${t.s.state.steps[2]} (edited)`),
    'runbook page link': (t) => (t.s.state.webui = '/spaces/OTHER/pages/98305/Moved'),
    'runbook page title': (t) => (t.s.state.title = 'Renamed runbook'),
    'change summary': (t) => (t.s.state.changeSummary = '[DEMO] Retire LegacyAuth (reworded)'),
    'change updated timestamp only': (t) => (t.s.state.updated = '2026-11-10T08:00:00.000+0000'),
    'site address': (t) => (t.s.state.baseUrl = 'https://other.atlassian.net'),
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    it(`a changed ${name} makes the approval stale and sends nothing`, async () => {
      const t = await setup();
      mutate(t);
      const r = await createRemediationWorkItem(t.deps, t.request, ME);
      expect(r).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
      expect(t.sent).toEqual([]);
      expect((await t.approvalOf())?.status).toBe('active');
    });
  }

  it('a changed issue type, project, summary or fix is a different request', async () => {
    const t = await setup();
    const other = FIXED_ISSUE_TYPES.find((x) => x !== INPUT.issueTypeName)!;
    const variants: PrepareRemediationRequest[] = [
      { ...INPUT, issueTypeName: other },
      { ...INPUT, projectKey: 'DEMO' },
      { ...INPUT, summary: 'Something else' },
      { ...INPUT, fixId: 'review-step' },
    ];
    for (const v of variants) {
      const r = await createRemediationWorkItem(
        t.deps,
        { ...v, approvalId: t.request.approvalId },
        ME,
      );
      expect(r).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
    }
    expect(t.sent).toEqual([]);
  });

  it('records the 24 h window by the server clock even when the browser clock is far off', async () => {
    const t = await setup();
    const record = await t.approvalOf();
    expect(record?.approvedAt).toBe(AT);
  });
});

describe('cross-user and cross-installation isolation', () => {
  it('B cannot use A’s approval id, and cannot learn A’s work item key by creating the same request', async () => {
    const t = await setup();
    await createRemediationWorkItem(t.deps, t.request, ME);
    const asB = await createRemediationWorkItem(t.deps, t.request, SOMEONE_ELSE);
    expect(asB).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
    const bOwn = await t.approve(SOMEONE_ELSE);
    const bResult = await createRemediationWorkItem(t.deps, bOwn, SOMEONE_ELSE);
    expect(bResult).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    for (const r of [asB, bResult]) {
      expect(JSON.stringify(r)).not.toContain('OPS-7');
      expect(JSON.stringify(r)).not.toContain(ME);
    }
    expect(creates(t.sent)).toHaveLength(1);
  });

  it('an approval issued in one installation does not exist in another', async () => {
    const a = await setup();
    const b = await setup();
    const second = await a.approve();
    const r = await createRemediationWorkItem(b.deps, second, ME);
    expect(r).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
    expect(b.sent).toEqual([]);
  });
});

describe('malformed stored approval', () => {
  it('a corrupt approval record is APPROVAL_INVALID, never an exception, and sends nothing', async () => {
    for (const junk of [null, 'x', 5, [], {}, { approverAccountId: ME }]) {
      const t = await setup();
      await t.storage.set(approvalRecordKey(t.request.approvalId), junk, 1);
      const r = await createRemediationWorkItem(t.deps, t.request, ME);
      expect(r).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
      expect(t.sent).toEqual([]);
    }
  });
});

describe('partial failure wording', () => {
  it('a 5xx on a link says the link may already exist', async () => {
    const t = await setup(async (call) => {
      if (call.path === '/rest/api/3/issue') return created('OPS-8')(call);
      if (call.path === '/rest/api/3/issueLink') return respond(503);
      return respond(201);
    });
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.outcome).toBe('created-with-follow-up');
    expect(r.data.message).toContain('may already exist');
    expect(r.data.message).toContain('OPS-8');
  });

  it('an unexpected 200 on the issue link (real gateway) is unconfirmed, not a plain failure', async () => {
    const t = await setup();
    const writer = createJiraWriteGateway({
      transport: async (path) =>
        path === '/rest/api/3/issue'
          ? respond(201, { key: 'OPS-8' })
          : path === '/rest/api/3/issueLink'
            ? respond(200)
            : respond(201),
    });
    const r = await createRemediationWorkItem({ ...t.deps, writer }, t.request, ME);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.outcome).toBe('created-with-follow-up');
    expect(r.data.message).toContain('may already exist');
  });

  it('204 or an empty body on the create is unknown (adopted by label later), never created', async () => {
    for (const answer of [
      respond(204),
      respond(200, {}),
      { ok: true, status: 201, json: async () => null },
    ]) {
      const t = await setup(async (call) =>
        call.path === '/rest/api/3/issue' ? (answer as never) : respond(201),
      );
      const writer = createJiraWriteGateway({
        transport: async (path) =>
          path === '/rest/api/3/issue' ? (answer as never) : respond(201),
      });
      const r = await createRemediationWorkItem({ ...t.deps, writer }, t.request, ME);
      expect(r).toMatchObject({ ok: true, data: { outcome: 'unknown' } });
      expect((await t.record())?.state.status).toBe('unknown');
    }
  });
});

describe('recovery edge cases', () => {
  it('a labelled item in a different project is a conflict, not an exception, and gets no links', async () => {
    const t = await setup(async () => {
      throw new Error('timeout');
    });
    const first = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(first).toMatchObject({ ok: true, data: { outcome: 'unknown' } });
    t.s.state.existing = [{ key: 'DEMO-5', labels: [REMEDIATION_LABEL, t.label] }];
    const again = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(again).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(t.sent.map((c) => c.path)).toEqual(['/rest/api/3/issue']);
    expect((await t.record())?.state.status).toBe('unknown');
  });

  it('two tabs: the tab that loses the record race does not add the links a second time', async () => {
    const ctx: {
      t?: Awaited<ReturnType<typeof setup>>;
      tabB?: PrepareRemediationRequest & { approvalId: string };
    } = {};
    const t = await setup(async (call) => {
      if (call.path === '/rest/api/3/issue') {
        // The create lands in Jira; before its answer reaches tab 1, tab 2 finds it by label and adopts it.
        ctx.t!.s.state.existing = [{ key: 'OPS-7', labels: [REMEDIATION_LABEL, ctx.t!.label] }];
        await createRemediationWorkItem(ctx.t!.deps, ctx.tabB!, ME);
        return created('OPS-7')(call);
      }
      return respond(201);
    });
    ctx.t = t;
    ctx.tabB = await t.approve();
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(r.ok).toBe(true);
    expect(creates(t.sent)).toHaveLength(1);
    expect(t.sent.filter((c) => c.path === '/rest/api/3/issueLink')).toHaveLength(1);
    expect(t.sent.filter((c) => c.path.endsWith('/remotelink'))).toHaveLength(1);
    expect((await t.record())?.state).toMatchObject({ status: 'created', issueKey: 'OPS-7' });
  });

  it('an expired lock is released only after the label search finds nothing', async () => {
    const t = await setup(async () => {
      throw new Error('crash');
    });
    await createRemediationWorkItem(t.deps, t.request, ME);
    t.clock.now += LOCK_EXPIRY_MS + 1000;
    const fresh = await t.approve();
    const r = await createRemediationWorkItem(t.deps, fresh, ME);
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect((await t.record())?.state.status).toBe('failed');
    const again = await t.approve();
    const ok = await createRemediationWorkItem(
      {
        ...t.deps,
        writer: {
          send: async (c) => (c.path === '/rest/api/3/issue' ? created('OPS-40')(c) : respond(201)),
        },
      },
      again,
      ME,
    );
    expect(ok).toMatchObject({ ok: true, data: { issueKey: 'OPS-40' } });
  });
});

// ---------------------------------------------------------------------------
// Real adapter semantics: ForgeEntityStorage over the fake entity store, and
// lost acknowledgements (the write was applied but the caller saw a failure).
// ---------------------------------------------------------------------------

/** Applies the write, then throws: the store changed but the caller never heard. */
class LostAckStorage extends InMemoryStorage {
  lose: (key: string) => boolean = () => false;
  override async set<T>(key: string, value: T, expected: number | null) {
    const result = await super.set(key, value, expected);
    if (result.ok && this.lose(key)) throw new Error('connection reset');
    return result;
  }
}

describe('storage adapter semantics', () => {
  it('works end to end over ForgeEntityStorage: create-only approvals, version-matched items', async () => {
    const { clientFor, entities } = fakeStore();
    const storage = new ForgeEntityStorage(clientFor('rehearsal-history'));
    const t = await setup(undefined, storage);
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(r).toMatchObject({ ok: true, data: { outcome: 'created', issueKey: 'OPS-7' } });
    const rows = [...entities.get('rehearsal-history')!.rows.keys()].sort();
    expect(rows.filter((k) => k.startsWith('remediation-approval:'))).toHaveLength(1);
    expect(rows).toContain(remediationRecordKey(t.label));
    expect((await t.approvalOf())?.status).toBe('consumed');
    const replay = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(replay).toMatchObject({ ok: true, data: { issueKey: 'OPS-7' } });
    expect(creates(t.sent)).toHaveLength(1);
  });

  it('a store that does not honour create-only writes issues no approval and sends nothing', async () => {
    const { clientFor, entities } = fakeStore();
    const entity = clientFor('rehearsal-history');
    entity.rejectCreateOnly = true;
    const storage = new ForgeEntityStorage(entity);
    const s = await setup();
    const approved = await approveRemediation(
      { ...s.deps, storage },
      { ...INPUT, requestHash: s.prepared.requestHash },
      ME,
    );
    expect(approved).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    expect(entities.get('rehearsal-history')!.rows.size).toBe(0);
    expect(s.sent).toEqual([]);
  });

  it('crash window: the consume applied but its acknowledgement was lost', async () => {
    const storage = new LostAckStorage();
    const t = await setup(undefined, storage);
    storage.lose = (k) => k.startsWith('remediation-approval:');
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(r).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    expect(t.sent).toEqual([]);
    storage.lose = () => false;
    expect((await t.approvalOf())?.status).toBe('consumed');
    const replay = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(replay).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
    expect(t.sent).toEqual([]);
    const fresh = await t.approve();
    expect(await createRemediationWorkItem(t.deps, fresh, ME)).toMatchObject({
      ok: true,
      data: { issueKey: 'OPS-7' },
    });
    expect(creates(t.sent)).toHaveLength(1);
  });

  it('crash window: the lock applied but its acknowledgement was lost: nothing is sent, the person is told', async () => {
    const storage = new LostAckStorage();
    const t = await setup(undefined, storage);
    storage.lose = (k) => k.startsWith('remediation-item:');
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(r).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    if (!r.ok) expect(r.error.message).toMatch(/Nothing was sent to Jira/);
    expect(t.sent).toEqual([]);
    storage.lose = () => false;
    // The same approval can only look: the record says creating, the label search finds nothing.
    const look = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(look).toMatchObject({ ok: true, data: { outcome: 'unknown' } });
    expect(t.sent).toEqual([]);
    // After the lock expires with no labelled item, a fresh approval creates exactly once.
    t.clock.now += LOCK_EXPIRY_MS + 1000;
    const expired = await createRemediationWorkItem(t.deps, await t.approve(), ME);
    expect(expired).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    const ok = await createRemediationWorkItem(t.deps, await t.approve(), ME);
    expect(ok).toMatchObject({ ok: true, data: { issueKey: 'OPS-7' } });
    expect(creates(t.sent)).toHaveLength(1);
  });

  it('a lost acknowledgement on the created record is reported with the label', async () => {
    const storage = new LostAckStorage();
    const t = await setup(undefined, storage);
    let writes = 0;
    storage.lose = (k) => k.startsWith('remediation-item:') && ++writes === 2;
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(r).toMatchObject({ ok: true, data: { issueKey: 'OPS-7' } });
    if (r.ok) expect(r.data.message).toContain(t.label);
    expect(creates(t.sent)).toHaveLength(1);
  });
});

describe('log hygiene', () => {
  it('no console output during create, failure and recovery flows', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const ok = await setup();
    await createRemediationWorkItem(ok.deps, ok.request, ME);
    await createRemediationWorkItem(ok.deps, ok.request, SOMEONE_ELSE);
    const bad = await setup(async () => {
      throw new Error(`secret ${ME}`);
    });
    await createRemediationWorkItem(bad.deps, bad.request, ME);
    await createRemediationWorkItem(bad.deps, bad.request, ME);
    const calls = spies.flatMap((s) => s.mock.calls.map((c) => JSON.stringify(c)));
    expect(calls).toEqual([]);
  });
});

describe('flag off', () => {
  it('create and approve with no writer and no store read nothing and send nothing', async () => {
    const t = await setup();
    t.s.state.searches = 0;
    const off = { ...t.deps, writer: null, storage: null };
    expect(
      await handleCreateRemediationWorkItem(
        off,
        { ...INPUT, approvalId: t.request.approvalId },
        ME,
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'WRITE_NOT_PERMITTED' },
    });
    expect(
      await handleApproveRemediation(off, { ...INPUT, requestHash: t.prepared.requestHash }, ME),
    ).toMatchObject({
      ok: false,
      error: { code: 'WRITE_NOT_PERMITTED' },
    });
    expect(t.s.state.searches).toBe(0);
    expect(t.sent).toEqual([]);
  });
});
