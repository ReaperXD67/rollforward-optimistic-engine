import { describe, expect, it } from 'vitest';
import { getScenarioId } from './identity';

describe('scenario identity', () => {
  it('provides a valid deterministic scenario identity outside a browser', () => {
    expect(getScenarioId()).toBe('00000000-0000-4000-8000-000000000001');
  });
});
