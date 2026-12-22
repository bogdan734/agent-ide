import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCockpit, type Cockpit, type LaneView } from '../src/core/cockpit';
import { createQueue, type MessageQueue } from '../src/core/queue';
import { createRunner, type Runner } from '../src/core/runner';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

const FAKE_AGENT = new URL('./fixtures/fake-agent.mjs', import.meta.url).pathname;

let repo: TempRepo;
let runner: Runner;
let cockpit: Cockpit;
let queue: MessageQueue;

async function open(o: { parallel?: number; autoApply?: boolean; gate?: string } = {}): Promise<void> {
  repo.write('.cockpit.yml', [`gate: ${JSON.stringify(o.gate ?? 'true')}`, 'agents:', '  fake:', '    command: node', `    args: [${JSON.stringify(FAKE_AGENT)}]`, ''].join('\n'));
  repo.commitAll('cockpit config');
  cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner });
  queue = createQueue(cockpit, { parallel: o.parallel ?? 3, autoApply: () => o.autoApply ?? false });
}

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
});

afterEach(async () => {
  queue?.close();
  await cockpit?.close();
  await runner.close();
  repo.remove();
});

const chats = (): LaneView[] => cockpit.lanes().filter((lane) => lane.readOnly !== true);
const chat = (id: string): LaneView | undefined => cockpit.lanes().find((lane) => lane.id === id);
const sent = (id: string) => (chat(id)?.log ?? []).filter((entry) => entry.type === 'message' && entry.kind === 'user').map((entry) => (entry.type === 'message' ? entry.text : ''));
const texts = () => queue.waiting().map((message) => message.text);
const until = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 20 });

describe('a message with no chat', () => {
  it('starts a task of its own, run by the rules', async () => {
    await open();

    queue.add('edit hello.txt hi');

    await until(() => expect(chat('q1-1')?.state).toBe('gate-ok'));
    expect(texts()).toEqual([]);
    expect(cockpit.runs.runs()).toMatchObject([{ id: 'q1', prompt: 'edit hello.txt hi', preset: 'quick', state: 'review' }]);
  });

  it('waits while as many tasks run as may run at once, and starts when one ends', async () => {
    await open({ parallel: 1 });

    queue.add('ask one');
    queue.add('ask two');
    queue.add('ask three');

    await until(() => expect(chat('q1-1')?.state).toBe('awaiting-permission'));
    expect(texts()).toEqual(['ask two', 'ask three']);
    expect(chats()).toHaveLength(1);

    cockpit.answerPermission('q1-1', chat('q1-1')!.pendingPermission!.requestId, 'allow');
    await until(() => expect(chat('q2-1')?.state).toBe('awaiting-permission'));
    expect(texts()).toEqual(['ask three']);
  });

  it('takes many at once and gets through them all', async () => {
    await open({ parallel: 3 });

    for (let n = 1; n <= 8; n++) queue.add(`edit f${n}.txt ${n}`);

    await until(() => expect(cockpit.runs.runs().filter((run) => run.state === 'review')).toHaveLength(8));
    expect(texts()).toEqual([]);
  });

  it('can be taken out before it starts', async () => {
    await open({ parallel: 1 });
    queue.add('ask one');
    queue.add('edit two.txt 2');
    await until(() => expect(chat('q1-1')?.state).toBe('awaiting-permission'));

    queue.remove(queue.waiting()[0]!.id);

    expect(texts()).toEqual([]);
  });

  it('is not taken by an id that an earlier run of the app used', async () => {
    await open();
    await cockpit.startLane({ id: 'q1-1', agent: 'fake', prompt: 'hello' });

    queue.add('edit x.txt 1');

    await until(() => expect(chat('q2-1')?.state).toBe('gate-ok'));
  });
});

describe('a message in a chat', () => {
  it('waits for the chat to finish its turn, and goes in the order it was sent', async () => {
    await open();
    queue.add('ask first');
    await until(() => expect(chat('q1-1')?.state).toBe('awaiting-permission'));

    queue.add('second', 'q1-1');
    queue.add('third', 'q1-1');
    expect(queue.waiting()).toMatchObject([{ text: 'second', lane: 'q1-1' }, { text: 'third', lane: 'q1-1' }]);
    cockpit.answerPermission('q1-1', chat('q1-1')!.pendingPermission!.requestId, 'allow');

    await until(() => expect(sent('q1-1')).toEqual(['second', 'third']));
    await until(() => expect(chat('q1-1')?.state).toBe('review'));
    expect(texts()).toEqual([]);
  });

  it('keeps one that cannot be sent, with the reason, and goes on with the rest', async () => {
    await open();

    queue.add('hello', 'nowhere');
    queue.add('edit y.txt 1');

    await until(() => expect(queue.waiting()).toMatchObject([{ text: 'hello', lane: 'nowhere', error: 'no such lane: nowhere' }]));
    await until(() => expect(chats()).toHaveLength(1));
  });
});

describe('with auto-apply', () => {
  it('lands a finished task in the project and keeps its chat for the next message', async () => {
    await open({ autoApply: true });

    queue.add('edit hello.txt hi');
    await until(() => expect(chat('q1-1')?.applied).toBe(true));
    expect(readFileSync(`${repo.dir}/hello.txt`, 'utf8')).toBe('hi');

    queue.add('edit more.txt yes', 'q1-1');
    await until(() => expect(existsSync(`${repo.dir}/more.txt`)).toBe(true));
  });

  it('gives a red gate one turn to fix what a follow-up broke, then leaves it for the person', async () => {
    await open({ autoApply: true, gate: 'test ! -f broken.txt' });
    queue.add('edit hello.txt hi');
    await until(() => expect(chat('q1-1')?.applied).toBe(true));

    queue.add('edit broken.txt oh', 'q1-1');

    await until(() => expect(chat('q1-1')?.state).toBe('gate-failed'));
    await until(() => expect(chat('q1-1')?.log.filter((entry) => entry.type === 'done')).toHaveLength(3));
    expect(sent('q1-1').at(-1)).toContain('The gate failed.');
    expect(existsSync(`${repo.dir}/broken.txt`)).toBe(false);
  });
});

describe('changes', () => {
  it('starts what could not start once it is asked to try again', async () => {
    cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner, detect: async () => ({}) });
    queue = createQueue(cockpit, { parallel: 1, autoApply: () => false });
    queue.add('edit hello.txt hi');
    await until(() => expect(queue.waiting()[0]?.error).toMatch(/no agents/));

    cockpit.useAgents({ fake: { id: 'fake', command: 'node', args: [FAKE_AGENT] } });
    queue.retry();

    await until(() => expect(chat('q1-1')?.state).toBe('gate-ok'));
    expect(queue.waiting()).toEqual([]);
  });

  it('tells what is waiting every time it changes', async () => {
    await open({ parallel: 1 });
    const seen: string[][] = [];
    queue.onChange((waiting) => seen.push(waiting.map((message) => message.text)));

    queue.add('ask one');
    queue.add('two');

    await until(() => expect(chat('q1-1')?.state).toBe('awaiting-permission'));
    expect(seen).toContainEqual(['ask one']);
    expect(seen.at(-1)).toEqual(['two']);
  });
});
