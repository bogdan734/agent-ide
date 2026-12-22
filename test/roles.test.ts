import { describe, expect, it } from 'vitest';
import type { AgentSpec, Tier } from '../src/core/agent-session';
import { CONTEXT } from '../src/core/chat-export';
import { assignRoles, escalate, fallback, sizeOf } from '../src/core/roles';

const agent = (id: string, tier?: Tier, family?: string): AgentSpec => ({ id, command: 'x', args: [], tier, family });
/** An agent that answers from the prompt and sees no file of the lane, as Manus does. */
const consultant = (id: string, tier?: Tier, family?: string): AgentSpec => ({ ...agent(id, tier, family), worktree: false });
const rolesOf = (agents: AgentSpec[], preset: Parameters<typeof assignRoles>[1]['preset'], override?: Parameters<typeof assignRoles>[1]['override']) =>
  assignRoles(agents, { preset, override });

// claude-strong and gemini are strong, claude-fast is fast, local is local: the usual mix of someone with two keys and Ollama.
const MIX = [agent('claude-strong', 'strong', 'claude'), agent('claude-fast', 'fast', 'claude'), agent('gemini', 'strong', 'gemini'), agent('local', 'local', 'qwen')];

describe('assignRoles', () => {
  it('careful fills all four roles from the usual mix, each with its reason', () => {
    const { roles, reasons } = rolesOf(MIX, 'careful');
    expect(roles).toEqual({ planner: 'claude-strong', writer: 'claude-fast', critic: 'gemini', worker: 'local' });
    for (const role of ['planner', 'writer', 'critic', 'worker'] as const) expect(reasons[role]).not.toBe('');
    expect(reasons.critic).toMatch(/other family/);
  });

  it('the planner is the highest tier, the first one in config order on a tie', () => {
    expect(rolesOf([agent('a', 'fast'), agent('b', 'strong'), agent('c', 'strong')], 'careful').roles.planner).toBe('b');
  });

  it('the writer is the cheapest tier that is not local, and local when nothing else exists', () => {
    expect(rolesOf([agent('s', 'strong'), agent('f', 'fast'), agent('l', 'local')], 'quick').roles.writer).toBe('f');
    expect(rolesOf([agent('s', 'strong'), agent('l', 'local')], 'quick').roles.writer).toBe('s');
    expect(rolesOf([agent('l1', 'local'), agent('l2', 'local')], 'quick').roles.writer).toBe('l1');
  });

  it('the critic is another agent of another family at the highest tier', () => {
    const { roles } = rolesOf([agent('w', 'fast', 'claude'), agent('same', 'strong', 'claude'), agent('other-weak', 'fast', 'gemini'), agent('other-strong', 'strong', 'gpt')], 'careful');
    expect(roles.critic).toBe('other-strong');
  });

  it('the critic is another agent of the same family when no other family exists', () => {
    const { roles, reasons } = rolesOf([agent('w', 'fast', 'claude'), agent('s', 'strong', 'claude')], 'careful');
    expect(roles.critic).toBe('s');
    expect(reasons.critic).toMatch(/same family/);
  });

  it('the critic is the writer itself when it is the only agent, and the reason says so', () => {
    const { roles, reasons } = rolesOf([agent('only')], 'careful');
    expect(roles).toEqual({ planner: 'only', writer: 'only', critic: 'only', worker: 'only' });
    expect(reasons.critic).toMatch(/only one agent/);
  });

  it('the worker is the lowest tier, the first one on a tie', () => {
    expect(rolesOf([agent('s', 'strong'), agent('f', 'fast'), agent('l', 'local')], 'careful').roles.worker).toBe('l');
    expect(rolesOf([agent('f1', 'fast'), agent('f2', 'fast')], 'careful').roles.worker).toBe('f1');
  });

  it('tier defaults to fast and family to the agent id', () => {
    // both default to fast, so the planner is the first; the families differ because the ids do
    const { roles } = rolesOf([agent('a'), agent('b')], 'careful');
    expect(roles).toEqual({ planner: 'a', writer: 'a', critic: 'b', worker: 'a' });
  });

  it('quick fills the writer and the worker only', () => {
    expect(Object.keys(rolesOf(MIX, 'quick').roles).sort()).toEqual(['worker', 'writer']);
  });

  it('free uses local agents only, and throws when there is none', () => {
    const { roles } = rolesOf([...MIX, agent('local-big', 'local', 'llama')], 'free');
    expect(Object.values(roles).every((id) => id === 'local' || id === 'local-big')).toBe(true);
    expect(roles.critic).toBe('local-big'); // another agent of another family, from the local ones
    expect(() => rolesOf([agent('s', 'strong'), agent('f', 'fast')], 'free')).toThrow(/free .*local/);
  });

  it('an override wins and its reason says so; the critic is then chosen against the overridden writer', () => {
    const { roles, reasons } = rolesOf(MIX, 'careful', { writer: 'gemini', planner: 'local' });
    expect(roles.writer).toBe('gemini');
    expect(roles.planner).toBe('local');
    expect(reasons.writer).toMatch(/you chose/);
    expect(roles.critic).toBe('claude-strong'); // gemini writes, so the critic comes from another family
  });

  it('an override that names an unknown agent throws', () => {
    expect(() => rolesOf(MIX, 'careful', { critic: 'nobody' })).toThrow(/unknown agent "nobody" for critic/);
  });

  it('an override for a role the preset does not have throws', () => {
    expect(() => rolesOf(MIX, 'quick', { planner: 'gemini' })).toThrow(/quick has no planner/);
  });

  it('throws when there are no agents', () => {
    expect(() => rolesOf([], 'quick')).toThrow(/no agents/);
  });

  it('throws for a preset it does not know: the page that names it is not trusted', () => {
    expect(() => rolesOf(MIX, 'slow' as never)).toThrow(/unknown preset "slow"/);
  });

  describe('an agent that does not work in the worktree', () => {
    const manus = consultant('manus', 'strong', 'manus');
    const claude = agent('claude-fast', 'fast', 'claude');

    it('is never picked as planner, writer or worker, even as the strongest; it is the critic when it is the best second opinion', () => {
      const { roles, reasons } = rolesOf([manus, claude], 'careful');
      expect(roles).toEqual({ planner: 'claude-fast', writer: 'claude-fast', critic: 'manus', worker: 'claude-fast' });
      expect(reasons.critic).toMatch(/other family/);
    });

    it('throws when it is the only agent: the writer needs one that works in the worktree', () => {
      expect(() => rolesOf([manus], 'quick')).toThrow(/worktree/);
    });

    it('may be given the planner or the critic by an override, never the writer or the worker', () => {
      expect(rolesOf([claude, manus], 'careful', { planner: 'manus' }).roles.planner).toBe('manus');
      expect(() => rolesOf([claude, manus], 'careful', { writer: 'manus' })).toThrow(/"manus" does not work in the worktree, so it cannot be the writer/);
      expect(() => rolesOf([claude, manus], 'careful', { worker: 'manus' })).toThrow(/cannot be the worker/);
    });
  });
});

describe('escalate', () => {
  it('is the first agent of the next tier up', () => {
    expect(escalate(MIX, 'local')?.id).toBe('claude-fast');
    expect(escalate(MIX, 'claude-fast')?.id).toBe('claude-strong'); // config order breaks the tie with gemini
  });

  it('skips a tier that nobody has', () => {
    expect(escalate([agent('l', 'local'), agent('s', 'strong')], 'l')?.id).toBe('s');
  });

  it('is undefined for an agent of the highest tier present', () => {
    expect(escalate(MIX, 'gemini')).toBeUndefined();
    expect(escalate([agent('only')], 'only')).toBeUndefined();
  });

  it('never hands a lane to an agent that does not work in the worktree: it would answer and change nothing', () => {
    expect(escalate([agent('f', 'fast'), consultant('m', 'strong'), agent('s', 'strong')], 'f')?.id).toBe('s');
    expect(escalate([agent('f', 'fast'), consultant('m', 'strong')], 'f')).toBeUndefined();
  });

  it('throws for an agent that is not there', () => {
    expect(() => escalate(MIX, 'nobody')).toThrow(/unknown agent "nobody"/);
  });
});

describe('the size of a task', () => {
  it('is small unless its words say design, debugging or the like, in English, Russian or Ukrainian, or it is long', () => {
    for (const small of ['fix the typo in README', 'добавь кнопку выхода', 'перейменуй змінну']) expect(sizeOf(small), small).toBe('small');
    for (const large of [
      'refactor the runner',
      'Why does the merge fail sometimes? Investigate.',
      'спроектируй очередь задач',
      'разберись почему падает тест',
      'зроби рефакторинг модуля',
      'x'.repeat(801),
    ]) {
      expect(sizeOf(large), large.slice(0, 40)).toBe('large');
    }
  });

  it('is read from the task, not from a chat brought in as its context', () => {
    expect(sizeOf(`fix a typo${CONTEXT}${'we refactored the runner '.repeat(100)}`)).toBe('small');
  });

  it('gives a large quick task to the strongest agent, and says why', () => {
    const { roles, reasons } = assignRoles(MIX, { preset: 'quick', prompt: 'refactor the runner' });
    expect(roles.writer).toBe('claude-strong');
    expect(reasons.writer).toBe('a large task: the highest tier (strong)');
    expect(assignRoles(MIX, { preset: 'quick', prompt: 'fix a typo' }).roles.writer).toBe('claude-fast');
  });

  it('leaves a writer the person chose, and names the agent for large tasks of a careful run', () => {
    expect(assignRoles(MIX, { preset: 'quick', prompt: 'refactor', override: { writer: 'claude-fast' } }).roles.writer).toBe('claude-fast');
    expect(assignRoles(MIX, { preset: 'careful' }).largeWriter).toBe('claude-strong');
    expect(assignRoles(MIX, { preset: 'careful', override: { writer: 'claude-fast' } }).largeWriter).toBeUndefined();
    expect(assignRoles([agent('only', 'fast')], { preset: 'careful' }).largeWriter).toBeUndefined();
  });
});

describe('fallback', () => {
  const PLANS = [agent('claude-fast', 'fast', 'claude'), agent('claude', 'strong', 'claude'), agent('codex-fast', 'fast', 'gpt'), agent('codex', 'strong', 'gpt'), agent('local', 'local', 'qwen')];

  it('takes another service first, at the same tier: a plan that is spent or signed out takes all its agents with it', () => {
    expect(fallback(PLANS, ['claude-fast'])?.id).toBe('codex-fast');
    expect(fallback(PLANS, ['codex'])?.id).toBe('claude');
  });

  it('then the others that are left, the local model last, and none when all were tried', () => {
    expect(fallback(PLANS, ['claude-fast', 'codex-fast'])?.id).toBe('claude');
    expect(fallback(PLANS, ['claude-fast', 'codex-fast', 'claude', 'codex'])?.id).toBe('local');
    expect(fallback(PLANS, PLANS.map((a) => a.id))).toBeUndefined();
  });

  it('never takes an agent that does not work in the worktree', () => {
    expect(fallback([agent('f', 'fast'), consultant('m', 'fast', 'manus')], ['f'])).toBeUndefined();
  });
});

