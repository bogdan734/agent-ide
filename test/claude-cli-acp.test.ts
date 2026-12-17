// The bridge to Claude Code as the cockpit meets it: the file `npm run build` makes, started by the cockpit's own session
// code, running a fake `claude` from the PATH. Nothing signs in and nothing is spent.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAgentSession, type AgentEvent, type AgentSession, type AgentSpec, type PermissionEvent } from '../src/core/agent-session';
import { createRunner, type Runner } from '../src/core/runner';

const BUILD = new URL('../scripts/build-bridges.mjs', import.meta.url).pathname;
const FAKE = new URL('./fixtures/fake-claude.mjs', import.meta.url).pathname;

let dir: string;
let bundle: string;
let lane: string;
let log: string;
let runner: Runner;
let sessions: AgentSession[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'claude-bridge-'));
  bundle = join(dir, 'claude-cli-acp.mjs');
  execFileSync(process.execPath, [BUILD, 'claude-cli-acp', bundle]);
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(join(dir, 'bin', 'claude'), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  lane = mkdtempSync(join(dir, 'lane-'));
  log = join(lane, '..', `${lane.split('/').pop()}.log`);
  runner = createRunner({ kind: 'local', path: lane });
});
afterEach(async () => {
  await Promise.all(sessions.map((session) => session.close()));
  sessions = [];
  await runner.close();
  vi.unstubAllEnvs();
});

async function start(o: { autoAcceptEdits?: true; path?: string } = {}) {
  const spec: AgentSpec = {
    id: 'claude',
    command: process.execPath,
    args: [bundle],
    env: { PATH: o.path ?? `${join(dir, 'bin')}:${process.env.PATH}`, FAKE_CLAUDE_LOG: log },
  };
  const session = await startAgentSession({ runner, agent: spec, cwd: lane, ...(o.autoAcceptEdits ? { autoAcceptEdits: true as const } : {}) });
  sessions.push(session);
  const events: AgentEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { session, events };
}

const calls = (): string[][] => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
const said = (events: AgentEvent[]) => events.flatMap((event) => (event.type === 'message' && event.kind === 'agent' ? [event.text] : [])).join('');
const asked = (events: AgentEvent[]) =>
  vi.waitFor(() => {
    const found = events.find((event): event is PermissionEvent => event.type === 'permission');
    if (found === undefined) throw new Error('nothing was asked yet');
    return found;
  });

describe('the bundled Claude Code bridge', () => {
  it('streams what claude says, gives its token count, and resumes the same conversation', async () => {
    const { session, events } = await start();
    expect(await session.prompt('say hi')).toEqual({ inputTokens: 30, outputTokens: 5, cachedReadTokens: 100 });
    expect(said(events)).toBe('you said hi');

    await session.prompt('say again');
    const [first, second] = calls();
    const id = first![first!.indexOf('--session-id') + 1];
    expect(second![second!.indexOf('--resume') + 1]).toBe(id);
  });

  it("asks before claude acts, never loads the repository's settings, and hands on its CLAUDE.md", async () => {
    writeFileSync(join(lane, 'CLAUDE.md'), 'be brief');
    const { session } = await start();
    await session.prompt('say hi');

    const [args] = calls();
    const value = (flag: string) => args![args!.indexOf(flag) + 1];
    expect(value('--permission-mode')).toBe('default');
    expect(value('--setting-sources')).toBe('user');
    expect(value('--append-system-prompt-file')).toBe('CLAUDE.md');
    expect(args!.join(' ')).not.toContain('dangerously');
  });

  it('puts a change to the person: a refusal stops it, an allow lets it happen', async () => {
    const { session, events } = await start();
    const refused = session.prompt('write a.txt');
    const first = await asked(events);
    expect(first.title).toBe(`Write ${lane}/a.txt`);
    session.answerPermission(first.requestId, 'reject');
    await refused;
    expect(existsSync(join(lane, 'a.txt'))).toBe(false);
    expect(events).toContainEqual({ type: 'tool', id: 'tool-1', title: `Write ${lane}/a.txt`, status: 'failed' });

    events.length = 0;
    const allowed = session.prompt('write b.txt');
    session.answerPermission((await asked(events)).requestId, 'allow');
    await allowed;
    expect(readFileSync(join(lane, 'b.txt'), 'utf8')).toBe('hi\n');
  });

  it('marks edits so that auto-accept can take them inside the lane', async () => {
    const { session, events } = await start({ autoAcceptEdits: true });
    await session.prompt('write c.txt');
    expect(events.some((event) => event.type === 'permission')).toBe(false);
    expect(readFileSync(join(lane, 'c.txt'), 'utf8')).toBe('hi\n');
  });

  it('says why a turn failed: signed out, a crash, or no claude at all', async () => {
    // a failed turn ends the session, as with any agent: one for each
    await expect((await start()).session.prompt('signedout')).rejects.toThrow('Not logged in · Please run /login');
    await expect((await start()).session.prompt('crash')).rejects.toThrow('boom');

    const nowhere = await start({ path: join(dir, 'nothing') });
    await expect(nowhere.session.prompt('say hi')).rejects.toThrow('claude is not on the PATH');
  });

  it('stops claude when the turn is cancelled', async () => {
    const { session, events } = await start();
    const turn = session.prompt('hang');
    await vi.waitFor(() => expect(said(events)).toBe('hanging'));
    await session.cancel();
    await turn;
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'cancelled' });
  });
});
