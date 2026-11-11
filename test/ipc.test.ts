import { describe, expect, it, vi } from 'vitest';
import { registerIpc, type IpcMainLike } from '../src/app/main/ipc';
import type { Cockpit, LaneView } from '../src/core/cockpit';

type Listener = Parameters<IpcMainLike['handle']>[1];
type Sender = Parameters<Listener>[0]['sender'];

// Written out on purpose: a new channel has to be added here by hand, as a decision.
const ALLOWED = [
  'cockpit:open',
  'cockpit:lanes',
  'cockpit:startLane',
  'cockpit:prompt',
  'cockpit:answerPermission',
  'cockpit:review',
  'cockpit:fileAt',
  'cockpit:runGate',
  'cockpit:merge',
  'cockpit:reject',
];

function view(id: string): LaneView {
  return { id, agent: 'fake', prompt: 'p', state: 'review', branch: `cockpit/${id}`, claims: [], overlaps: [], log: [] };
}

/** The part of Electron's ipcMain that registerIpc uses. A channel nobody handles fails the way Electron fails it. */
function fakeIpcMain() {
  const listeners = new Map<string, Listener>();
  return {
    handle(channel: string, listener: Listener) {
      listeners.set(channel, listener);
    },
    channels: () => [...listeners.keys()],
    async invoke(channel: string, sender: Sender, ...args: unknown[]) {
      const listener = listeners.get(channel);
      if (listener === undefined) throw new Error(`No handler registered for '${channel}'`);
      return listener({ sender }, ...args);
    },
  };
}

function fakeSender() {
  const sent: [string, unknown][] = [];
  let destroyed = false;
  const sender: Sender = {
    send: (channel, payload) => void sent.push([channel, payload]),
    isDestroyed: () => destroyed,
  };
  return { sender, sent, destroy: () => void (destroyed = true) };
}

function fakeCockpit() {
  const listeners = new Set<(view: LaneView) => void>();
  const cockpit: Cockpit = {
    lanes: vi.fn(() => [view('a1')]),
    onChange: vi.fn((callback) => {
      listeners.add(callback);
      return () => void listeners.delete(callback);
    }),
    startLane: vi.fn(async () => {}),
    prompt: vi.fn(async () => {}),
    answerPermission: vi.fn(),
    review: vi.fn(async () => [{ path: 'hello.txt', status: 'A' as const, patch: '+hi' }]),
    fileAt: vi.fn(async () => 'file text'),
    runGate: vi.fn(async () => ({ ok: true, code: 0, durationMs: 5, tail: 'ok' })),
    merge: vi.fn(async () => ({ merged: true as const, head: 'abc123' })),
    reject: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  return { cockpit, listeners, emit: (changed: LaneView) => listeners.forEach((callback) => callback(changed)) };
}

/** An ipcMain with registerIpc on it, and a cockpit that open hands out. */
function setup() {
  const ipc = fakeIpcMain();
  const fake = fakeCockpit();
  const open = vi.fn(async (_workspace: string) => fake.cockpit);
  const handle = registerIpc(ipc, open);
  return { ipc, fake, open, handle, ...fakeSender() };
}

describe('registerIpc', () => {
  it('registerIpc rejects channels outside the allowlist', async () => {
    const { ipc, sender } = setup();
    expect(ipc.channels().sort()).toEqual([...ALLOWED].sort());
    for (const channel of ['cockpit:close', 'cockpit:constructor', 'cockpit:', 'cockpit:change', 'lanes']) {
      await expect(ipc.invoke(channel, sender)).rejects.toThrow(/No handler registered/);
    }
  });

  it('registerIpc forwards cockpit changes to the renderer that opened it', async () => {
    const { ipc, fake, open, sender, sent, destroy } = setup();
    await ipc.invoke('cockpit:open', sender, '/work/repo');
    expect(open).toHaveBeenCalledExactlyOnceWith('/work/repo');

    fake.emit(view('a1'));
    expect(sent).toEqual([['cockpit:change', view('a1')]]);

    destroy(); // the window is gone: a change must not throw inside the cockpit's emit
    fake.emit(view('a2'));
    expect(sent).toHaveLength(1);
  });

  it('registerIpc sends a flood of changes as the first, then the newest, per lane', async () => {
    vi.useFakeTimers();
    try {
      const { ipc, fake, sender, sent } = setup();
      await ipc.invoke('cockpit:open', sender, '/r');
      const seen = () => sent.map(([, payload]) => `${(payload as LaneView).id}:${(payload as LaneView).prompt}`);

      for (let n = 1; n <= 50; n++) fake.emit({ ...view('a1'), prompt: `p${n}` });
      fake.emit({ ...view('b2'), prompt: 'q1' });
      expect(seen()).toEqual(['a1:p1', 'b2:q1']);

      vi.advanceTimersByTime(50);
      expect(seen()).toEqual(['a1:p1', 'b2:q1', 'a1:p50']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('close drops the changes that are still waiting', async () => {
    vi.useFakeTimers();
    try {
      const { ipc, fake, handle, sender, sent } = setup();
      await ipc.invoke('cockpit:open', sender, '/r');
      fake.emit(view('a1'));
      fake.emit({ ...view('a1'), prompt: 'later' });

      await handle.close();
      vi.advanceTimersByTime(1000);
      expect(sent).toEqual([['cockpit:change', view('a1')]]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('every call before a workspace is open says so', async () => {
    const { ipc, sender } = setup();
    for (const channel of ALLOWED.filter((name) => name !== 'cockpit:open')) {
      await expect(ipc.invoke(channel, sender)).rejects.toThrow('no workspace is open');
    }
  });

  it('open takes one workspace per run, and a failed open can be retried', async () => {
    const { ipc, fake, open, sender } = setup();
    open.mockRejectedValueOnce(new Error('git 2.30 is too old'));
    await expect(ipc.invoke('cockpit:open', sender, '/r')).rejects.toThrow('git 2.30 is too old');
    await expect(ipc.invoke('cockpit:open', sender, 42)).rejects.toThrow(/workspace/);

    const both = await Promise.allSettled([ipc.invoke('cockpit:open', sender, '/r'), ipc.invoke('cockpit:open', sender, '/r')]);
    expect(both.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(String((both[1] as PromiseRejectedResult).reason)).toContain('already open');
    expect(fake.listeners.size).toBe(1);
  });

  it.each([
    ['cockpit:lanes', [], 'lanes', [view('a1')]],
    ['cockpit:startLane', [{ id: 'a1', agent: 'fake', prompt: 'go', claims: ['src'] }], 'startLane', undefined],
    ['cockpit:prompt', ['a1', 'next'], 'prompt', undefined],
    ['cockpit:answerPermission', ['a1', 'req-1', 'allow'], 'answerPermission', undefined],
    ['cockpit:review', ['a1'], 'review', [{ path: 'hello.txt', status: 'A', patch: '+hi' }]],
    ['cockpit:fileAt', ['a1', 'hello.txt', 'lane'], 'fileAt', 'file text'],
    ['cockpit:runGate', ['a1'], 'runGate', { ok: true, code: 0, durationMs: 5, tail: 'ok' }],
    ['cockpit:merge', ['a1'], 'merge', { merged: true, head: 'abc123' }],
    ['cockpit:reject', ['a1'], 'reject', undefined],
  ] as const)('%s hands its arguments to the cockpit in order and returns the result', async (channel, args, method, result) => {
    const { ipc, fake, sender } = setup();
    await ipc.invoke('cockpit:open', sender, '/r');
    expect(await ipc.invoke(channel, sender, ...args)).toEqual(result);
    expect(fake.cockpit[method]).toHaveBeenCalledExactlyOnceWith(...args);
  });

  it('close stops forwarding, closes the cockpit once and leaves nothing open', async () => {
    const { ipc, fake, handle, sender, sent } = setup();
    await handle.close(); // nothing open yet: nothing to do
    await ipc.invoke('cockpit:open', sender, '/r');

    await handle.close();
    expect(fake.cockpit.close).toHaveBeenCalledOnce();
    expect(fake.listeners.size).toBe(0);
    fake.emit(view('a1'));
    expect(sent).toEqual([]);
    await expect(ipc.invoke('cockpit:lanes', sender)).rejects.toThrow('no workspace is open');
  });
});
