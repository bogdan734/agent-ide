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
  type QuestionEvent,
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

async function questionEvent(events: AgentEvent[]): Promise<QuestionEvent> {
  return vi.waitFor(() => {
    const found = events.find((e): e is QuestionEvent => e.type === 'question');
    if (found === undefined) throw new Error('no question event yet');
    return found;
  });
}

/** A runner that remembers what it was asked to spawn. */
function recording(inner: Runner) {
  const spawned: { cmd: string[]; opts: SpawnOpts | undefined; proc: StdioProcess }[] = [];
  const wrapped: Runner = {
    kind: inner.kind,
    shell: (cwd) => inner.shell(cwd),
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

  it('looks a key up where it is told to: an app opened from its icon has no shell behind it', async () => {
    const { wrapped, spawned } = recording(runner);
    const variables = (name: string) => (name === 'COCKPIT_TEST_SHELL_KEY' ? 'sk-from-the-shell' : undefined);
    sessions.push(await startAgentSession({ runner: wrapped, agent: { ...SPEC, envPass: ['COCKPIT_TEST_SHELL_KEY'] }, cwd: dir, variables }));
    expect(spawned[0]?.opts?.secretEnv).toEqual({ COCKPIT_TEST_SHELL_KEY: 'sk-from-the-shell' });
    expect(spawned[0]?.cmd.join(' ')).not.toContain('sk-from-the-shell');
    await expect(startAgentSession({ runner: wrapped, agent: { ...SPEC, envPass: ['COCKPIT_TEST_ABSENT'] }, cwd: dir, variables })).rejects.toThrow(/COCKPIT_TEST_ABSENT is not set/);
  });

  it('NAME=$SOURCE hands the agent the value of SOURCE under the name NAME, and not under SOURCE', async () => {
    vi.stubEnv('COCKPIT_TEST_SOURCE', 'sk-source-value');
    const { wrapped, spawned } = recording(runner);
    const { session, events } = await start({ ...SPEC, envPass: ['COCKPIT_TEST_NAME=$COCKPIT_TEST_SOURCE'] }, wrapped);
    expect(spawned[0]?.opts?.secretEnv).toEqual({ COCKPIT_TEST_NAME: 'sk-source-value' });
    expect(spawned[0]?.cmd.join(' ')).not.toContain('sk-source-value');
    await session.prompt('env COCKPIT_TEST_NAME');
    expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'sk-source-value' }); // the process itself sees it
  });

  it('an unset source is what the error names, not the name the agent would have seen', async () => {
    vi.stubEnv('COCKPIT_TEST_SOURCE', '');
    await expect(start({ ...SPEC, envPass: ['COCKPIT_TEST_NAME=$COCKPIT_TEST_SOURCE'] })).rejects.toThrow(/COCKPIT_TEST_SOURCE is not set/);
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

  // The agent asks the person something (Claude's AskUserQuestion, for one) as an ACP elicitation: a form of typed fields.
  describe('questions from the agent', () => {
    const thoughts = (events: AgentEvent[]) => events.flatMap((e) => (e.type === 'message' && e.kind === 'thought' ? [e.text] : []));
    const said = (events: AgentEvent[]) => events.flatMap((e) => (e.type === 'message' && e.kind === 'agent' ? [e.text] : []));

    it('initialize advertises forms and still no file or terminal access', async () => {
      const { session, events } = await start();
      await session.prompt('caps');
      const capabilities = JSON.parse(said(events)[0] ?? '{}') as { elicitation?: object };
      expect(capabilities).toMatchObject({ elicitation: { form: {} }, terminal: false, fs: { readTextFile: false, writeTextFile: false } });
      expect(capabilities.elicitation).not.toHaveProperty('url');
    });

    it('a form request becomes a question event with typed fields', async () => {
      const { session, events } = await start();
      const turn = session.prompt('ask-form which color?');
      const question = await questionEvent(events);
      expect(question.title).toBe('which color?');
      const colors = [
        { value: 'red', label: 'Red' },
        { value: 'blue', label: 'Blue' },
      ];
      expect(question.fields).toEqual([
        { name: 'color', label: 'Color', required: true, kind: 'choice', options: colors },
        {
          name: 'toppings',
          label: 'Toppings',
          required: false,
          kind: 'multi',
          options: [
            { value: 'nuts', label: 'Nuts' },
            { value: 'jam', label: 'Jam' },
          ],
        },
        { name: 'note', label: 'Note', description: 'anything else', required: false, kind: 'text' },
        { name: 'count', label: 'How many', required: false, kind: 'number', integer: true },
        { name: 'ok', label: 'Sure', required: false, kind: 'yesno' },
      ]);
      session.answerQuestion(question.requestId, 'decline');
      await turn;
    });

    it('an answer reaches the agent as accept with its content', async () => {
      const { session, events } = await start();
      const turn = session.prompt('ask-form which color?');
      const { requestId } = await questionEvent(events);
      session.answerQuestion(requestId, { color: 'red', toppings: ['jam'], count: 2, ok: true });
      await turn;
      expect(said(events)).toEqual(['response {"action":"accept","content":{"color":"red","toppings":["jam"],"count":2,"ok":true}}']);
      expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
    });

    it('decline answers decline', async () => {
      const { session, events } = await start();
      const turn = session.prompt('ask-form which color?');
      session.answerQuestion((await questionEvent(events)).requestId, 'decline');
      await turn;
      expect(said(events)).toEqual(['response {"action":"decline"}']);
    });

    it('a field of a type the cockpit cannot show declines the whole form and says why', async () => {
      const { session, events } = await start();
      await session.prompt('ask-weird when?');
      expect(events.some((e) => e.type === 'question')).toBe(false);
      expect(said(events)).toEqual(['response {"action":"decline"}']);
      expect(thoughts(events).join('')).toMatch(/cannot show.*field "when".*date-picker/s);
    });

    it('a url request is declined and says why', async () => {
      const { session, events } = await start();
      await session.prompt('ask-url log in please');
      expect(said(events)).toEqual(['response {"action":"decline"}']);
      expect(thoughts(events).join('')).toMatch(/cannot show.*url/s);
    });

    it('answerQuestion refuses an unknown request', async () => {
      const { session } = await start();
      expect(() => session.answerQuestion('ask-99', 'decline')).toThrow(/no pending question ask-99/);
    });

    it('answerQuestion refuses an answer that is not an object of field values: the page that sends it is not trusted', async () => {
      const { session, events } = await start();
      const turn = session.prompt('ask-form which color?');
      const { requestId } = await questionEvent(events);
      for (const answer of ['accept', null, ['red'], 7]) {
        expect(() => session.answerQuestion(requestId, answer as never)).toThrow(/an answer is an object/);
      }
      session.answerQuestion(requestId, 'decline');
      await turn;
    });

    it.each([
      ['a required field that is missing', { note: 'only a note' }, /color is required/],
      ['a field the form does not have', { color: 'red', bogus: 1 }, /no field bogus/],
      ['an option that was not offered', { color: 'green' }, /color: "green" is not one of red, blue/],
      ['an option of a multi-select that was not offered', { color: 'red', toppings: ['jam', 'ham'] }, /toppings: "ham" is not one of nuts, jam/],
      ['text where a number is wanted', { color: 'red', count: 'two' }, /count must be a number/],
      ['a fraction where a whole number is wanted', { color: 'red', count: 1.5 }, /count must be a whole number/],
      ['a number where a yes or no is wanted', { color: 'red', ok: 1 }, /ok must be true or false/],
      ['a list where text is wanted', { color: 'red', note: ['a'] }, /note must be text/],
    ])('an answer with %s is refused and the question stays open', async (_name, answer, message) => {
      const { session, events } = await start();
      const turn = session.prompt('ask-form which color?');
      const { requestId } = await questionEvent(events);
      expect(() => session.answerQuestion(requestId, answer)).toThrow(message);
      session.answerQuestion(requestId, { color: 'blue' }); // still there to be answered
      await turn;
      expect(said(events)).toEqual(['response {"action":"accept","content":{"color":"blue"}}']);
    });

    it('cancel answers every open question as cancelled and the turn ends cancelled', async () => {
      const { session, events } = await start();
      const turn = session.prompt('ask-form which color?');
      const { requestId } = await questionEvent(events);
      await session.cancel();
      await turn;
      expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'cancelled' });
      expect(() => session.answerQuestion(requestId, 'decline')).toThrow(/no pending question/);
    });

    it('closing drops the questions that were open', async () => {
      const { session, events } = await start();
      void session.prompt('ask-form which color?').catch(() => undefined); // it ends with the agent
      const { requestId } = await questionEvent(events);
      await session.close();
      expect(() => session.answerQuestion(requestId, 'decline')).toThrow(/no pending question/);
    });
  });

  describe('token usage', () => {
    it('the turn resolves with the tokens the agent counted, cache reads apart and cache writes taken as input', async () => {
      const { session } = await start();
      expect(await session.prompt('usage 1200 300 800 50')).toEqual({ inputTokens: 1250, outputTokens: 300, cachedReadTokens: 800 });
    });

    it('cache reads counted inside the input and left out of the total, as Gemini CLI reports them, are told apart from the input', async () => {
      const { session } = await start();
      expect(await session.prompt('usage-included 1200 300 800')).toEqual({ inputTokens: 400, outputTokens: 300, cachedReadTokens: 800 });
    });

    it('an agent that gives no total is taken to keep its cache apart from its input', async () => {
      const { session } = await start();
      expect(await session.prompt('usage-bare 1200 300 800')).toEqual({ inputTokens: 1200, outputTokens: 300, cachedReadTokens: 800 });
    });

    it('an agent that reports no cache counts has none', async () => {
      const { session } = await start();
      expect(await session.prompt('usage 10 5')).toEqual({ inputTokens: 10, outputTokens: 5, cachedReadTokens: 0 });
    });

    it('a turn the agent did not count resolves with nothing, whether the agent says null or says nothing', async () => {
      const { session } = await start();
      expect(await session.prompt('usage none')).toBeUndefined();
      expect(await session.prompt('hi')).toBeUndefined();
    });

    it('a counted turn ends with the same done event as any other', async () => {
      const { session, events } = await start();
      await session.prompt('usage 7 3');
      expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
    });
  });

  it('a command that is not an ACP agent fails to start with its stderr', async () => {
    const notAgent: AgentSpec = { id: 'broken', command: process.execPath, args: ['-e', 'console.error("boom: no agent here"); process.exit(3)'] };
    await expect(start(notAgent)).rejects.toThrow(/agent broken .*boom: no agent here/s);
  });
});
