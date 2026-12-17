// The bridge as the cockpit meets it: the file `npm run build` makes, started as a process by the cockpit's own session code,
// talking to the local fake of Manus. No key of the owner's and no network beyond this machine.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAgentSession, type AgentEvent, type AgentSession, type AgentSpec, type PermissionEvent } from '../src/core/agent-session';
import { createRunner, type Runner } from '../src/core/runner';
import { startFakeManus, type FakeManus, type FakeScript } from './fixtures/fake-manus';

const KEY = 'sk-process-test-key';
const BUILD = new URL('../scripts/build-bridges.mjs', import.meta.url).pathname;

let dir: string;
let bundle: string;
let runner: Runner;
let fake: FakeManus | undefined;
let sessions: AgentSession[];

beforeAll(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'manus-process-'));
  bundle = join(dir, 'manus-acp.mjs');
  execFileSync(process.execPath, [BUILD, 'manus-acp', bundle]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  runner = createRunner({ kind: 'local', path: dir });
  sessions = [];
  vi.stubEnv('FAKE_MANUS_KEY', KEY);
});
afterEach(async () => {
  await Promise.all(sessions.map((session) => session.close()));
  await runner.close();
  await fake?.close();
  fake = undefined;
  vi.unstubAllEnvs();
});

/** A session on the bundled bridge, whose key reaches it through envPass the way a `.cockpit.yml` would give it. */
async function start(script: FakeScript | FakeScript['message']) {
  fake = await startFakeManus({ key: KEY, script: typeof script === 'function' ? { message: script } : script });
  const spec: AgentSpec = {
    id: 'manus',
    command: process.execPath,
    args: [bundle],
    env: { MANUS_API_URL: fake.url },
    envPass: ['MANUS_API_KEY=$FAKE_MANUS_KEY'],
  };
  const session = await startAgentSession({ runner, agent: spec, cwd: dir });
  sessions.push(session);
  const events: AgentEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { session, events, fake };
}

describe('the bundled Manus bridge', () => {
  it('answers a prompt through the cockpit session, with the key arriving by envPass', async () => {
    const { session, events, fake } = await start((task) => {
      task.say('from Manus');
      task.status('stopped');
    });
    expect(await session.prompt('hello')).toBeUndefined(); // Manus counts credits, not tokens: nothing to meter
    expect(events).toEqual([
      { type: 'message', kind: 'agent', text: 'from Manus' },
      { type: 'done', stopReason: 'end_turn' },
    ]);
    expect(fake.of('task.create')[0]?.key).toBe(KEY);
  });

  it('puts an action Manus waits on to the person as a permission request, and carries out their answer', async () => {
    const { session, events, fake } = await start({
      message: (task) => {
        const target = task.push('tool_used', { tool: 'gmail', params: { to: 'a@example.com' } });
        task.status('waiting', {
          waiting_for_event_id: target.id,
          waiting_for_event_type: 'gmailSendAction',
          waiting_description: 'Send email to a@example.com',
          confirm_input_schema: { type: 'object', properties: { accept: { type: 'boolean' } }, required: ['accept'] },
        });
      },
      confirm: (task) => {
        task.say('Sent');
        task.status('stopped');
      },
    });
    const turn = session.prompt('mail them');
    const asked = await vi.waitFor(() => {
      const found = events.find((event): event is PermissionEvent => event.type === 'permission');
      if (found === undefined) throw new Error('no permission request yet');
      return found;
    });
    expect(asked.title).toBe('Send email to a@example.com');
    session.answerPermission(asked.requestId, 'allow');
    await turn;

    expect(fake.of('task.confirmAction')[0]?.body).toMatchObject({ input: { accept: true } });
    expect(events.at(-2)).toEqual({ type: 'message', kind: 'agent', text: 'Sent' });
  });

  it('cancel from the cockpit stops the task in Manus', async () => {
    const { session, events, fake } = await start((task) => task.status('running'));
    const turn = session.prompt('long job');
    await vi.waitFor(() => expect(fake.of('task.listMessages').length).toBeGreaterThanOrEqual(1)); // the bridge polls every 3 s: one poll shows it is waiting
    await session.cancel();
    await turn;
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'cancelled' });
    expect(fake.of('task.stop')).toHaveLength(1);
  });

  it('closing the session while Manus is still working stops the task before the process goes', async () => {
    const { session, fake } = await start((task) => task.status('running'));
    const turn = session.prompt('long job').catch(() => undefined);
    await vi.waitFor(() => expect(fake.of('task.listMessages').length).toBeGreaterThanOrEqual(1)); // the bridge polls every 3 s: one poll shows it is waiting
    await session.close();
    await turn;
    await vi.waitFor(() => expect(fake.of('task.stop')).toHaveLength(1));
  });

  describe('started wrongly', () => {
    const run = (env: Record<string, string>) => spawnSync(process.execPath, [bundle], { env, encoding: 'utf8', input: '', timeout: 10_000 });

    it('says that the key is missing, and sends nothing to the protocol', () => {
      const result = run({});
      expect(result.status).toBe(1);
      expect(result.stderr).toBe('manus: MANUS_API_KEY is not set\n');
      expect(result.stdout).toBe('');
    });

    it('refuses a profile it does not know, without repeating it', () => {
      const result = run({ MANUS_API_KEY: KEY, MANUS_AGENT_PROFILE: 'bogus-profile' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('MANUS_AGENT_PROFILE must be standard, lite, max');
      expect(result.stderr).not.toContain('bogus-profile');
      expect(result.stdout).toBe('');
    });

    it('refuses an address that would send the key over plain http to another host', () => {
      const result = run({ MANUS_API_KEY: KEY, MANUS_API_URL: 'http://api.example.com' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('the address must be https');
      expect(result.stderr).not.toContain(KEY);
    });
  });
});
