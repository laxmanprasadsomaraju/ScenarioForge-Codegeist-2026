import { describe, expect, it } from 'vitest';
import { membershipTeams } from '../src/components/graph/ImpactGraphView';

const edge = (to: string, kind?: string) =>
  ({ id: `${kind}-${to}`, to, from: 'x', hop: kind ? { kind } : undefined }) as never;

describe('membershipTeams: a team reached by membership is never called an owning team', () => {
  it('labels membership-only teams, keeps ownership edges as owning', () => {
    const s = membershipTeams([
      edge('team:1', 'person-in-team'),
      edge('team:2', 'team-owns-service'),
      edge('team:3', 'person-in-team'),
      edge('team:3', 'team-owns-service'),
    ]);
    expect([...s]).toEqual(['team:1']);
  });
});
