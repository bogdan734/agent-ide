// The bridge to Claude Code as the cockpit meets it: the file `npm run build` makes, started by the cockpit's own session
// code, running a fake `claude` from the PATH. Nothing signs in and nothing is spent.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeTool } from '../src/claude-cli-acp/tools';
import { createCockpit } from '../src/core/cockpit';
import { isolateGit, makeRepo } from './helpers/repo';
import { listAgentChats, startAgentSession, type AgentEvent, type AgentSession, type AgentSpec, type PermissionEvent } from '../src/core/agent-session';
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
    expect(events).toContainEqual({ type: 'tool', id: 'tool-1', title: `Write ${lane}/a.txt`, status: 'failed', path: `${lane}/a.txt` });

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

/** A transcript as Claude Code keeps it: one folder per working directory, named for its path, one JSON line per entry. */
function transcript(config: string, cwd: string, id: string, entries: object[], modified: Date): void {
  const folder = join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${id}.jsonl`);
  writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n'));
  utimesSync(file, modified, modified);
}
const user = (content: unknown, more: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...more });
const answer = (text: string) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text }] } });

const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';

describe('the chats of Claude Code', () => {
  const chats = () => {
    const config = mkdtempSync(join(dir, 'config-'));
    transcript(config, lane, OLD, [user('<command-name>/clear</command-name>'), user('note', { isMeta: true }), user('fix the parser'), answer('fixed')], new Date('2026-12-01'));
    transcript(config, `${lane}/.cockpit/worktrees/a1`, NEW, [user([{ type: 'text', text: 'write the docs' }]), user([{ type: 'tool_result', content: 'x' }]), answer('written')], new Date('2026-12-02'));
    transcript(config, `${lane}-other`, '33333333-3333-4333-8333-333333333333', [user('not this repository')], new Date('2026-12-03'));
    return config;
  };
  const spec = (config: string): AgentSpec => ({ id: 'claude', command: process.execPath, args: [bundle], env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, FAKE_CLAUDE_LOG: log, CLAUDE_CONFIG_DIR: config } });

  it('are listed for the repository and its lanes, newest first, by their first real message', async () => {
    const listed = await listAgentChats({ runner, agent: spec(chats()), cwd: lane });
    expect(listed).toEqual([
      { id: NEW, title: 'write the docs', updatedAt: '2026-12-02T00:00:00.000Z' },
      { id: OLD, title: 'fix the parser', updatedAt: '2026-12-01T00:00:00.000Z' },
    ]);
  });

  it('start a lane that shows the history, then the new task, then the answer', async () => {
    isolateGit();
    const repo = makeRepo();
    const config = mkdtempSync(join(dir, 'config-'));
    transcript(config, repo.dir, OLD, [user('fix the parser'), answer('fixed'), answer('and tested')], new Date('2026-12-01'));
    const env = { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, FAKE_CLAUDE_LOG: log, CLAUDE_CONFIG_DIR: config };
    repo.write('.cockpit.yml', `gate: "true"\nagents:\n  claude:\n    command: ${JSON.stringify(process.execPath)}\n    args: [${JSON.stringify(bundle)}]\n    env: ${JSON.stringify(env)}\n`);
    repo.commitAll('config');
    const cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir } });
    try {
      expect(await cockpit.chats('claude')).toEqual([{ id: OLD, title: 'fix the parser', updatedAt: '2026-12-01T00:00:00.000Z' }]);
      await cockpit.startLane({ id: 'a1', agent: 'claude', prompt: 'say go on', chat: OLD });
      const lane = cockpit.lanes()[0]!;
      expect(lane).toMatchObject({ resumed: true, state: 'review' });
      expect(lane.log.map((entry) => entry.type === 'message' && `${entry.kind}: ${entry.text}`).filter(Boolean)).toEqual([
        'user: fix the parser',
        'agent: fixed\n\nand tested',
        'user: say go on',
        'agent: you said go on',
      ]);
    } finally {
      await cockpit.close();
      repo.remove();
      vi.unstubAllEnvs();
    }
  });

  it('continue in a session: the history shows, and claude resumes a copy of the chat', async () => {
    const config = chats();
    const session = await startAgentSession({ runner, agent: spec(config), cwd: lane, chat: OLD });
    sessions.push(session);
    const events: AgentEvent[] = [];
    session.subscribe((event) => events.push(event));
    expect(events.map((event) => event.type === 'message' && `${event.kind}: ${event.text}`)).toEqual(['user: fix the parser', 'agent: fixed']);

    await session.prompt('say go on');
    await session.prompt('say again');
    const [first, second] = calls();
    expect(first![first!.indexOf('--resume') + 1]).toMatch(new RegExp(`${OLD}\\.jsonl$`));
    expect(first).toContain('--fork-session');
    expect(second![second!.indexOf('--resume') + 1]).toBe('forked'); // the id claude gave the copy
    expect(second).not.toContain('--fork-session');
  });
});

describe('what the person is asked to allow', () => {
  it('says when a command would run outside the sandbox', () => {
    expect(describeTool('Bash', { command: 'npm i' }).title).toBe('Run: npm i');
    expect(describeTool('Bash', { command: 'npm i', dangerouslyDisableSandbox: true }).title).toBe('Run outside the sandbox: npm i');
  });
});
