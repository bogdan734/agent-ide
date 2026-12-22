import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAgentSession, type AgentEvent, type AgentSession, type PermissionEvent, type QuestionEvent } from '../src/core/agent-session';
import { createCockpit, type Cockpit, type LaneState, type LaneView } from '../src/core/cockpit';
import { createRunner, type Runner } from '../src/core/runner';
import { createWorktreeManager } from '../src/core/worktrees';
import { waitForLaneState } from './helpers/cockpit';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

const FAKE_AGENT = new URL('./fixtures/fake-agent.mjs', import.meta.url).pathname;
// Passes once the lane has a hello*.txt, which the fake agent writes for `edit hello.txt ...`.
const GATE = 'echo checking; ls hello*.txt > /dev/null 2>&1 || { echo "hello.txt is missing"; exit 1; }';

let repo: TempRepo;
let runner: Runner;
let cockpit: Cockpit;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
});

afterEach(async () => {
  await cockpit?.close();
  await runner.close();
  repo.remove();
  vi.unstubAllEnvs();
});

/** Commits a .cockpit.yml with a fake agent (plus the extra keys in `fake`) and a broken one, and opens a cockpit on the repo. */
async function open(startSession?: typeof startAgentSession, using: { gate?: string; runner?: Runner; fake?: string[]; top?: string[]; variables?: (name: string) => string | undefined } = {}): Promise<void> {
  repo.write(
    '.cockpit.yml',
    [
      `gate: ${JSON.stringify(using.gate ?? GATE)}`,
      ...(using.top ?? []),
      'agents:',
      '  fake:',
      '    command: node',
      `    args: [${JSON.stringify(FAKE_AGENT)}]`,
      ...(using.fake ?? []).map((line) => `    ${line}`),
      '  broken:',
      '    command: no-such-agent-binary',
      '',
    ].join('\n'),
  );
  repo.commitAll('cockpit config');
  cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner: using.runner ?? runner, startSession, variables: using.variables });
}

function lane(id: string): LaneView {
  const view = cockpit.lanes().find((l) => l.id === id);
  if (view === undefined) throw new Error(`no lane ${id}`);
  return view;
}

function pendingPermission(id: string): PermissionEvent {
  const request = lane(id).pendingPermission;
  if (request === undefined) throw new Error(`lane ${id} has no pending permission`);
  return request;
}

function pendingQuestion(id: string): QuestionEvent {
  const question = lane(id).pendingQuestion;
  if (question === undefined) throw new Error(`lane ${id} has no pending question`);
  return question;
}

async function laneDir(id: string): Promise<string> {
  const found = (await createWorktreeManager(runner, repo.dir).list()).find((l) => l.id === id);
  if (found === undefined) throw new Error(`no worktree for lane ${id}`);
  return found.path;
}

const waitForState = (id: string, state: LaneState): Promise<LaneView> => waitForLaneState(cockpit, id, state);

const subjects = (): string[] => repo.git(['log', '--format=%s', 'main']).trim().split('\n');

describe('running lanes', () => {
  it('startLane creates a worktree, runs the prompt and ends in review', async () => {
    await open();
    const states: LaneState[] = [];
    cockpit.onChange((changed) => {
      if (states.at(-1) !== changed.state) states.push(changed.state);
    });

    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi there' });

    expect(states).toEqual(['starting', 'running', 'review']);
    expect(lane('a1')).toMatchObject({
      id: 'a1',
      agent: 'fake',
      prompt: 'edit hello.txt hi there',
      state: 'review',
      branch: 'cockpit/a1',
      claims: [],
      overlaps: [],
    });
    const { log } = lane('a1');
    expect(log).toContainEqual({ type: 'tool', id: 'edit-1', title: 'edit hello.txt', status: 'done', path: 'hello.txt' }); // the file, from the lane's root
    expect(log).toContainEqual({ type: 'message', kind: 'agent', text: 'edited hello.txt' });
    expect(log.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
    expect(readFileSync(`${await laneDir('a1')}/hello.txt`, 'utf8')).toBe('hi there');
    expect(existsSync(`${repo.dir}/hello.txt`)).toBe(false); // the main worktree is untouched
    expect((await cockpit.review('a1')).map((change) => change.path)).toEqual(['hello.txt']);
    expect(await cockpit.fileAt('a1', 'hello.txt', 'lane')).toBe('hi there');
  });

  it('keeps a follow-up in the log as the person sent it, before the answer to it, and does not repeat the first task', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' });
    await cockpit.prompt('a1', 'edit hello.txt again');

    const { log } = lane('a1');
    expect(log.filter((entry) => entry.type === 'message' && entry.kind === 'user')).toEqual([{ type: 'message', kind: 'user', text: 'edit hello.txt again' }]);
    const sent = log.findIndex((entry) => entry.type === 'message' && entry.kind === 'user');
    expect(sent).toBeGreaterThan(log.findIndex((entry) => entry.type === 'done')); // after the first turn
    expect(log[sent + 1]).toMatchObject({ type: 'tool' }); // and before what the agent did about it
  });

  it('a permission event moves the lane to awaiting-permission and the answer resumes it', async () => {
    await open();
    const started = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask delete the build folder' });
    const waiting = await waitForState('a1', 'awaiting-permission');

    expect(waiting.pendingPermission).toMatchObject({
      title: 'delete the build folder',
      options: [
        { id: 'allow', kind: 'allow' },
        { id: 'reject', kind: 'reject' },
      ],
    });
    const { requestId } = pendingPermission('a1');
    expect(() => cockpit.answerPermission('a1', 'perm-99', 'allow')).toThrow(/no pending permission/);
    expect(() => cockpit.answerPermission('a1', requestId, 'bogus')).toThrow(/no option/);
    expect(lane('a1').state).toBe('awaiting-permission'); // a bad answer changes nothing
    await expect(cockpit.prompt('a1', 'more')).rejects.toThrow(/awaiting-permission/);

    cockpit.answerPermission('a1', requestId, 'allow');
    expect(lane('a1').state).toBe('running');
    expect(lane('a1').pendingPermission).toBeUndefined();
    await started;
    expect(lane('a1').state).toBe('review');
    expect(lane('a1').log).toContainEqual({ type: 'message', kind: 'agent', text: 'allowed' });
    expect(lane('a1').log.some((event) => event.type === 'permission')).toBe(true);
  });

  it('a cancel answer ends the turn and the lane goes to review', async () => {
    await open();
    const started = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask proceed?' });
    await waitForState('a1', 'awaiting-permission');
    cockpit.answerPermission('a1', pendingPermission('a1').requestId, 'cancel');
    await started;
    expect(lane('a1').state).toBe('review');
    expect(lane('a1').log).toContainEqual({ type: 'done', stopReason: 'cancelled' });
  });

  it('a question moves the lane to awaiting-answer and the answer resumes it', async () => {
    await open();
    const started = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask-form which color?' });
    const waiting = await waitForState('a1', 'awaiting-answer');

    expect(waiting.pendingQuestion).toMatchObject({ title: 'which color?', fields: [{ name: 'color', kind: 'choice', required: true }, { name: 'toppings' }, { name: 'note' }, { name: 'count' }, { name: 'ok' }] });
    const { requestId } = pendingQuestion('a1');
    expect(() => cockpit.answerQuestion('a1', 'ask-99', 'decline')).toThrow(/no pending question/);
    expect(() => cockpit.answerQuestion('a1', requestId, { color: 'green' })).toThrow(/color/);
    expect(lane('a1').state).toBe('awaiting-answer'); // an answer that does not fit changes nothing

    cockpit.answerQuestion('a1', requestId, { color: 'red' });
    expect(lane('a1').state).toBe('running');
    expect(lane('a1').pendingQuestion).toBeUndefined();
    await started;
    expect(lane('a1').state).toBe('review');
    expect(lane('a1').log).toContainEqual({ type: 'message', kind: 'agent', text: 'response {"action":"accept","content":{"color":"red"}}' });
    expect(lane('a1').log.some((event) => event.type === 'question')).toBe(true);
  });

  it('declining a question ends the wait and the agent carries on', async () => {
    await open();
    const started = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask-form which color?' });
    await waitForState('a1', 'awaiting-answer');
    cockpit.answerQuestion('a1', pendingQuestion('a1').requestId, 'decline');
    await started;
    expect(lane('a1').state).toBe('review');
    expect(lane('a1').log).toContainEqual({ type: 'message', kind: 'agent', text: 'response {"action":"decline"}' });
  });

  it('a lane that waits for an answer is busy: no prompt, no gate; rejecting it clears the question', async () => {
    await open();
    const started = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask-form which color?' });
    await waitForState('a1', 'awaiting-answer');
    await expect(cockpit.prompt('a1', 'more')).rejects.toThrow(/awaiting-answer/);
    await expect(cockpit.runGate('a1')).rejects.toThrow(/awaiting-answer/);

    await cockpit.reject('a1');
    await started;
    expect(lane('a1').state).toBe('rejected');
    expect(lane('a1').pendingQuestion).toBeUndefined();
  });

  it('three lanes run concurrently in isolated worktrees', async () => {
    await open();
    const ids = ['a1', 'b2', 'c3'];
    const started = ids.map((id) => cockpit.startLane({ id, agent: 'fake', prompt: 'ask go on?' }));
    await Promise.all(ids.map((id) => waitForState(id, 'awaiting-permission'))); // all three are blocked at once: none waited for another
    for (const id of ids) cockpit.answerPermission(id, pendingPermission(id).requestId, 'allow');
    await Promise.all(started);

    await Promise.all(ids.map((id) => cockpit.prompt(id, `edit ${id}.txt from ${id}`)));

    for (const id of ids) {
      const files = readdirSync(await laneDir(id)).filter((name) => name.endsWith('.txt') && name !== 'a.txt');
      expect(files).toEqual([`${id}.txt`]); // only what this lane's own agent wrote
    }
    expect(new Set(cockpit.lanes().map((l) => l.branch)).size).toBe(3);
    expect(repo.git(['status', '--porcelain'])).toBe('');
  });

  it("overlapping claims show in both lanes' overlaps", async () => {
    await open();
    await Promise.all([
      cockpit.startLane({ id: 'one', agent: 'fake', prompt: 'hi', claims: ['src/a'] }),
      cockpit.startLane({ id: 'two', agent: 'fake', prompt: 'hi', claims: ['src/a/x.ts'] }),
      cockpit.startLane({ id: 'three', agent: 'fake', prompt: 'hi', claims: ['docs'] }),
    ]);
    expect(lane('one').claims).toEqual(['src/a']);
    expect(lane('one').overlaps).toEqual([{ a: 'one', b: 'two', paths: ['src/a/x.ts'] }]);
    expect(lane('two').overlaps).toEqual(lane('one').overlaps);
    expect(lane('three').overlaps).toEqual([]);

    const seen: LaneView[] = [];
    cockpit.onChange((changed) => seen.push(changed));
    await cockpit.reject('two');
    expect(lane('one').overlaps).toEqual([]);
    expect(seen.some((changed) => changed.id === 'one' && changed.overlaps.length === 0)).toBe(true); // the other lane is told
  });

  it('startLane refuses an unknown agent, a duplicate id and a bad claim without creating anything', async () => {
    await open();
    await expect(cockpit.startLane({ id: 'a1', agent: 'nope', prompt: 'hi' })).rejects.toThrow(/unknown agent "nope".*fake/);
    await expect(cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi', claims: ['/etc'] })).rejects.toThrow(/repo-relative/);
    await expect(cockpit.startLane({ id: 'A/1', agent: 'fake', prompt: 'hi', claims: ['src'] })).rejects.toThrow(/invalid lane id/);
    expect(cockpit.lanes()).toEqual([]);
    expect(await createWorktreeManager(runner, repo.dir).list()).toEqual([]);

    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi', claims: ['src'] });
    await expect(cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' })).rejects.toThrow(/already exists/);
    await cockpit.startLane({ id: 'b2', agent: 'fake', prompt: 'hi' });
    expect(lane('a1').overlaps).toEqual([]); // the failed attempts left no claims behind
  });

  it('an agent crash sets failed with the error', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'crash' });
    expect(lane('a1').state).toBe('failed');
    expect(lane('a1').error).toMatch(/exit/);
    await expect(cockpit.prompt('a1', 'again')).rejects.toThrow(/failed/);
    await expect(cockpit.runGate('a1')).rejects.toThrow(/failed/);
  });

  it('a start that fails leaves a failed lane that can be rejected and started again', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'broken', prompt: 'hi' });
    expect(lane('a1').state).toBe('failed');
    expect(lane('a1').error).toMatch(/no-such-agent-binary/);

    await cockpit.reject('a1');
    expect(lane('a1').state).toBe('rejected');
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' });
    expect(lane('a1').state).toBe('review');
    expect(cockpit.lanes()).toHaveLength(1);
  });
});

describe('the log', () => {
  /** A session that plays `script` for every prompt, in place of a real agent; `answers` replaces what the person's answers do. */
  function scripted(
    script: (emit: (event: AgentEvent) => void) => void | Promise<void>,
    answers: Partial<Pick<AgentSession, 'answerPermission' | 'answerQuestion'>> = {},
  ): typeof startAgentSession {
    return async () => {
      const subscribers = new Set<(event: AgentEvent) => void>();
      const unused = (): never => {
        throw new Error('not scripted');
      };
      const session: AgentSession = {
        subscribe: (cb) => {
          subscribers.add(cb);
          return () => {
            subscribers.delete(cb);
          };
        },
        prompt: async () => {
          await script((event) => subscribers.forEach((cb) => cb(event)));
          return undefined;
        },
        answerPermission: answers.answerPermission ?? unused,
        answerQuestion: answers.answerQuestion ?? unused,
        cancel: unused,
        close: async () => undefined,
      };
      return session;
    };
  }

  it('a permission shows before a question, and the lane waits for the question once the permission is answered', async () => {
    let finish!: () => void;
    const turnEnds = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const options: PermissionEvent['options'] = [{ id: 'allow', label: 'Allow', kind: 'allow' }];
    await open(
      scripted(
        async (emit) => {
          emit({ type: 'question', requestId: 'ask-1', title: 'which color?', fields: [] });
          emit({ type: 'permission', requestId: 'perm-1', title: 'delete it', options });
          await turnEnds;
        },
        { answerPermission: () => undefined, answerQuestion: () => undefined },
      ),
    );
    const started = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'go' });
    await waitForState('a1', 'awaiting-permission'); // both are open: the permission is the one shown
    expect(lane('a1').pendingQuestion?.requestId).toBe('ask-1');

    cockpit.answerPermission('a1', 'perm-1', 'allow');
    expect(lane('a1').state).toBe('awaiting-answer');
    cockpit.answerQuestion('a1', 'ask-1', 'decline');
    expect(lane('a1').state).toBe('running');
    finish();
    await started;
    expect(lane('a1').state).toBe('review');
  });

  it('joins message chunks and updates a tool call in place', async () => {
    await open(
      scripted((emit) => {
        emit({ type: 'message', kind: 'agent', text: 'Hel' });
        emit({ type: 'message', kind: 'agent', text: 'lo' });
        emit({ type: 'tool', id: 't1', title: 'run tests', status: 'pending' });
        emit({ type: 'message', kind: 'agent', text: ' there' });
        emit({ type: 'tool', id: 't1', title: 'run tests', status: 'running' });
        emit({ type: 'tool', id: 't1', title: 'run tests', status: 'done' });
        emit({ type: 'message', kind: 'thought', text: 'hm' });
        emit({ type: 'message', kind: 'agent', text: 'x' });
        emit({ type: 'message', kind: 'notice', text: 'accepted a' }); // a line of the cockpit's own is never joined
        emit({ type: 'message', kind: 'notice', text: 'accepted b' });
      }),
    );
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'go' });
    expect(lane('a1').log).toEqual([
      { type: 'message', kind: 'agent', text: 'Hello' },
      { type: 'tool', id: 't1', title: 'run tests', status: 'done' },
      { type: 'message', kind: 'agent', text: ' there' },
      { type: 'message', kind: 'thought', text: 'hm' },
      { type: 'message', kind: 'agent', text: 'x' },
      { type: 'message', kind: 'notice', text: 'accepted a' },
      { type: 'message', kind: 'notice', text: 'accepted b' },
    ]);
  });

  it('keeps the last 500 events', async () => {
    await open(
      scripted((emit) => {
        for (let i = 0; i < 600; i++) emit({ type: 'tool', id: `t${i}`, title: `step ${i}`, status: 'done' });
      }),
    );
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'go' });
    const { log } = lane('a1');
    expect(log).toHaveLength(500);
    expect(log[0]).toMatchObject({ id: 't100' });
    expect(log.at(-1)).toMatchObject({ id: 't599' });
  });
});

describe('gate and merge', () => {
  it('gate failure sets gate-failed with the tail; a follow-up prompt returns the lane to running', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'say nothing useful' }); // writes no file

    const failed = await cockpit.runGate('a1');
    expect(failed).toMatchObject({ ok: false, code: 1, tail: 'checking\nhello.txt is missing' });
    expect(lane('a1')).toMatchObject({ state: 'gate-failed', gate: failed });

    const second = cockpit.prompt('a1', 'edit hello.txt fixed');
    expect(lane('a1').state).toBe('running');
    expect(lane('a1').gate).toBeUndefined(); // the old result described old work
    await second;
    expect(lane('a1').state).toBe('review');

    expect((await cockpit.runGate('a1')).ok).toBe(true);
    expect(lane('a1').state).toBe('gate-ok');
  });

  it('apply gates and lands, and the chat stays with its agent for the next message', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });

    await expect(cockpit.apply('a1')).resolves.toMatchObject({ merged: true });

    expect(lane('a1')).toMatchObject({ state: 'review', applied: true, gate: { ok: true } });
    expect(readFileSync(`${repo.dir}/hello.txt`, 'utf8')).toBe('hi');
    await cockpit.prompt('a1', 'edit hello2.txt two');
    expect(lane('a1')).toMatchObject({ state: 'review' });
    expect(lane('a1').applied).toBeUndefined();
    await cockpit.apply('a1');
    expect(subjects().slice(0, 2)).toEqual(['edit hello2.txt two', 'edit hello.txt hi']);
  });

  it('apply with a red gate lands nothing', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit other.txt x' });

    await expect(cockpit.apply('a1')).resolves.toEqual({ merged: false, reason: 'gate-failed' });

    expect(lane('a1').state).toBe('gate-failed');
    expect(existsSync(`${repo.dir}/other.txt`)).toBe(false);
  });

  it('a turn after apply starts from what other chats have landed since', async () => {
    await open(undefined, { gate: 'true' });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit one.txt 1' });
    await cockpit.apply('a1');
    await cockpit.startLane({ id: 'b1', agent: 'fake', prompt: 'edit two.txt 2' });
    await cockpit.apply('b1');

    await cockpit.prompt('a1', 'hello');

    expect(existsSync(`${await laneDir('a1')}/two.txt`)).toBe(true);
  });

  it('cuts a long task to a short commit subject at a word', async () => {
    await open(undefined, { gate: 'true' });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: `edit long.txt ${'word '.repeat(40)}` });

    await cockpit.apply('a1');

    const [subject] = subjects();
    expect(subject!.length).toBeLessThanOrEqual(73);
    expect(subject).toMatch(/^edit long\.txt( word)+…$/);
  });

  it('merge is refused before gate-ok', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    await expect(cockpit.merge('a1')).rejects.toThrow(/gate/); // never gated
    await cockpit.startLane({ id: 'b2', agent: 'fake', prompt: 'say nothing useful' });
    await cockpit.runGate('b2');
    await expect(cockpit.merge('b2')).rejects.toThrow(/gate/); // gated and failed
    expect(subjects()).toEqual(['cockpit config', 'init']);
  });

  it('merge commits the lane, lands it on the base and closes the agent', async () => {
    const sessions: AgentSession[] = [];
    await open(async (o) => {
      const session = await startAgentSession(o);
      sessions.push(session);
      return session;
    });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi there\nand then some' });
    await cockpit.runGate('a1');
    const dir = await laneDir('a1');

    const result = await cockpit.merge('a1');

    expect(result).toEqual({ merged: true, head: repo.git(['rev-parse', 'main']).trim() });
    expect(lane('a1')).toMatchObject({ state: 'merged', conflicts: undefined });
    expect(repo.read('hello.txt')).toBe('hi there\nand then some');
    expect(subjects()).toEqual(['edit hello.txt hi there', 'cockpit config', 'init']); // the first line of the prompt
    await expect(sessions[0]?.prompt('x')).rejects.toThrow(/closed/);
    await expect(cockpit.prompt('a1', 'more')).rejects.toThrow(/merged/);
    await expect(cockpit.reject('a1')).rejects.toThrow(/merged/);

    expect(existsSync(dir)).toBe(false); // the base has all of it: worktree and branch are gone
    expect(() => repo.git(['rev-parse', '--verify', '--quiet', 'cockpit/a1'])).toThrow();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello2.txt again' }); // so the id is free again
    expect(lane('a1').state).toBe('review');
    expect(cockpit.lanes()).toHaveLength(1);
  });

  it('the gate runs on the lane rebased onto the base, so it judges what would land', async () => {
    await open(undefined, { gate: 'test -f hello.txt && test -f late.txt' }); // passes only with the lane's file and the base's
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    repo.write('late.txt', 'from main\n');
    repo.commitAll('main moves on');

    expect((await cockpit.runGate('a1')).ok).toBe(true);

    expect(lane('a1').state).toBe('gate-ok');
    expect(repo.git(['log', '--format=%s', 'cockpit/a1']).trim().split('\n')).toEqual(['edit hello.txt hi', 'main moves on', 'cockpit config', 'init']);
  });

  it('a conflict with the base stops the gate before it runs and leaves the lane as it was', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt lane version' });
    repo.write('hello.txt', 'main version\n');
    repo.commitAll('main adds hello');
    const mainBefore = repo.git(['rev-parse', 'main']).trim();

    await expect(cockpit.runGate('a1')).rejects.toThrow(/conflicts with main in hello\.txt/);

    expect(lane('a1')).toMatchObject({ state: 'review', conflicts: ['hello.txt'] });
    expect(lane('a1').gate).toBeUndefined();
    expect(repo.git(['rev-parse', 'main']).trim()).toBe(mainBefore);
    expect(await cockpit.fileAt('a1', 'hello.txt', 'lane')).toBe('lane version'); // the work is still there, committed on the lane
    expect(repo.git(['status', '--porcelain'], await laneDir('a1'))).toBe('');
  });

  it('merge gates the lane again when the base moved since its gate, and stops when the two together fail', async () => {
    await open(undefined, { gate: '! { test -f hello.txt && test -f hello2.txt; }' }); // each file alone passes, both together do not
    await Promise.all([
      cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt from a1' }),
      cockpit.startLane({ id: 'b2', agent: 'fake', prompt: 'edit hello2.txt from b2' }),
    ]);
    await Promise.all([cockpit.runGate('a1'), cockpit.runGate('b2')]);
    expect([lane('a1').state, lane('b2').state]).toEqual(['gate-ok', 'gate-ok']);

    expect(await cockpit.merge('a1')).toMatchObject({ merged: true });
    const second = await cockpit.merge('b2');

    expect(second).toEqual({ merged: false, reason: 'gate-failed' });
    expect(lane('b2')).toMatchObject({ state: 'gate-failed', gate: { ok: false } });
    expect(subjects()).toEqual(['edit hello.txt from a1', 'cockpit config', 'init']); // what the gate refused did not land
    expect(existsSync(`${repo.dir}/hello2.txt`)).toBe(false);
  });

  it('merge reports a conflict that appeared after the gate, and the lane returns to review', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt lane version' });
    await cockpit.runGate('a1'); // passes: the base has no hello.txt yet
    repo.write('hello.txt', 'main version\n');
    repo.commitAll('main adds hello');
    const mainBefore = repo.git(['rev-parse', 'main']).trim();

    const result = await cockpit.merge('a1');

    expect(result).toEqual({ merged: false, reason: 'conflict', conflicts: ['hello.txt'] });
    expect(lane('a1')).toMatchObject({ state: 'review', conflicts: ['hello.txt'] });
    expect(lane('a1').gate).toBeUndefined(); // the verdict does not stand once the merge was refused
    expect(repo.git(['rev-parse', 'main']).trim()).toBe(mainBefore);
    expect(repo.read('hello.txt')).toBe('main version\n');
  });

  it('merge lands only what the gate saw: work added after the gate goes through the gate first', async () => {
    await open(undefined, { gate: '! test -f forbidden.txt' });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    await cockpit.runGate('a1');
    repo.write('forbidden.txt', 'added after the gate\n', await laneDir('a1'));

    expect(await cockpit.merge('a1')).toEqual({ merged: false, reason: 'gate-failed' });

    expect(lane('a1').state).toBe('gate-failed');
    expect(subjects()).toEqual(['cockpit config', 'init']);
  });

  it('merge gives up when the base keeps moving under it, with the lane back in review', async () => {
    let moves = 0;
    const racing: Runner = {
      kind: runner.kind,
      shell: (cwd) => runner.shell(cwd),
      spawn: (cmd, o) => runner.spawn(cmd, o),
      close: async () => undefined,
      exec: (cmd, o) => {
        if (cmd[1] === 'merge' && cmd.includes('--ff-only')) {
          repo.write('late.txt', `${moves}\n`); // another merge landing just before this one
          repo.commitAll(`late ${moves++}`);
        }
        return runner.exec(cmd, o);
      },
    };
    await open(undefined, { runner: racing });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    await cockpit.runGate('a1');

    expect(await cockpit.merge('a1')).toEqual({ merged: false, reason: 'base-moved' });

    expect(lane('a1')).toMatchObject({ state: 'review', error: expect.stringMatching(/base branch moved/) });
    expect(lane('a1').gate).toBeUndefined();
    expect(subjects().slice(0, 3)).toEqual(['late 2', 'late 1', 'late 0']); // three tries, each against a base that had moved
    expect(() => repo.git(['merge-base', '--is-ancestor', 'cockpit/a1', 'main'])).toThrow(); // nothing landed
  });

  it('merge reports a dirty base worktree and the lane returns to review', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    await cockpit.runGate('a1');
    repo.write('a.txt', 'edited, not committed\n');

    expect(await cockpit.merge('a1')).toEqual({ merged: false, reason: 'dirty-base' });
    expect(lane('a1').state).toBe('review');
    expect(lane('a1').gate).toBeUndefined();
    expect(lane('a1').error).toMatch(/uncommitted/);

    repo.git(['checkout', '--', 'a.txt']);
    await cockpit.runGate('a1');
    expect(await cockpit.merge('a1')).toMatchObject({ merged: true });
    expect(lane('a1').error).toBeUndefined();
  });

  it('two lanes can be merged at once and land one after the other, the second gated again on the first', async () => {
    const log = `${repo.dir}.gates`;
    await open(undefined, { gate: `echo run >> ${log}; ls hello*.txt > /dev/null` });
    await Promise.all([
      cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt from a1' }),
      cockpit.startLane({ id: 'b2', agent: 'fake', prompt: 'edit hello2.txt from b2' }),
    ]);
    await Promise.all([cockpit.runGate('a1'), cockpit.runGate('b2')]);

    const results = await Promise.all([cockpit.merge('a1'), cockpit.merge('b2')]);

    expect(results.map((r) => r.merged)).toEqual([true, true]);
    expect(subjects()).toEqual(['edit hello2.txt from b2', 'edit hello.txt from a1', 'cockpit config', 'init']);
    expect(repo.read('hello.txt')).toBe('from a1');
    expect(repo.read('hello2.txt')).toBe('from b2');
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(3); // each lane's own gate, and b2's again once a1 had landed
    rmSync(log);
  });
});

describe('two cockpits on one repository', () => {
  it('land their lanes one at a time, the second gated again on the first', async () => {
    let landing = 0;
    let peak = 0;
    const slow: Runner = {
      kind: runner.kind,
      shell: (cwd) => runner.shell(cwd),
      spawn: (cmd, o) => runner.spawn(cmd, o),
      close: async () => undefined,
      exec: async (cmd, o) => {
        if (cmd[1] !== 'merge' || !cmd.includes('--ff-only')) return runner.exec(cmd, o);
        peak = Math.max(peak, ++landing);
        try {
          await new Promise((resolve) => setTimeout(resolve, 150)); // long enough for the other cockpit to be at its own fast-forward
          return await runner.exec(cmd, o);
        } finally {
          landing--;
        }
      },
    };
    await open(undefined, { runner: slow });
    const other = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner: slow });
    try {
      await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt from a1' });
      await other.startLane({ id: 'b2', agent: 'fake', prompt: 'edit hello2.txt from b2' });
      await Promise.all([cockpit.runGate('a1'), other.runGate('b2')]);

      const results = await Promise.all([cockpit.merge('a1'), other.merge('b2')]);

      expect(results.map((result) => result.merged)).toEqual([true, true]);
      expect(peak).toBe(1);
      expect(subjects().slice(0, 2).sort()).toEqual(['edit hello.txt from a1', 'edit hello2.txt from b2']);
      expect(repo.git(['log', '--merges', '--format=%s', 'main']).trim()).toBe(''); // still one straight line
    } finally {
      await other.close();
    }
  });
});

describe('ending lanes', () => {
  it('reject removes the worktree and branch', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi', claims: ['hello.txt'] });
    const dir = await laneDir('a1');

    await cockpit.reject('a1');

    expect(existsSync(dir)).toBe(false);
    expect(() => repo.git(['rev-parse', '--verify', '--quiet', 'cockpit/a1'])).toThrow();
    expect(lane('a1')).toMatchObject({ state: 'rejected' });
    await expect(cockpit.reject('a1')).rejects.toThrow(/rejected/);
  });

  it('reject stops a running lane and that is not a failure', async () => {
    await open();
    const started = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask proceed?' });
    await waitForState('a1', 'awaiting-permission');
    await cockpit.reject('a1');
    await started;
    expect(lane('a1')).toMatchObject({ state: 'rejected' });
    expect(lane('a1').error).toBeUndefined();
  });

  it('close kills sessions and keeps worktrees', async () => {
    const sessions: AgentSession[] = [];
    await open(async (o) => {
      const session = await startAgentSession(o);
      sessions.push(session);
      return session;
    });
    const started = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask proceed?' });
    await waitForState('a1', 'awaiting-permission');
    const dir = await laneDir('a1');

    await cockpit.close();
    await started; // the pending turn ends; closing is not a failure

    expect(lane('a1').state).toBe('awaiting-permission');
    expect(lane('a1').error).toBeUndefined();
    expect(existsSync(dir)).toBe(true);
    await expect(sessions[0]?.prompt('x')).rejects.toThrow(/closed/);
    await expect(cockpit.startLane({ id: 'b2', agent: 'fake', prompt: 'hi' })).rejects.toThrow(/closed/);
  });
});

describe('where keys are looked up', () => {
  it('is handed to every agent process the cockpit starts, for a lane and for a list of chats', async () => {
    const variables = (name: string) => (name === 'COCKPIT_TEST_SHELL_KEY' ? 'sk-from-the-shell' : undefined);
    const started = vi.fn(startAgentSession);
    await open(started, { variables, fake: ['envPass: [COCKPIT_TEST_SHELL_KEY]'] });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'env COCKPIT_TEST_SHELL_KEY' });
    expect(started.mock.calls[0]?.[0].variables).toBe(variables);
    expect(lane('a1').state).toBe('review');
    expect(lane('a1').log).toContainEqual({ type: 'message', kind: 'agent', text: 'sk-from-the-shell' });
    // past the key: what fails now is that this agent keeps no chats
    await expect(cockpit.chats('fake')).rejects.toThrow('does not list its chats');
  });
});

describe('lanes left by an earlier run', () => {
  /** What closing the app and opening it again does: the agents stop, the worktrees stay, a new cockpit opens on the repo. */
  async function restart(startSession?: typeof startAgentSession): Promise<void> {
    await cockpit.close();
    cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner, startSession });
  }

  it('come back in review with their agent, task, claims and changes, but not their transcript', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi\nand then some', claims: ['src/a'] });
    expect(lane('a1').log.length).toBeGreaterThan(0);

    await restart();

    expect(lane('a1')).toMatchObject({
      agent: 'fake',
      prompt: 'edit hello.txt hi', // the first line is what is kept
      state: 'review',
      branch: 'cockpit/a1',
      claims: ['src/a'],
      log: [],
    });
    expect((await cockpit.review('a1')).map((change) => change.path)).toEqual(['hello.txt']);

    await cockpit.startLane({ id: 'b2', agent: 'fake', prompt: 'hi', claims: ['src/a/x.ts'] });
    expect(lane('b2').overlaps).toEqual([{ a: 'a1', b: 'b2', paths: ['src/a/x.ts'] }]); // the old claims still warn
    await expect(cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'again' })).rejects.toThrow(/already exists/);
  });

  it('can be gated and merged with no agent running', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi\nand then some' });
    await restart();

    await cockpit.runGate('a1');
    expect(lane('a1').state).toBe('gate-ok');
    expect(await cockpit.merge('a1')).toMatchObject({ merged: true });

    expect(repo.read('hello.txt')).toBe('hi\nand then some');
    expect(subjects()[0]).toBe('edit hello.txt hi'); // the task kept across the restart is the commit subject
  });

  it('start their agent again in the same worktree on a follow-up prompt', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    const sessions: AgentSession[] = [];
    await restart(async (o) => {
      const session = await startAgentSession(o);
      sessions.push(session);
      return session;
    });
    expect(sessions).toHaveLength(0); // nothing runs until asked

    await cockpit.prompt('a1', 'edit hello2.txt more');
    expect(sessions).toHaveLength(1);
    expect(lane('a1').state).toBe('review');
    expect((await cockpit.review('a1')).map((change) => change.path)).toEqual(['hello.txt', 'hello2.txt']);

    await cockpit.prompt('a1', 'edit hello3.txt again');
    expect(sessions).toHaveLength(1); // the agent that is running is kept
  });

  it('say so when their agent will not start, and keep the work in review', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    await restart(async () => {
      throw new Error('no agent for you');
    });

    await cockpit.prompt('a1', 'more'); // what the agent does shows in the lane, not as a rejection
    expect(lane('a1')).toMatchObject({ state: 'review', error: expect.stringMatching(/no agent for you/) });
    expect((await cockpit.review('a1')).map((change) => change.path)).toEqual(['hello.txt']);
  });

  it('can be rejected, and a prompt says when their agent is no longer configured', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    const dir = await laneDir('a1');
    repo.write('.cockpit.yml', 'gate: "true"\nagents:\n  broken:\n    command: no-such-agent-binary\n');
    repo.commitAll('drop the fake agent');
    await restart();

    await expect(cockpit.prompt('a1', 'more')).rejects.toThrow(/agent "fake".*not configured/);
    expect(lane('a1').state).toBe('review');
    await cockpit.reject('a1');
    expect(existsSync(dir)).toBe(false);
  });

  it('include a lane that was made without a note, as one worked by hand', async () => {
    await open();
    await createWorktreeManager(runner, repo.dir).create('c3', 'main');
    await restart();
    expect(lane('c3')).toMatchObject({ agent: undefined, prompt: '', state: 'review', claims: [] });
  });
});

describe('createCockpit', () => {
  it('config tells what the cockpit would run, for the person to see before anything runs', async () => {
    await open();
    expect(cockpit.config()).toMatchObject({
      gate: GATE,
      base: 'main',
      agents: [
        { name: 'fake', command: 'node', args: [FAKE_AGENT], envPass: [] },
        { name: 'broken', command: 'no-such-agent-binary', args: [], envPass: [] },
      ],
    });
  });

  it('without .cockpit.yml takes the agents it is told to find, and new ones later; a config is never changed that way', async () => {
    const fake = { fake: { id: 'fake', command: 'node', args: [FAKE_AGENT] } };
    cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner, detect: async () => ({}) });
    expect(cockpit.config()).toMatchObject({ detected: true, gate: 'true', agents: [] });
    cockpit.useAgents(fake);
    expect(cockpit.agents().map((agent) => agent.id)).toEqual(['fake']);
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    await waitForState('a1', 'review');
    await cockpit.close();

    await open();
    cockpit.useAgents({ other: { id: 'other', command: 'node', args: [] } });
    expect(cockpit.agents().map((agent) => agent.id)).toEqual(['fake', 'broken']);
  });

  it('rejects git older than 2.38 with a clear error', async () => {
    const old: Runner = {
      kind: 'local',
      shell: () => ({ argv: [] }),
      exec: async () => ({ code: 0, stdout: 'git version 2.30.2\n', stderr: '' }),
      spawn: async () => {
        throw new Error('not used');
      },
      close: async () => undefined,
    };
    await expect(createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner: old })).rejects.toThrow(/2\.38 or newer.*2\.30\.2/);
  });
});

describe('consulting an agent', () => {
  const worktrees = () => createWorktreeManager(runner, repo.dir).list();

  it('answers with the last thing the agent said, from a read-only lane that is gone afterwards', async () => {
    await open();
    const seen: LaneView[] = [];
    cockpit.onChange((view) => seen.push(view));

    expect(await cockpit.consult({ id: 'c1', agent: 'fake', prompt: 'hi' })).toBe('hello world');

    expect(seen.some((view) => view.id === 'c1' && view.readOnly === true && view.state === 'running')).toBe(true); // it showed while it ran
    expect(lane('c1')).toMatchObject({ state: 'rejected', readOnly: true });
    expect(await worktrees()).toEqual([]);
    expect(repo.git(['branch', '--list', 'cockpit/c1'])).toBe('');
  });

  it('rejects every permission request instead of asking the person', async () => {
    await open();
    const states: LaneState[] = [];
    cockpit.onChange((view) => {
      if (view.id === 'c1') states.push(view.state);
    });
    expect(await cockpit.consult({ id: 'c1', agent: 'fake', prompt: 'ask delete the build folder' })).toBe('rejected');
    expect(states).not.toContain('awaiting-permission');
  });

  it('rejects, cleaned up, when the agent cannot start, and says why', async () => {
    await open();
    await expect(cockpit.consult({ id: 'c1', agent: 'broken', prompt: 'hi' })).rejects.toThrow(/no-such-agent-binary/);
    expect(await worktrees()).toEqual([]);
  });

  it('refuses an agent that is not configured and an id that is taken', async () => {
    await open();
    await expect(cockpit.consult({ id: 'c1', agent: 'nobody', prompt: 'hi' })).rejects.toThrow(/unknown agent "nobody"/);
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' });
    await expect(cockpit.consult({ id: 'a1', agent: 'fake', prompt: 'hi' })).rejects.toThrow(/already exists/);
  });

  it('agents lists what .cockpit.yml names, in file order', async () => {
    await open();
    expect(cockpit.agents().map((agent) => agent.id)).toEqual(['fake', 'broken']);
    expect(cockpit.agents()[0]).toMatchObject({ id: 'fake', command: 'node', args: [FAKE_AGENT] });
  });
});

describe('what a lane costs', () => {
  const PRICE = ['price: { input: 3, output: 15, cached: 0.3 }'];

  it('a lane shows what its turns spent, at the price in the config, and adds a follow-up turn', async () => {
    await open(undefined, { fake: PRICE });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'usage 1000000 100000 2000000' });
    expect(lane('a1').cost?.tokens).toEqual({ inputTokens: 1_000_000, outputTokens: 100_000, cachedReadTokens: 2_000_000 });
    expect(lane('a1').cost?.usd).toBeCloseTo(3 + 1.5 + 0.6, 10);
    expect(lane('a1').cost?.uncounted).toEqual([]);

    await cockpit.prompt('a1', 'usage 1000000 0');
    expect(lane('a1').cost?.usd).toBeCloseTo(3 + 1.5 + 0.6 + 3, 10);
  });

  it('a lane has no cost before its first turn has ended', async () => {
    await open(undefined, { fake: PRICE });
    const seen: LaneView[] = [];
    cockpit.onChange((view) => seen.push(view));
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'usage 10 5' });
    expect(seen.filter((view) => view.state !== 'review').every((view) => view.cost === undefined)).toBe(true);
    expect(seen.at(-1)?.cost).toBeDefined();
  });

  it('an agent without a price shows its tokens and says its money is not counted', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'usage 100 50' });
    expect(lane('a1').cost).toEqual({ usd: 0, tokens: { inputTokens: 100, outputTokens: 50, cachedReadTokens: 0 }, uncounted: [{ agent: 'fake', why: 'unpriced' }] });
  });

  it('a local agent costs nothing, whether or not it reports tokens', async () => {
    await open(undefined, { fake: ['tier: local'] });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' });
    expect(lane('a1').cost).toEqual({ usd: 0, tokens: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0 }, uncounted: [] });
  });

  it('a turn the agent did not count marks the lane, and the turns that were counted still add up', async () => {
    await open(undefined, { fake: PRICE });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'usage 1000000 0' });
    await cockpit.prompt('a1', 'hi');
    expect(lane('a1').cost?.usd).toBeCloseTo(3, 10);
    expect(lane('a1').cost?.uncounted).toEqual([{ agent: 'fake', why: 'unreported' }]);
  });

  it('a turn that ends with the agent dead marks the lane too: something was spent that nobody counted', async () => {
    await open(undefined, { fake: PRICE });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'crash' });
    expect(lane('a1')).toMatchObject({ state: 'failed', cost: { uncounted: [{ agent: 'fake', why: 'unreported' }] } });
  });

  it('a consultation shows what it cost before its lane is deleted', async () => {
    await open(undefined, { fake: PRICE });
    const seen: LaneView[] = [];
    cockpit.onChange((view) => seen.push(view));
    await cockpit.consult({ id: 'c1', agent: 'fake', prompt: 'usage 1000000 0' });
    const finished = seen.find((view) => view.id === 'c1' && view.state === 'review');
    expect(finished?.cost?.usd).toBeCloseTo(3, 10);
  });
});

describe('accepting edits without asking', () => {
  /** Opens a cockpit whose config has the `top` lines, and records what every session was started with. */
  async function openRecording(top: string[]) {
    const started: Parameters<typeof startAgentSession>[0][] = [];
    await open(
      async (options) => {
        started.push(options);
        return startAgentSession(options);
      },
      { top },
    );
    return started;
  }

  it('is passed to a lane when .cockpit.yml says so, and never to a consultation', async () => {
    const started = await openRecording(['autoAcceptEdits: true']);
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' });
    await cockpit.consult({ id: 'c1', agent: 'fake', prompt: 'hi' });
    expect(started.map((options) => options.autoAcceptEdits)).toEqual([true, undefined]);
  });

  it('is not passed when .cockpit.yml does not say so', async () => {
    const started = await openRecording([]);
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' });
    expect(started.map((options) => options.autoAcceptEdits)).toEqual([undefined]);
  });

  it('an edit inside the lane goes through without the lane waiting, and a command still waits', async () => {
    await open(undefined, { top: ['autoAcceptEdits: true'] });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' });
    const dir = await laneDir('a1');

    await cockpit.prompt('a1', `ask-tool ${JSON.stringify({ kind: 'edit', paths: [`${dir}/x.txt`] })}`);
    expect(lane('a1').state).toBe('review');
    expect(lane('a1').log).toContainEqual({ type: 'message', kind: 'agent', text: 'chose allow_once' });

    const command = cockpit.prompt('a1', `ask-tool ${JSON.stringify({ kind: 'execute', paths: [`${dir}/x.txt`] })}`);
    await waitForState('a1', 'awaiting-permission');
    cockpit.answerPermission('a1', pendingPermission('a1').requestId, 'reject_once');
    await command;
    expect(lane('a1').log).toContainEqual({ type: 'message', kind: 'agent', text: 'chose reject_once' });
  });
});

describe('the files of a tree', () => {
  const content = async (laneId: string | undefined, path: string) => {
    const read = await cockpit.readFile(laneId, path);
    if (!('text' in read)) throw new Error(`${path} is binary`);
    return read;
  };

  it('lists and reads the repository itself, and a lane with what its agent changed', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });

    expect((await cockpit.tree()).map((entry) => entry.path)).toEqual(['.cockpit.yml', 'a.txt']);
    expect(await cockpit.tree('a1')).toContainEqual({ path: 'hello.txt', change: '?' });
    expect((await content('a1', 'hello.txt')).text).toBe('hi');
    expect((await content(undefined, 'a.txt')).text).toBe('one\n');
  });

  it("saves an edit into an idle lane, after which a passed gate has to run again and the merge lands the edit", async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt hi' });
    await cockpit.runGate('a1');
    expect(lane('a1').state).toBe('gate-ok');

    await cockpit.writeFile('a1', 'hello.txt', 'mine\n', (await content('a1', 'hello.txt')).sha);
    expect(lane('a1').state).toBe('review');
    expect(lane('a1').gate).toBeUndefined();
    await expect(cockpit.merge('a1')).rejects.toThrow(/review/);

    expect(await cockpit.runGate('a1')).toMatchObject({ ok: true });
    await cockpit.merge('a1');
    expect(repo.read('hello.txt')).toBe('mine\n');
  });

  it('refuses to save into a lane whose agent is working', async () => {
    await open();
    const turn = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask wait for me' });
    await waitForState('a1', 'awaiting-permission');
    await expect(cockpit.writeFile('a1', 'a.txt', 'x', 'any')).rejects.toThrow(/cannot edit lane a1 while it is awaiting-permission/);
    cockpit.answerPermission('a1', pendingPermission('a1').requestId, 'reject');
    await turn;
  });
});

describe('shells', () => {
  it('opens a lane a person works by hand: what they write there goes through the gate and lands', async () => {
    await open();
    await cockpit.openLane({ id: 'h1', task: 'say hello', claims: ['hello.txt'] });
    expect(lane('h1')).toMatchObject({ state: 'review', agent: undefined, prompt: 'say hello', claims: ['hello.txt'], log: [] });

    writeFileSync(`${await laneDir('h1')}/hello.txt`, 'hi\n');
    expect((await cockpit.review('h1')).map((file) => file.path)).toEqual(['hello.txt']);
    expect((await cockpit.runGate('h1')).ok).toBe(true);
    expect(await cockpit.merge('h1')).toMatchObject({ merged: true });
    expect(subjects()[0]).toBe('say hello');
    expect(readFileSync(`${repo.dir}/hello.txt`, 'utf8')).toBe('hi\n');
  });

  it('refuses a prompt on a hand lane, and finds it again as a hand lane after a restart', async () => {
    await open();
    await cockpit.openLane({ id: 'h1' });
    await expect(cockpit.prompt('h1', 'do it')).rejects.toThrow('lane h1 is worked by hand: it has no agent');

    await cockpit.close();
    cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner });
    expect(lane('h1')).toMatchObject({ state: 'review', agent: undefined, prompt: '' });
    await expect(cockpit.prompt('h1', 'do it')).rejects.toThrow('worked by hand');
  });

  it('summarizes a lane through the worker in a read-only lane, once per change, and refuses an empty one', async () => {
    const started: string[] = [];
    await open(async (o) => {
      started.push(o.agent.id);
      return startAgentSession(o);
    });
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'edit hello.txt from a1' });
    expect(await cockpit.summarize('a1')).toBe('hello world');
    expect(await cockpit.summarize('a1')).toBe('hello world'); // the change is the same: no second turn
    expect(started).toEqual(['fake', 'fake']);
    expect(cockpit.lanes().filter((l) => l.readOnly).every((l) => l.state === 'rejected')).toBe(true);

    await cockpit.openLane({ id: 'h1' });
    await expect(cockpit.summarize('h1')).rejects.toThrow('lane h1 has changed nothing yet');
  });

  it('gives the login shell of the repository and of a lane, and none for a lane that is not there', async () => {
    await open();
    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'hi' });
    expect(cockpit.shell().cwd).toBe(repo.dir);
    expect(cockpit.shell('a1').cwd).toBe(await laneDir('a1'));
    expect(() => cockpit.shell('nope')).toThrow(/nope/);
  });
});
