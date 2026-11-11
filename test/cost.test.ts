import { describe, expect, it } from 'vitest';
import type { AgentSpec, TurnUsage } from '../src/core/agent-session';
import { costOf, dollars, laneCost, NO_TOKENS, priceFor, sumCosts } from '../src/core/cost';

const PRICED: AgentSpec = { id: 'claude', command: 'x', args: [], price: { input: 3, output: 15, cached: 0.3 } };
const LOCAL: AgentSpec = { id: 'ollama', command: 'x', args: [], tier: 'local' };
const UNPRICED: AgentSpec = { id: 'gemini', command: 'x', args: [] };
const turn = (inputTokens: number, outputTokens: number, cachedReadTokens = 0): TurnUsage => ({ inputTokens, outputTokens, cachedReadTokens });

describe('price', () => {
  it('is dollars per million tokens, with cached input at its own rate', () => {
    expect(costOf({ input: 3, output: 15, cached: 0.3 }, turn(1_000_000, 100_000, 2_000_000))).toBeCloseTo(3 + 1.5 + 0.6, 10);
  });

  it('is what the config says; a local agent without one is free; any other without one has none', () => {
    expect(priceFor(PRICED)).toEqual({ input: 3, output: 15, cached: 0.3 });
    expect(priceFor(LOCAL)).toEqual({ input: 0, output: 0, cached: 0 });
    expect(priceFor({ ...LOCAL, price: { input: 1, output: 2, cached: 1 } })).toEqual({ input: 1, output: 2, cached: 1 });
    expect(priceFor(UNPRICED)).toBeUndefined();
  });
});

describe('dollars', () => {
  it('shows cents, and the fraction of a cent when that is all there is', () => {
    expect(dollars(0)).toBe('$0.00');
    expect(dollars(0.1234)).toBe('$0.12');
    expect(dollars(12.5)).toBe('$12.50');
    expect(dollars(0.0004)).toBe('$0.0004');
  });
});

describe('what a lane has spent', () => {
  it('adds up the turns of the lane', () => {
    const cost = laneCost(PRICED, [turn(1000, 200, 500), turn(2000, 300)]);
    expect(cost.tokens).toEqual(turn(3000, 500, 500));
    expect(cost.usd).toBeCloseTo((3000 * 3 + 500 * 15 + 500 * 0.3) / 1e6, 10);
    expect(cost.uncounted).toEqual([]);
  });

  it('is nothing before the first turn, even for an agent that has no price', () => {
    expect(laneCost(UNPRICED, [])).toEqual({ usd: 0, tokens: NO_TOKENS, uncounted: [] });
  });

  it('says so when the agent has no price: the tokens show, the money does not', () => {
    expect(laneCost(UNPRICED, [turn(100, 50)])).toEqual({ usd: 0, tokens: turn(100, 50), uncounted: [{ agent: 'gemini', why: 'unpriced' }] });
  });

  it('says so when a turn of a priced agent came without a count, and still adds the turns that had one', () => {
    const cost = laneCost(PRICED, [turn(1_000_000, 0), undefined]);
    expect(cost.usd).toBeCloseTo(3, 10);
    expect(cost.uncounted).toEqual([{ agent: 'claude', why: 'unreported' }]);
  });

  it('counts a free agent as free whether or not it reports tokens', () => {
    expect(laneCost(LOCAL, [undefined, turn(10, 5)])).toEqual({ usd: 0, tokens: turn(10, 5), uncounted: [] });
  });
});

describe('what lanes have spent together', () => {
  it('sums the money and the tokens and names each agent that is left out once', () => {
    const a = laneCost(PRICED, [turn(1_000_000, 0)]);
    const b = laneCost(PRICED, [turn(0, 1_000_000), undefined]);
    const c = laneCost(UNPRICED, [turn(1, 1)]);
    const d = laneCost(UNPRICED, [turn(2, 2)]);
    const total = sumCosts([a, b, c, d]);
    expect(total.usd).toBeCloseTo(3 + 15, 10);
    expect(total.tokens).toEqual(turn(1_000_003, 1_000_003));
    expect(total.uncounted).toEqual([
      { agent: 'claude', why: 'unreported' },
      { agent: 'gemini', why: 'unpriced' },
    ]);
  });

  it('is nothing for no lanes', () => {
    expect(sumCosts([])).toEqual({ usd: 0, tokens: NO_TOKENS, uncounted: [] });
  });
});
