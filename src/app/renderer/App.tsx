import { useEffect, useRef, useState } from 'react';
import type { Account, CockpitApi, ConfigSummary, FileChange, FolderView, LaneState, LaneView, MenuAction, MenuCommand, Note, QueuedMessage, RunView, Settings, StartRunRequest, TreeEntry } from '../shared/ipc';
import { Accounts } from './Accounts';
import { AgentSetup } from './AgentSetup';
import { laneNews, runNews, tell } from './attention';
import { ChatList } from './ChatList';
import { DiffView } from './DiffView';
import { Dock, type PanelId, type Panels } from './Dock';
import { EditorPane, EditorTabs } from './EditorPane';
import { FileTree } from './FileTree';
import { groupChats, runWriters } from './chats';
import { LaneDetail } from './LaneDetail';
import { messageOf } from './message';
import { Palette, type PaletteItem } from './Palette';
import { PermissionDialog } from './PermissionDialog';
import { NewRepository } from './NewRepository';
import { folderName } from './places';
import { QuestionDialog } from './QuestionDialog';
import { QueuedList } from './QueuedList';
import { RunPanel } from './RunPanel';
import { MOD, useShortcuts } from './shortcuts';
import { StartLane, type NewLane } from './StartLane';
import { StartRun } from './StartRun';
import { StatusBar } from './StatusBar';
import { TerminalPanel } from './TerminalPanel';
import { titleOf } from './title';
import { ToolStrip } from './ToolStrip';
import { TrustPrompt } from './TrustPrompt';
import { useEditorTabs, type Tab } from './useEditorTabs';
import { useTerminals } from './useTerminals';
import { Welcome } from './Welcome';
import { speak, speaking, spokenBy, t } from '../shared/text';

// A lane has a diff to look at once its agent is done with a turn (the cockpit's IDLE_STATES).
const REVIEWABLE: LaneState[] = ['review', 'gate-ok', 'gate-failed'];
const RUNNING: LaneState[] = ['starting', 'running', 'gating'];
// Leaving a folder stops these lanes' agents, so it asks first.
const WORKING: LaneState[] = [...RUNNING, 'awaiting-permission', 'awaiting-answer'];

function upsert<T extends { id: string }>(items: T[], view: T): T[] {
  return items.some((item) => item.id === view.id) ? items.map((item) => (item.id === view.id ? view : item)) : [...items, view];
}

/** The first run id of the form r1, r2, ... that is not taken. */
function nextRunId(runs: RunView[]): string {
  let n = 1;
  while (runs.some((run) => run.id === `r${n}`)) n++;
  return `r${n}`;
}

/** The first lane id of the form a1, a2, ... that the cockpit would take: the id of a merged or rejected lane is free again. */
function nextLaneId(lanes: LaneView[], runs: RunView[]): string {
  // an auto lane is a run of this id, and run ids are never used twice
  const taken = new Set([...lanes.filter((lane) => lane.state !== 'merged' && lane.state !== 'rejected').map((lane) => lane.id), ...runs.map((run) => run.id)]);
  let n = 1;
  while (taken.has(`a${n}`)) n++;
  return `a${n}`;
}

/** The window: a workbench on one folder at a time. Leaving it starts a fresh one, which may open another. */
export function App({ api }: { api: CockpitApi }) {
  const [visit, setVisit] = useState<{ n: number; next?: string }>({ n: 0 });
  return <Workbench key={visit.n} api={api} next={visit.next} onLeave={(next) => setVisit(({ n }) => ({ n: n + 1, next }))} />;
}

function Workbench({ api, next, onLeave }: { api: CockpitApi; next?: string; onLeave(next?: string): void }) {
  const [config, setConfig] = useState<ConfigSummary>(); // known once a workspace is open
  const [settings, setSettings] = useState<Settings>({ bypass: false, autoApply: false, language: 'system' }); // the app's own switches, the same in every folder
  const [queued, setQueued] = useState<QueuedMessage[]>([]); // the messages that have not started
  const [recent, setRecent] = useState<string[]>([]);
  const [sshHosts, setSshHosts] = useState<string[]>([]);
  const [noGit, setNoGit] = useState<FolderView>(); // a folder that needs a git repository first
  const [palette, setPalette] = useState<'commands' | 'files'>();
  const [found, setFound] = useState<TreeEntry[]>(); // the files Go to File picks from
  const [follow, setFollow] = useState(false); // the editor opens what the lane's agent works on
  const [notes, setNotes] = useState<Note[]>([]);
  const [notesVersion, setNotesVersion] = useState(0); // raised to read the notes again
  const [openPath, setOpenPath] = useState('');
  const [opening, setOpening] = useState(false);
  // A workspace whose config the person has not trusted yet: nothing is open until they say so.
  const [pending, setPending] = useState<{ workspace: string; config: ConfigSummary }>();
  const [lanes, setLanes] = useState<LaneView[]>([]);
  const [selected, setSelected] = useState<string>();
  const [subPicked, setSubPicked] = useState(false); // the lane selected was picked as a sub-chat
  const [form, setForm] = useState<'closed' | 'editing' | 'starting'>('closed');
  const [message, setMessage] = useState(''); // what is being written in the box new work starts from
  const toSend = useRef<string | undefined>(undefined); // sent from the first screen: it goes once the workspace is open
  const awaited = useRef<{ text: string; since: number } | undefined>(undefined); // a task sent, whose chat is to open
  const [runs, setRuns] = useState<RunView[]>([]);
  const [selectedRun, setSelectedRun] = useState<string>();
  const [runForm, setRunForm] = useState<'closed' | 'editing' | 'starting'>('closed');
  // The changes come with the lane they were loaded for, so another lane's never show under this one.
  const [loaded, setLoaded] = useState<{ laneId: string; files: FileChange[] }>();
  const [problem, setProblem] = useState<string>();
  const [setup, setSetup] = useState(false); // the add-agent window, which needs no workspace
  const [accountsShown, setAccountsShown] = useState(false); // neither does the accounts window
  const [accounts, setAccounts] = useState<Account[]>();
  const [signingIn, setSigningIn] = useState<string>(); // the service whose sign-in runs in the terminal
  const [sidebar, setSidebar] = useState(true);
  const [changesShown, setChangesShown] = useState(true);
  const [reveal, setReveal] = useState<{ id: PanelId }>(); // the panel asked to the front
  // The tree comes with the lane it was listed for, as the changes do; a save raises `filesVersion` to read both again.
  const [tree, setTree] = useState<{ scope: string | undefined; entries: TreeEntry[] }>();
  const [filesVersion, setFilesVersion] = useState(0);
  const editor = useEditorTabs(api, () => setFilesVersion((version) => version + 1));
  const terminals = useTerminals(api);
  const [terminalShown, setTerminalShown] = useState(false);
  // The lane whose start the form is waiting on: the form closes when that lane first shows up. The same for a run.
  const starting = useRef<string | undefined>(undefined);
  const startingRun = useRef<string | undefined>(undefined);
  // What the listeners below compare a change with, and where a notification's click leads.
  const lanesNow = useRef(lanes);
  lanesNow.current = lanes;
  const runsNow = useRef(runs);
  runsNow.current = runs;
  const showNow = useRef<(what: { lane?: string; run?: string }) => void>(() => {});

  useEffect(
    () =>
      api.onChange((view) => {
        const before = lanesNow.current.find((lane) => lane.id === view.id);
        lanesNow.current = upsert(lanesNow.current, view);
        const inRun = runsNow.current.some((run) => run.steps.some((step) => step.lane === view.id));
        tell(laneNews(before, view, inRun), () => showNow.current({ lane: view.id }));
        setLanes((current) => upsert(current, view));
        if (starting.current === view.id) {
          starting.current = undefined;
          setForm('closed');
          setMessage('');
          setSelected(view.id);
          if (view.agent === undefined) setTerminalShown(true); // that is where the person works in it
        }
      }),
    [api],
  );

  useEffect(
    () =>
      api.onRunChange((view) => {
        const before = runsNow.current.find((run) => run.id === view.id);
        runsNow.current = upsert(runsNow.current, view);
        tell(runNews(before, view), () => showNow.current({ run: view.id }));
        setRuns((current) => upsert(current, view));
        if (startingRun.current === view.id) {
          startingRun.current = undefined;
          setRunForm('closed');
          setForm('closed'); // an auto lane is started from the lane form
          setSelectedRun(view.id);
          setSelected(undefined);
        }
      }),
    [api],
  );

  // A page that loads while a workspace is open (a reload) finds it again, with the lanes as they are now.
  useEffect(() => {
    let stale = false;
    const restore = async () => {
      const found = await api.workspace();
      if (found === undefined) return next === undefined ? undefined : openFolder(next);
      const [existing, existingRuns, waiting] = await Promise.all([api.lanes(), api.runs(), api.queued()]);
      if (stale) return;
      setLanes(existing);
      setRuns(existingRuns);
      setQueued(waiting);
      setOpenPath(found.workspace);
      setConfig(found.config);
    };
    restore().catch((error: unknown) => void (!stale && setProblem(messageOf(error))));
    return () => {
      stale = true;
    };
  }, [api]);

  const grouped = groupChats(runs, lanes);
  const chosen = selected ?? (selectedRun === undefined ? undefined : grouped.runs.get(selectedRun));
  // a chat shows whoever answers it now; a sub-chat that was picked shows itself
  const current = lanes.find((lane) => lane.id === (chosen === undefined || subPicked ? chosen : (grouped.answering.get(chosen) ?? chosen)));
  const currentId = current?.id;
  // The list of chats: work as it is asked for, not the attempts and the helpers that did it.
  const listed = lanes.filter((lane) => !grouped.hidden.has(lane.id));
  const listedRuns = runs.filter((candidate) => !grouped.runs.has(candidate.id));
  useEffect(() => {
    if (currentId === undefined) return setNotes([]);
    api.notes(currentId).then(setNotes, (error: unknown) => setProblem(messageOf(error)));
  }, [api, currentId, notesVersion]);
  const changeNotes = (call: Promise<unknown>) => run(call.then(() => setNotesVersion((version) => version + 1)));

  // the newest tool call that names a file in the lane on screen; its status too, so a finished edit is read again
  const touched = current?.log.findLast((entry) => entry.type === 'tool' && entry.path !== undefined && !entry.path.startsWith('/'));
  const followed = touched?.type === 'tool' ? `${currentId}:${touched.id}:${touched.status}` : undefined;
  useEffect(() => {
    if (!follow || touched?.type !== 'tool' || touched.path === undefined || currentId === undefined) return;
    editor.open(currentId, touched.path);
    editor.refresh(currentId);
  }, [follow, followed]);
  const reviewable = current !== undefined && REVIEWABLE.includes(current.state);
  const files = loaded !== undefined && loaded.laneId === currentId ? loaded.files : undefined; // undefined while loading
  useEffect(() => {
    if (currentId === undefined || !reviewable) {
      setLoaded(undefined);
      return;
    }
    let stale = false;
    api.review(currentId).then(
      (changes) => void (!stale && setLoaded({ laneId: currentId, files: changes })),
      (error: unknown) => void (!stale && setProblem(messageOf(error))),
    );
    return () => {
      stale = true;
    };
  }, [api, currentId, reviewable, filesVersion]);

  // The files on screen are the lane's while its worktree is there, and the repository's otherwise.
  const scope = current !== undefined && current.state !== 'merged' && current.state !== 'rejected' && current.readOnly !== true ? current.id : undefined;
  useEffect(() => {
    if (config === undefined || !sidebar) return;
    let stale = false;
    api.tree(scope).then(
      (entries) => void (!stale && setTree({ scope, entries })),
      (error: unknown) => void (!stale && setProblem(messageOf(error))),
    );
    return () => {
      stale = true;
    };
  }, [api, config, sidebar, scope, current?.state, filesVersion]);
  // A finished turn changed files: the open ones without unsaved edits are read again.
  useEffect(() => {
    if (currentId !== undefined && reviewable) editor.refresh(currentId);
  }, [currentId, current?.state]);

  // The terminal on screen: of the lane there, of the repository, or of home before a workspace is open.
  const terminalKey = config === undefined ? 'home' : scope === undefined ? 'repo' : `lane:${scope}`;
  useEffect(() => {
    if (terminalShown) terminals.open(terminalKey, scope);
  }, [terminalShown, terminalKey]);
  const terminalTitle = config === undefined ? t('home') : scope === undefined ? t('repository') : t('this chat');
  const terminalPanel = terminalShown && (
    <TerminalPanel
      title={terminalTitle}
      shell={terminals.shells.find((shell) => shell.key === terminalKey)}
      attach={terminals.attach}
      onInput={terminals.input}
      onResize={terminals.resize}
      onRestart={() => terminals.open(terminalKey, scope)}
      onHide={() => setTerminalShown(false)}
    />
  );

  /** Looks again at what is signed in; an open folder with no config takes the agents found. */
  const checkAccounts = () =>
    api.accounts().then(
      (found) => {
        setAccounts(found.accounts);
        if (found.config !== undefined) setConfig(found.config);
        setSigningIn((id) => (found.accounts.some((account) => account.id === id && account.state === 'ready') ? undefined : id));
      },
      (error: unknown) => setProblem(messageOf(error)),
    );
  // a sign-in often happens in a browser: coming back to the window is when it shows
  useEffect(() => {
    if (accountsShown) void checkAccounts();
    if (!accountsShown && signingIn === undefined) return;
    const look = () => void checkAccounts();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [accountsShown, signingIn]);

  const signIn = (command: string, service: string) => {
    setAccountsShown(false);
    setTerminalShown(true);
    terminals.type(terminalKey, scope, command);
    if (command.endsWith('\r')) setSigningIn(service);
  };
  const accountsWindow = accountsShown && (
    <Accounts server={openPath.startsWith('ssh://')} accounts={accounts} onRun={signIn} onCheck={() => void checkAccounts()} onClose={() => setAccountsShown(false)} />
  );

  /** Runs a call the page does not wait for: a failure shows, success shows through the lane's own changes. */
  const run = (call: Promise<unknown>) => {
    setProblem(undefined);
    call.catch((error: unknown) => setProblem(messageOf(error)));
  };

  /** Sends a task of its own; its chat opens once it has one. */
  const sendTask = (text: string) => {
    awaited.current = { text, since: Date.now() };
    run(api.send(text));
  };

  const open = async (workspace: string, approved?: string) => {
    setOpening(true);
    setProblem(undefined);
    setPending(undefined);
    try {
      const result = await (approved === undefined ? api.open(workspace) : api.open(workspace, approved));
      if (!result.trusted) {
        setPending({ workspace, config: result.config });
        return;
      }
      const [existing, existingRuns] = await Promise.all([api.lanes(), api.runs()]);
      setLanes(existing);
      setRuns(existingRuns);
      setOpenPath(workspace);
      setConfig(result.config);
      const first = toSend.current;
      if (first !== undefined) {
        toSend.current = undefined;
        setMessage('');
        sendTask(first);
      }
    } catch (error) {
      toSend.current = undefined; // it stays in the box
      setProblem(messageOf(error));
    } finally {
      setOpening(false);
    }
  };

  /** Opens a folder: straight away when it is a repository, else after a click that starts one. */
  const openFolder = async (workspace: string) => {
    setProblem(undefined);
    setNoGit(undefined);
    setOpening(true);
    try {
      const folder = await api.inspect(workspace);
      if (folder.git) await open(folder.workspace);
      else setNoGit(folder);
    } catch (error) {
      toSend.current = undefined;
      setProblem(messageOf(error));
    } finally {
      setOpening(false);
    }
  };

  const leave = async (to?: string) => {
    const working = lanes.some((lane) => WORKING.includes(lane.state)) || queued.length > 0;
    if (working && !window.confirm(t('Agents are working or messages are waiting here. Stop them and leave? Lanes stay in the repository; waiting messages are lost.'))) return;
    await api.closeWorkspace();
    onLeave(to);
  };

  /** Another folder: from the start screen it opens here, from an open one the window leaves first. */
  const goTo = (workspace: string) => (config === undefined ? openFolder(workspace) : leave(workspace));
  const pickFolder = () => run(api.pickFolder().then((path) => (path === undefined ? undefined : goTo(path))));
  const clone = (repository: string) => {
    setOpening(true);
    run(
      api
        .clone(repository)
        .then((folder) => (folder === undefined ? undefined : goTo(folder)))
        .finally(() => setOpening(false)),
    );
  };

  const initialise = async (folder: FolderView) => {
    setOpening(true);
    try {
      const { fingerprint } = await api.initialise(folder.workspace);
      setNoGit(undefined);
      await open(folder.workspace, fingerprint);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setOpening(false);
    }
  };

  /** A message from the first screen: to a recent workspace, or to a project made for it. */
  const sendFromStart = async (first: string, workspace: string | undefined) => {
    toSend.current = first;
    if (workspace !== undefined) return openFolder(workspace);
    setOpening(true);
    try {
      const made = await api.newProject(first);
      await open(made.workspace, made.fingerprint);
    } catch (error) {
      toSend.current = undefined;
      setProblem(messageOf(error));
    } finally {
      setOpening(false);
    }
  };

  const goToFile = () => {
    if (config === undefined) return;
    setFound(undefined);
    setPalette('files');
    api.tree(scope).then(setFound, (error: unknown) => setProblem(messageOf(error)));
  };

  const startLane = ({ agent, ...request }: NewLane) => {
    setProblem(undefined);
    starting.current = request.id;
    setForm('starting');
    const made = agent === undefined ? api.openLane({ id: request.id, task: request.prompt, claims: request.claims }) : api.startLane({ ...request, agent });
    made.catch((error: unknown) => {
      if (starting.current === request.id) {
        starting.current = undefined;
        setForm('editing'); // the typed values are still there
      }
      setProblem(messageOf(error));
    });
  };

  /** `form` is the one that asked: it waits for the run to show up and keeps what was typed when it cannot start. */
  const startRun = (request: StartRunRequest, form: typeof setRunForm = setRunForm) => {
    setProblem(undefined);
    startingRun.current = request.id;
    form('starting');
    api.startRun(request).catch((error: unknown) => {
      if (startingRun.current === request.id) {
        startingRun.current = undefined;
        form('editing'); // the typed values are still there
      }
      setProblem(messageOf(error));
    });
  };

  /** Shows one lane or one run, or neither: what was in the chat and is not a form in progress goes. */
  const show = (what: { lane?: string; run?: string; sub?: boolean }) => {
    awaited.current = undefined; // the person has gone somewhere
    setSelected(what.lane);
    setSubPicked(what.sub === true);
    setSelectedRun(what.run);
    setForm((state) => (state === 'editing' ? 'closed' : state));
    setRunForm((state) => (state === 'editing' ? 'closed' : state));
  };
  showNow.current = show;

  // The chat of the task just sent opens by itself: its lane, or the run's page when it failed before it had one.
  useEffect(() => {
    const sent = awaited.current;
    if (sent === undefined) return;
    const made = runs.find((found) => found.preset === 'quick' && found.prompt === sent.text && found.startedAt >= sent.since);
    if (made === undefined) return;
    const lane = made.steps.find((step) => step.kind === 'write')?.lane;
    const there = lanes.some((found) => found.id === lane);
    if (!there && made.state !== 'failed') return;
    awaited.current = undefined;
    if (message === '') show(there ? { lane } : { run: made.id }); // not from under the next task being typed
  }, [runs, lanes]);

  const newLane = () => {
    awaited.current = undefined;
    setRunForm((state) => (state === 'editing' ? 'closed' : state));
    setForm('editing');
  };
  const newRun = () => {
    awaited.current = undefined;
    setForm((state) => (state === 'editing' ? 'closed' : state));
    setRunForm('editing');
  };
  const selectedRunView = runs.find((candidate) => candidate.id === selectedRun && !grouped.runs.has(candidate.id));
  const writers = selectedRunView === undefined ? [] : runWriters(selectedRunView, lanes);
  const shownLane = form === 'closed' && runForm === 'closed' && selectedRunView === undefined ? current : undefined;
  const shownFiles = shownLane !== undefined && reviewable ? files : undefined;
  // the diff is where the code is: it shows while no file is over it
  const diffShown = shownFiles !== undefined && changesShown && editor.active === undefined;
  const toggleChanges = () => {
    const showing = changesShown && editor.active === undefined;
    setChangesShown(!showing);
    if (!showing) editor.select(undefined);
  };

  // One request at a time, the oldest lane first, a permission before a question: a lane stays stopped until someone answers.
  const asking = lanes.find((lane) => lane.pendingPermission !== undefined);
  const request = asking?.pendingPermission;
  const questioning = lanes.find((lane) => lane.pendingQuestion !== undefined);
  const question = questioning?.pendingQuestion;

  const showPanel = (id: PanelId) => {
    setSidebar(true);
    setReveal({ id });
  };
  const showFiles = () => showPanel('files');
  const toggle = (name: 'bypass' | 'autoApply') => run(api.setSettings({ [name]: !settings[name] }).then(setSettings));
  const switchLanguage = () =>
    run(
      api.setSettings({ language: speaking() === 'ru' ? 'en' : 'ru' }).then((next) => {
        speak(spokenBy(next.language, navigator.language));
        setSettings(next);
      }),
    );
  // named in the language it switches to, so it is found by someone who reads only that one
  const languageButton = (
    <button type="button" title={t('Interface language')} onClick={switchLanguage}>
      {speaking() === 'ru' ? 'English' : 'Русский'}
    </button>
  );
  const unqueue = (id: string) => run(api.unqueue(id));
  const toggleSidebar = () => setSidebar((shown) => !shown);
  const toggleTerminal = () => setTerminalShown((shown) => !shown);
  const showCommands = () => {
    api.recent().then(setRecent, (error: unknown) => setProblem(messageOf(error)));
    setPalette('commands');
  };
  const blocked = setup || accountsShown || palette !== undefined || request !== undefined || question !== undefined;
  useShortcuts(
    { newLane, newRun, toggleSidebar, toggleChanges, save: () => editor.save(editor.active), showFiles, toggleTerminal, openFolder: pickFolder, commands: showCommands, goToFile },
    blocked,
  );

  const actions: Record<MenuAction, () => void> = {
    openFolder: pickFolder,
    closeFolder: () => void (config !== undefined && leave()),
    newLane,
    newRun,
    accounts: () => setAccountsShown(true),
    addAgent: () => setSetup(true),
    commands: showCommands,
    goToFile,
    showFiles,
    toggleSidebar,
    toggleChanges,
    toggleTerminal,
  };
  const onMenu = useRef<(command: MenuCommand) => void>(() => {});
  onMenu.current = (command) => {
    if (blocked) return;
    if (command.action === 'openRecent') return void goTo(command.workspace);
    actions[command.action]();
  };
  useEffect(() => api.onMenu((command) => onMenu.current(command)), [api]);

  useEffect(() => {
    document.title = config === undefined ? 'agent-ide' : `${folderName(openPath)} — agent-ide`;
  }, [config, openPath]);

  useEffect(() => {
    api.settings().then(setSettings, (error: unknown) => setProblem(messageOf(error)));
  }, [api]);
  useEffect(() => api.onQueue(setQueued), [api]);

  // What the start screen offers: asked again each time it shows.
  const onStartScreen = config === undefined;
  useEffect(() => {
    if (!onStartScreen) return;
    const failed = (error: unknown) => setProblem(messageOf(error));
    api.recent().then(setRecent, failed);
    api.sshHosts().then(setSshHosts, failed);
  }, [api, onStartScreen]);

  const commands: PaletteItem[] = [
    { label: t('Open folder…'), run: pickFolder },
    ...(config === undefined
      ? []
      : [
          { label: t('New chat'), run: newLane },
          { label: t('Plan with several agents…'), run: newRun },
          { label: t('Go to file…'), run: goToFile },
          { label: t('Show files'), run: showFiles },
          { label: t('Toggle sidebar'), run: toggleSidebar },
          { label: t('Toggle changes'), run: toggleChanges },
          { label: t('Close folder'), run: () => void leave() },
          ...listed.map((lane) => ({ label: t('Chat: {title} · {id}', { title: titleOf(lane.prompt, lane.id), id: lane.id }), run: () => show({ lane: lane.id }) })),
          ...listedRuns.map((found) => ({ label: t('Chat: {title} · {id}', { title: titleOf(found.prompt, found.id), id: found.id }), run: () => show({ run: found.id }) })),
        ]),
    { label: t('Toggle terminal'), run: toggleTerminal },
    { label: t('Accounts…'), run: actions.accounts },
    { label: t('Add agent…'), run: actions.addAgent },
    ...recent.filter((workspace) => workspace !== openPath).map((workspace) => ({ label: t('Open recent: {workspace}', { workspace }), run: () => void goTo(workspace) })),
  ];
  const paletteWindow = palette !== undefined && (
    <Palette
      key={palette}
      label={palette === 'commands' ? t('Commands') : t('Go to file')}
      items={palette === 'commands' ? commands : found?.map((entry) => ({ label: entry.path, run: () => editor.open(scope, entry.path) }))}
      onClose={() => setPalette(undefined)}
    />
  );

  const dialogs = (
    <>
      {setup && <AgentSetup loadRegistry={api.registryAgents} server={openPath.startsWith('ssh://')} onClose={() => setSetup(false)} />}
      {accountsWindow}
      {paletteWindow}
    </>
  );

  if (config === undefined) {
    return (
      <main
        className="welcome"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const file = event.dataTransfer.files[0];
          const path = file === undefined ? undefined : window.dropped?.pathOf(file);
          if (path !== undefined && path !== '') void openFolder(path);
        }}
      >
        <div className="drag-strip" />
        {pending !== undefined ? (
          <TrustPrompt
            workspace={pending.workspace}
            config={pending.config}
            busy={opening}
            onTrust={() => void open(pending.workspace, pending.config.fingerprint)}
            onCancel={() => {
              toSend.current = undefined;
              setPending(undefined);
            }}
          />
        ) : noGit !== undefined ? (
          <NewRepository
            folder={noGit}
            busy={opening}
            onOpen={() => void initialise(noGit)}
            onBack={() => {
              toSend.current = undefined;
              setNoGit(undefined);
            }}
          />
        ) : (
          <Welcome
            message={message}
            onMessage={setMessage}
            onSend={(first, workspace) => void sendFromStart(first, workspace)}
            recent={recent}
            sshHosts={sshHosts}
            busy={opening}
            onOpenFolder={pickFolder}
            onClone={clone}
            onOpen={(workspace) => void openFolder(workspace)}
          />
        )}
        {problem !== undefined && (
          <p role="alert" className="error">
            {problem}
          </p>
        )}
        {pending === undefined && noGit === undefined && (
          <footer className="start-links">
            <button type="button" onClick={() => setAccountsShown(true)}>
              {t('Accounts')}
            </button>
            <button type="button" onClick={() => setSetup(true)}>
              {t('Add agent')}
            </button>
            <button type="button" aria-keyshortcuts="Control+`" onClick={toggleTerminal}>
              {t('Terminal')}
            </button>
            {languageButton}
          </footer>
        )}
        {terminalPanel}
        {dialogs}
      </main>
    );
  }

  const running = lanes.filter((lane) => RUNNING.includes(lane.state)).length;
  const waiting =
    lanes.filter((lane) => lane.pendingPermission !== undefined || lane.pendingQuestion !== undefined).length +
    runs.filter((candidate) => candidate.state === 'awaiting-plan' || candidate.state === 'awaiting-budget').length;

  const activeTab = editor.tabs.find((tab) => tab.key === editor.active);
  /** Why the file of a tab cannot be edited now; absent when it can. */
  // notes go to a lane's agent, so only a file of a lane with one takes them
  const noteTaker = (tab: Tab) => {
    const lane = lanes.find((candidate) => candidate.id === tab.laneId);
    if (tab.laneId === undefined || lane?.agent === undefined) return {};
    const laneId = tab.laneId;
    return { onNote: (line: number, quote: string, text: string) => changeNotes(api.addNote({ lane: laneId, file: tab.path, line, quote, text })) };
  };

  const lockedFor = (tab: Tab): string | undefined => {
    if (tab.laneId === undefined) return undefined;
    const lane = lanes.find((candidate) => candidate.id === tab.laneId);
    if (lane === undefined || lane.state === 'merged' || lane.state === 'rejected') return t('The lane is gone: the file cannot be saved.');
    return REVIEWABLE.includes(lane.state) ? undefined : t('The agent is working in this lane: the file is read-only until it is done.');
  };

  const chats = (
    <aside className="sidebar" aria-label={t('Sidebar')}>
        {queued.some((message) => message.lane === undefined) && (
          <section className="side-section waiting" aria-label={t('Waiting')}>
            <h3>{t('Waiting')}</h3>
            <QueuedList messages={queued.filter((message) => message.lane === undefined)} onRemove={unqueue} />
          </section>
        )}
        <ChatList
          lanes={listed}
          runs={listedRuns}
          subs={grouped.subs}
          selected={shownLane?.id}
          selectedRun={form === 'closed' && runForm === 'closed' ? selectedRunView?.id : undefined}
          onSelect={(id) => show({ lane: id })}
          onSelectSub={(id) => show({ lane: id, sub: true })}
          onSelectRun={(id) => show({ run: id })}
          onStart={newLane}
        />
      <div className="sidebar-footer">
        <button type="button" onClick={() => setAccountsShown(true)}>
          {t('Accounts')}
        </button>
        <button type="button" onClick={() => setSetup(true)}>
          {t('Add agent')}
        </button>
      </div>
    </aside>
  );
  const explorer = (
    <nav className="side-section explorer" aria-label={t('Explorer')}>
      <div className="explorer-head">
        <h3>{scope === undefined ? t('Repository') : t('This chat’s copy')}</h3>
        <button type="button" aria-label={t('Refresh')} onClick={() => setFilesVersion((version) => version + 1)}>
          ↻
        </button>
      </div>
      {tree !== undefined && tree.scope === scope ? (
        <FileTree
          key={scope ?? ''}
          entries={tree.entries}
          claims={scope === undefined ? [] : (current?.claims ?? [])}
          active={activeTab !== undefined && activeTab.laneId === scope ? activeTab.path : undefined}
          onOpen={(path) => editor.open(scope, path)}
        />
      ) : (
        <p className="empty">{t('Reading…')}</p>
      )}
    </nav>
  );
  const code = (
    <div className="editor-area">
      {editor.tabs.length > 0 && <EditorTabs tabs={editor.tabs} active={editor.active} changes={changesShown ? shownFiles?.length : undefined} onSelect={editor.select} onClose={editor.close} />}
      {editor.tabs.map((tab) => (
        <EditorPane
          key={tab.key}
          tab={tab}
          hidden={tab.key !== editor.active}
          locked={lockedFor(tab)}
          onChange={(text) => editor.change(tab.key, text)}
          onReload={() => editor.reload(tab.key)}
          onOverwrite={() => void editor.overwrite(tab.key)}
          {...noteTaker(tab)}
        />
      ))}
      {diffShown ? (
        <aside className="changes" aria-label={t('Changes')}>
          <header>
            <h3>{t('Changes')}</h3>
            <span className="muted">
              {shownFiles.length === 1 ? t('{n} file', { n: 1 }) : t('{n} files', { n: shownFiles.length })}
            </span>
            <button type="button" onClick={() => setFilesVersion((version) => version + 1)}>
              {t('Refresh')}
            </button>
          </header>
          <DiffView key={currentId} files={shownFiles} />
        </aside>
      ) : (
        editor.active === undefined && <p className="empty">{t('Open a file from the Explorer, or press {key} to go to one.', { key: `${MOD}P` })}</p>
      )}
    </div>
  );
  const chat = (
    <main className="stage">
      {config.detected === true && config.agents.length === 0 && (
        <div className="notice hint" role="status" aria-label={t('No agent')}>
          <p>{t('No agent is signed in yet, so messages wait until one is.')}</p>
          <button type="button" className="primary" onClick={() => setAccountsShown(true)}>
            {t('Sign in')}
          </button>
        </div>
      )}
      {problem !== undefined && (
        <div className="notice">
          <p role="alert" className="error">
            {problem}
          </p>
          <button type="button" aria-label={t('Dismiss')} onClick={() => setProblem(undefined)}>
            ×
          </button>
        </div>
      )}
      {form !== 'closed' || (runForm === 'closed' && selectedRunView === undefined && current === undefined) ? (
        <StartLane
          task={message}
          onTask={setMessage}
          onSend={sendTask}
          agents={config.agents.map((agent) => agent.name)}
          nextId={nextLaneId(lanes, runs)}
          busy={form === 'starting'}
          loadChats={api.chats}
          tools={api}
          onStart={startLane}
          onPlan={newRun}
          {...(current === undefined && selectedRunView === undefined ? {} : { onCancel: () => setForm('closed') })}
        />
      ) : runForm !== 'closed' ? (
        <StartRun
          agents={config.agents.map((agent) => agent.name)}
          nextId={nextRunId(runs)}
          busy={runForm === 'starting'}
          suggest={api.suggestRoles}
          onStart={startRun}
          onCancel={() => setRunForm('closed')}
        />
      ) : selectedRunView !== undefined ? (
        <RunPanel
          key={selectedRunView.id}
          run={selectedRunView}
          onApprove={(plan) => run(api.approvePlan(selectedRunView.id, plan))}
          onReject={() => run(api.approvePlan(selectedRunView.id, 'reject'))}
          onAbort={() => run(api.abortRun(selectedRunView.id))}
          onContinue={(maxUsd) => run(api.continueRun(selectedRunView.id, maxUsd))}
          onOpenLane={(id) => show({ lane: id, sub: true })}
          writers={writers}
          queued={queued.filter((message) => writers.some((writer) => writer.id === message.lane))}
          tools={api}
          onApply={(id) => run(api.apply(id))}
          onSend={(id, text) => run(api.send(text, id))}
          onUnqueue={unqueue}
        />
      ) : current === undefined ? null : (
        <LaneDetail
          key={subPicked ? current.id : chosen} // the chat stays when another agent takes it over, and what is typed with it
          tools={api}
          lane={current}
          chat={grouped.chats.get(current.id)}
          focus={!blocked}
          changes={shownFiles === undefined ? undefined : { count: shownFiles.length, shown: diffShown, onToggle: toggleChanges }}
          onPrompt={(text) => run(api.send(text, current.id))}
          queued={queued.filter((message) => message.lane === current.id)}
          onUnqueue={unqueue}
          onApply={() => run(api.apply(current.id))}
          onSummarize={() => api.summarize(current.id)}
          {...(current.agent === undefined ? {} : { follow, onFollow: () => setFollow((on) => !on) })}
          notes={notes}
          onRemoveNote={(id) => changeNotes(api.removeNote(id))}
          onSendNotes={() => {
            run(api.sendNotes(current.id));
            setNotesVersion((version) => version + 1);
          }}
          onGate={() => run(api.runGate(current.id))}
          onMerge={() => run(api.merge(current.id))}
          onReject={() => run(api.reject(current.id))}
        />
      )}
    </main>
  );
  const panels: Panels = {
    editor: { title: t('Editor'), body: code },
    chat: { title: t('AI Chat'), body: chat },
    ...(sidebar ? { chats: { title: t('Chats'), body: chats }, files: { title: t('Explorer'), body: explorer } } : {}),
    ...(terminalPanel ? { terminal: { title: t('Terminal: {title}', { title: terminalTitle }), body: terminalPanel } } : {}),
  };

  return (
    <div className="app">
      <header className="toolbar">
        <strong className="toolbar-title" title={openPath}>
          {folderName(openPath)}
        </strong>
        <span className="status-gap" />
        <button type="button" aria-pressed={settings.autoApply} title={t('Put every finished chat that passes its check into the project')} onClick={() => toggle('autoApply')}>
          {t('Auto-apply')}
        </button>
        <button type="button" className="bypass" aria-pressed={settings.bypass} title={t('Every agent runs commands and edits files without asking. A lane is not a sandbox: a command can reach anything your account can.')} onClick={() => toggle('bypass')}>
          {t('Bypass')}
        </button>
        {languageButton}
      </header>
      <ToolStrip onChats={() => showPanel('chats')} onExplorer={showFiles} terminalShown={terminalShown} onTerminal={toggleTerminal} />
      <Dock panels={panels} reveal={reveal} onProblem={setProblem} />
      <StatusBar workspace={openPath} branch={shownLane?.branch} running={running} waiting={waiting} />
      {dialogs}
      {asking !== undefined && request !== undefined && (
        <PermissionDialog
          key={request.requestId}
          chat={titleOf(asking.prompt, asking.id)}
          request={request}
          onAnswer={(optionId) => run(api.answerPermission(asking.id, request.requestId, optionId))}
        />
      )}
      {request === undefined && questioning !== undefined && question !== undefined && (
        <QuestionDialog
          key={question.requestId}
          chat={titleOf(questioning.prompt, questioning.id)}
          question={question}
          onAnswer={(answer) => run(api.answerQuestion(questioning.id, question.requestId, answer))}
        />
      )}
    </div>
  );
}
