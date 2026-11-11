import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  startAgentSession,
  type AgentEvent,
  type AgentSession,
  type AgentSpec,
  type PermissionEvent,
} from '../src/core/agent-session';
import { createRunner, type Runner, type SpawnOpts, type StdioProcess } from '../src/core/runner';

const FAKE_AGENT = new URL('./fixtures/fake-agent.mjs', import.meta.url).pathname;
const SPEC: AgentSpec = { id: 'fake', command: process.execPath, args: [FAKE_AGENT] };

let dir: string;
let runner: Runner;
let sessions: AgentSession[];

beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'agent-session-'));
  runner = createRunner({ kind: 'local', path: dir });
  sessions = [];
});

afterEach(async () => {
  await Promise.all(sessions.map((s) => s.close()));
  await runner.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** Starts a session on the fake agent and records everything it emits. */
async function start(spec: AgentSpec = SPEC, using: Runner = runner) {
  const session = await startAgentSession({ runner: using, agent: spec, cwd: dir });
  sessions.push(session);
  const events: AgentEvent[] = [];
  session.subscribe((e) => events.push(e));
  return { session, events };
}

async function permissionEvent(events: AgentEvent[]): Promise<PermissionEvent> {
  return vi.waitFor(() => {
    const found = events.find((e): e is PermissionEvent => e.type === 'permission');
    if (found === undefined) throw new Error('no permission event yet');
    return found;
  });
}

/** A runner that remembers what it was asked to spawn. */
function recording(inner: Runner) {
  const spawned: { cmd: string[]; opts: SpawnOpts | undefined; proc: StdioProcess }[] = [];
  const wrapped: Runner = {
    kind: inner.kind,
    exec: (cmd, o) => inner.exec(cmd, o),
    spawn: async (cmd, opts) => {
      const proc = await inner.spawn(cmd, opts);
      spawned.push({ cmd, opts, proc });
      return proc;
    },
    close: () => inner.close(),
  };
  return { wrapped, spawned };
}

describe('agent session over ACP', () => {
  it('prompt streams message chunks then done with end_turn', async () => {
    const { session, events } = await start();
    await session.prompt('hi');
    expect(events).toEqual([
      { type: 'message', kind: 'agent', text: 'hello ' },
      { type: 'message', kind: 'agent', text: 'world' },
      { type: 'done', stopReason: 'end_turn' },
    ]);
  });

  it('edit prompt changes the file in cwd', async () => {
    const { session, events } = await start();
    await session.prompt('edit notes/a.txt hello there');
    expect(readFileSync(join(dir, 'notes/a.txt'), 'utf8')).toBe('hello there');
    const tools = events.filter((e) => e.type === 'tool');
    expect(tools.map((t) => t.status)).toEqual(['pending', 'running', 'done']);
    expect(tools.every((t) => t.title === 'edit notes/a.txt')).toBe(true);
  });

  it('a permission request surfaces as an event and the answer unblocks the turn', async () => {
    const { session, events } = await start();
    let finished = false;
    const turn = session.prompt('ask delete the build folder').then(() => {
      finished = true;
    });
    const request = await permissionEvent(events);
    expect(request.title).toBe('delete the build folder');
    expect(request.options).toEqual([
      { id: 'allow', label: 'Allow', kind: 'allow' },
      { id: 'reject', label: 'Reject', kind: 'reject' },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(finished).toBe(false); // the turn waits for the user
    session.answerPermission(request.requestId, 'allow');
    await turn;
    expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'allowed' });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
  });

  it('cancel answer ends the turn with cancelled', async () => {
    const { session, events } = await start();
    const turn = session.prompt('ask delete everything');
    const request = await permissionEvent(events);
    session.answerPermission(request.requestId, 'cancel');
    await turn;
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'cancelled' });
  });

  it('answerPermission refuses an unknown request and an option that was not offered', async () => {
    const { session, events } = await start();
    expect(() => session.answerPermission('perm-99', 'allow')).toThrow(/no pending permission request/);
    const turn = session.prompt('ask something');
    const request = await permissionEvent(events);
    expect(() => session.answerPermission(request.requestId, 'bogus')).toThrow(/no option bogus/);
    session.answerPermission(request.requestId, 'reject');
    await turn;
    expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'rejected' });
  });

  it('cancel stops a slow turn', async () => {
    const { session, events } = await start();
    const started = Date.now();
    const turn = session.prompt('slow');
    await vi.waitFor(() => expect(events.some((e) => e.type === 'message')).toBe(true));
    await session.cancel();
    await turn;
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'cancelled' });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('an agent crash emits error and later prompts reject', async () => {
    const { session, events } = await start();
    await expect(session.prompt('crash')).rejects.toThrow(/agent fake .*exit 1/);
    expect(events.filter((e) => e.type === 'error')).toHaveLength(1);
    await expect(session.prompt('again')).rejects.toThrow(/exit 1/);
  });

  it('close ends the process and drops subscribers', async () => {
    const { wrapped, spawned } = recording(runner);
    const { session, events } = await start(SPEC, wrapped);
    await session.close();
    expect(await spawned[0]?.proc.exit).toBeDefined(); // the agent process is gone
    expect(events).toEqual([]); // and the exit we caused did not reach subscribers as an error
    await expect(session.prompt('hi')).rejects.toThrow(/closed/);
    await session.close(); // closing twice is fine
  });

  it('envPass values reach the agent env and not argv', async () => {
    vi.stubEnv('COCKPIT_TEST_KEY', 'sk-test-value-123');
    const { wrapped, spawned } = recording(runner);
    await start({ ...SPEC, envPass: ['COCKPIT_TEST_KEY'] }, wrapped);
    expect(spawned[0]?.opts?.secretEnv).toEqual({ COCKPIT_TEST_KEY: 'sk-test-value-123' });
    expect(spawned[0]?.cmd.join(' ')).not.toContain('sk-test-value-123');
  });

  it('env values reach the agent as plain environment, apart from the secrets', async () => {
    const { wrapped, spawned } = recording(runner);
    const { session, events } = await start({ ...SPEC, env: { COCKPIT_TEST_PLAIN: 'http://localhost:11434' } }, wrapped);
    expect(spawned[0]?.opts?.env).toEqual({ COCKPIT_TEST_PLAIN: 'http://localhost:11434' });
    expect(spawned[0]?.opts?.secretEnv).toEqual({});
    await session.prompt('env COCKPIT_TEST_PLAIN');
    expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'http://localhost:11434' });
  });

  it('envPass fails loudly for a variable that is not set', async () => {
    vi.stubEnv('COCKPIT_TEST_MISSING', '');
    await expect(start({ ...SPEC, envPass: ['COCKPIT_TEST_MISSING'] })).rejects.toThrow(/COCKPIT_TEST_MISSING is not set/);
  });

  // Claude's adapter starts in a mode that decides permissions itself, so no request would ever reach the person: every
  // session starts in the mode both real adapters call "default", which asks first.
  describe('the mode a session starts in', () => {
    const offering = (current: string, ids: string): AgentSpec => ({ ...SPEC, args: [FAKE_AGENT, '--modes', ids, '--mode', current] });

    it('an agent that starts in a mode that does not ask is switched to its default mode', async () => {
      const { session, events } = await start(offering('auto', 'auto,default,yolo'));
      await session.prompt('mode');
      expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'default/1' });
    });

    it('an agent already in its default mode is not asked to switch', async () => {
      const { session, events } = await start(offering('default', 'default,yolo'));
      await session.prompt('mode');
      expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'default/0' });
    });

    it('an agent with no default mode keeps the mode it started in', async () => {
      const { session, events } = await start(offering('auto', 'auto,yolo'));
      await session.prompt('mode');
      expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'auto/0' });
    });
  });

  it('a command that is not an ACP agent fails to start with its stderr', async () => {
    const notAgent: AgentSpec = { id: 'broken', command: process.execPath, args: ['-e', 'console.error("boom: no agent here"); process.exit(3)'] };
    await expect(start(notAgent)).rejects.toThrow(/agent broken .*boom: no agent here/s);
  });
});
