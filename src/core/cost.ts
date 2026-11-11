import type { AgentSpec, Price, TurnUsage } from './agent-session';

/** Why an agent's spending is left out of the money: it has no price, or a turn of it came without a token count. */
export type Uncounted = { agent: string; why: 'unpriced' | 'unreported' };

/** What was spent. `usd` leaves out what `uncounted` names: a total is never to be read as complete while that list is not empty. */
export type CostView = { usd: number; tokens: TurnUsage; uncounted: Uncounted[] };

export const NO_TOKENS: TurnUsage = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0 };
const FREE: Price = { input: 0, output: 0, cached: 0 };

/** The price the meter uses: the one in the config, else none, except that an agent on the person's own machine costs nothing. */
export function priceFor(agent: AgentSpec): Price | undefined {
  return agent.price ?? (agent.tier === 'local' ? FREE : undefined);
}

/** An amount for a message: cents when there are some, else the fraction of a cent that there is. */
export function dollars(amount: number): string {
  return `$${amount >= 0.01 || amount === 0 ? amount.toFixed(2) : amount.toFixed(4)}`;
}

export function costOf(price: Price, tokens: TurnUsage): number {
  return (tokens.inputTokens * price.input + tokens.outputTokens * price.output + tokens.cachedReadTokens * price.cached) / 1_000_000;
}

function addTokens(a: TurnUsage, b: TurnUsage): TurnUsage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, cachedReadTokens: a.cachedReadTokens + b.cachedReadTokens };
}

/** What one lane's agent spent over its finished `turns`: an entry is undefined where the agent gave no count. */
export function laneCost(agent: AgentSpec, turns: (TurnUsage | undefined)[]): CostView {
  const tokens = turns.reduce<TurnUsage>((sum, turn) => (turn === undefined ? sum : addTokens(sum, turn)), NO_TOKENS);
  const price = priceFor(agent);
  const uncounted: Uncounted[] = [];
  if (turns.length > 0 && price === undefined) uncounted.push({ agent: agent.id, why: 'unpriced' });
  const free = price !== undefined && price.input === 0 && price.output === 0 && price.cached === 0;
  if (price !== undefined && !free && turns.includes(undefined)) uncounted.push({ agent: agent.id, why: 'unreported' });
  return { usd: price === undefined ? 0 : costOf(price, tokens), tokens, uncounted };
}

export function sumCosts(costs: CostView[]): CostView {
  const uncounted: Uncounted[] = [];
  for (const left of costs.flatMap((cost) => cost.uncounted)) {
    if (!uncounted.some((seen) => seen.agent === left.agent && seen.why === left.why)) uncounted.push(left);
  }
  return {
    usd: costs.reduce((sum, cost) => sum + cost.usd, 0),
    tokens: costs.reduce((sum, cost) => addTokens(sum, cost.tokens), NO_TOKENS),
    uncounted,
  };
}
