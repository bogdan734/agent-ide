import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAgentSession, type AgentEvent, type AgentSession, type AgentSpec, type PermissionEvent } from '../src/core/agent-session';
import { createRunner, type Runner } from '../src/core/runner';

const SPEC: AgentSpec = { id: 'fake', command: process.execPath, args: [new URL('./fixtures/fake-agent.mjs', import.meta.url).pathname] };

type Call = { kind?: string; paths?: string[]; title?: string; options?: string[] };

let dir: string;
let runner: Runner;
let sessions: AgentSession[];

beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'accept-edits-'));
  runner = createRunner({ kind: 'local', path: dir });
  sessions = [];
});

afterEach(async () => {
  await Promise.all(sessions.map((session) => session.close()));
  await runner.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A session on the fake agent in `dir`, with the option as given, and everything it emits. */
async function start(autoAcceptEdits?: true) {
  const session = await startAgentSession({ runner, agent: SPEC, cwd: dir, ...(autoAcceptEdits === undefined ? {} : { autoAcceptEdits }) });
  sessions.push(session);
  const events: AgentEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { session, events };
}

const tool = (call: Call) => `ask-tool ${JSON.stringify(call)}`;
const thoughts = (events: AgentEvent[]) => events.filter((event) => event.type === 'message' && event.kind === 'thought');

async function permissionEvent(events: AgentEvent[]): Promise<PermissionEvent> {
  return vi.waitFor(() => {
    const found = events.find((event): event is PermissionEvent => event.type === 'permission');
    if (found === undefined) throw new Error('no permission event yet');
    return found;
  });
}

const STILL_ASKS: [string, (root: string) => Call][] = [
  ['a command', (root) => ({ kind: 'execute', paths: [join(root, 'a.ts')] })],
  ['a delete inside the lane', (root) => ({ kind: 'delete', paths: [join(root, 'a.ts')] })],
  ['an edit that names no file', () => ({ kind: 'edit', paths: [] })],
  ['an edit of a file outside the lane', (root) => ({ kind: 'edit', paths: [join(dirname(root), 'outside.txt')] })],
  ["an edit of git's own file", (root) => ({ kind: 'edit', paths: [join(root, '.git')] })],
  ['an edit when only allow-always is offered', (root) => ({ kind: 'edit', paths: [join(root, 'a.ts')], options: ['allow_always', 'reject_once'] })],
  [
    'an edit through a link that leads outside',
    (root) => {
      symlinkSync(dirname(root), join(root, 'out'));
      return { kind: 'edit', paths: [join(root, 'out/x.txt')] };
    },
  ],
];

describe('accepting edits without asking', () => {
  it('takes an edit inside the lane, says so, and gives the agent the allow-once option', async () => {
    mkdirSync(join(dir, 'src'));
    const { session, events } = await start(true);
    await session.prompt(tool({ kind: 'edit', paths: [join(dir, 'src/a.ts')], title: 'edit src/a.ts' }));

    expect(events.some((event) => event.type === 'permission')).toBe(false);
    expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'chose allow_once' });
    expect(thoughts(events)).toEqual([{ type: 'message', kind: 'thought', text: 'Accepted without asking, as .cockpit.yml says: edit src/a.ts' }]);
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
  });

  it.each(STILL_ASKS)('still asks for %s', async (_what, call) => {
    const { session, events } = await start(true);
    const turn = session.prompt(tool(call(dir)));
    const request = await permissionEvent(events);
    session.answerPermission(request.requestId, 'reject_once');
    await turn;

    expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'chose reject_once' });
    expect(thoughts(events)).toEqual([]);
  });

  it('asks for the same edit when the option is off, which it is unless the config says so', async () => {
    const { session, events } = await start();
    const turn = session.prompt(tool({ kind: 'edit', paths: [join(dir, 'a.ts')] }));
    const request = await permissionEvent(events);
    session.answerPermission(request.requestId, 'allow_once');
    await turn;

    expect(events).toContainEqual({ type: 'message', kind: 'agent', text: 'chose allow_once' });
    expect(thoughts(events)).toEqual([]);
  });
});
