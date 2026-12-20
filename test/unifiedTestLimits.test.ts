import { describe, expect, it } from 'vitest';
import { DEFAULT_COSTS, DEFAULT_POLICY } from '../shared/agents/budget';
import {
  AI_FLAG,
  CRISIS_FLAG,
  STORAGE_FLAG,
  USER_DAILY_CAP_VARIABLE,
  governancePolicy,
} from '../src/platform/storageFactory';

/**
 * Pins the effective usage limits of the unified-test environment
 * (SF_AI=enabled, SF_USER_DAILY_CAP=100, SF_STORAGE=enabled, SF_CRISIS=enabled)
 * so a change to wording or wiring (rc2 usage messages) cannot silently move a
 * limit. Values here are the rc1 values; changing one is a deliberate,
 * owner-approved edit to this test.
 */
const UNIFIED_TEST_ENV = {
  [AI_FLAG]: 'enabled',
  [USER_DAILY_CAP_VARIABLE]: '100',
  [STORAGE_FLAG]: 'enabled',
  [CRISIS_FLAG]: 'enabled',
};

describe('unified-test effective limits (rc1 values, unchanged in rc2)', () => {
  it('governancePolicy gives exactly the reviewed limits', () => {
    expect(governancePolicy(UNIFIED_TEST_ENV)).toEqual({
      enabled: true,
      monthlyUnitCap: 500,
      perUserDailyCap: 100,
      costs: {
        'find-recovery-risks': 10,
        'get-service-readiness': 10,
        'prepare-rehearsal': 10,
        'explain-outcome': 10,
        'propose-remediation': 10,
        'list-open-recovery-gaps': 10,
        'teamwork-graph-enriched': 10,
      },
      rateLimit: { capacity: 3, refillPerMinute: 1 },
      reservationTtlSeconds: 300,
    });
  });

  it('DEFAULT_POLICY is pinned to the rc1 literal', () => {
    expect(DEFAULT_POLICY).toEqual({
      enabled: true,
      monthlyUnitCap: 500,
      perUserDailyCap: 50,
      costs: DEFAULT_COSTS,
      rateLimit: { capacity: 3, refillPerMinute: 1 },
      reservationTtlSeconds: 300,
    });
    expect(Object.values(DEFAULT_COSTS).every((cost) => cost === 10)).toBe(true);
    expect(Object.keys(DEFAULT_COSTS)).toHaveLength(7);
  });

  it('the variable cannot raise the cap past the reviewed ceiling of 300', () => {
    expect(
      governancePolicy({ ...UNIFIED_TEST_ENV, [USER_DAILY_CAP_VARIABLE]: '301' }).perUserDailyCap,
    ).toBe(50);
  });
});
