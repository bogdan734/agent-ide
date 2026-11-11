import { useEffect, useRef, useState } from 'react';
import type { CockpitApi, ConfigSummary, FileChange, LaneState, LaneView, StartLaneRequest } from '../shared/ipc';
import { DiffView } from './DiffView';
import { LaneDetail } from './LaneDetail';
import { LaneList } from './LaneList';
import { OpenWorkspace } from './OpenWorkspace';
import { PermissionDialog } from './PermissionDialog';
import { QuestionDialog } from './QuestionDialog';
import { StartLane } from './StartLane';
import { TrustPrompt } from './TrustPrompt';

// A lane has a diff to look at once its agent is done with a turn (the cockpit's IDLE_STATES).
const REVIEWABLE: LaneState[] = ['review', 'gate-ok', 'gate-failed'];

/** Electron prefixes a failed call with "Error invoking remote method ...": the person wants what the cockpit said. */
function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
}

function upsert(lanes: LaneView[], view: LaneView): LaneView[] {
  return lanes.some((lane) => lane.id === view.id) ? lanes.map((lane) => (lane.id === view.id ? view : lane)) : [...lanes, view];
}

export function App({ api }: { api: CockpitApi }) {
  const [config, setConfig] = useState<ConfigSummary>(); // known once a workspace is open
  const [opening, setOpening] = useState(false);
  // A workspace whose config the person has not trusted yet: nothing is open until they say so.
  const [pending, setPending] = useState<{ workspace: string; config: ConfigSummary }>();
  const [lanes, setLanes] = useState<LaneView[]>([]);
  const [selected, setSelected] = useState<string>();
  const [form, setForm] = useState<'closed' | 'editing' | 'starting'>('closed');
  // The changes come with the lane they were loaded for, so another lane's never show under this one.
  const [loaded, setLoaded] = useState<{ laneId: string; files: FileChange[] }>();
  const [problem, setProblem] = useState<string>();
  // The lane whose start the form is waiting on: the form closes when that lane first shows up.
  const starting = useRef<string | undefined>(undefined);

  useEffect(
    () =>
      api.onChange((view) => {
        setLanes((current) => upsert(current, view));
        if (starting.current === view.id) {
          starting.current = undefined;
          setForm('closed');
          setSelected(view.id);
        }
      }),
    [api],
  );

  // A page that loads while a workspace is open (a reload) finds it again, with the lanes as they are now.
  useEffect(() => {
    let stale = false;
    const restore = async () => {
      const found = await api.workspace();
      if (found === undefined) return;
      const existing = await api.lanes();
      if (stale) return;
      setLanes(existing);
      setConfig(found.config);
    };
    restore().catch((error: unknown) => void (!stale && setProblem(messageOf(error))));
    return () => {
      stale = true;
    };
  }, [api]);

  const current = lanes.find((lane) => lane.id === selected);
  const currentId = current?.id;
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
  }, [api, currentId, reviewable]);

  /** Runs a call the page does not wait for: a failure shows, success shows through the lane's own changes. */
  const run = (call: Promise<unknown>) => {
    setProblem(undefined);
    call.catch((error: unknown) => setProblem(messageOf(error)));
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
      setLanes(await api.lanes());
      setConfig(result.config);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setOpening(false);
    }
  };

  const startLane = (request: StartLaneRequest) => {
    setProblem(undefined);
    starting.current = request.id;
    setForm('starting');
    api.startLane(request).catch((error: unknown) => {
      if (starting.current === request.id) {
        starting.current = undefined;
        setForm('editing'); // the typed values are still there
      }
      setProblem(messageOf(error));
    });
  };

  if (config === undefined) {
    return (
      <main className="welcome">
        <OpenWorkspace busy={opening} onOpen={(workspace) => void open(workspace)} />
        {pending !== undefined && (
          <TrustPrompt
            workspace={pending.workspace}
            config={pending.config}
            busy={opening}
            onTrust={() => void open(pending.workspace, pending.config.fingerprint)}
            onCancel={() => setPending(undefined)}
          />
        )}
        {problem !== undefined && (
          <p role="alert" className="error">
            {problem}
          </p>
        )}
      </main>
    );
  }

  // One request at a time, the oldest lane first, a permission before a question: a lane stays stopped until someone answers.
  const asking = lanes.find((lane) => lane.pendingPermission !== undefined);
  const request = asking?.pendingPermission;
  const questioning = lanes.find((lane) => lane.pendingQuestion !== undefined);
  const question = questioning?.pendingQuestion;

  return (
    <div className="app">
      <LaneList
        lanes={lanes}
        selected={selected}
        onSelect={(id) => {
          setSelected(id);
          setForm((state) => (state === 'editing' ? 'closed' : state));
        }}
        onStart={() => setForm('editing')}
      />
      <main className="stage">
        {problem !== undefined && (
          <div className="notice">
            <p role="alert" className="error">
              {problem}
            </p>
            <button type="button" aria-label="Dismiss" onClick={() => setProblem(undefined)}>
              ×
            </button>
          </div>
        )}
        {form !== 'closed' ? (
          <StartLane agents={config.agents.map((agent) => agent.name)} busy={form === 'starting'} onStart={startLane} onCancel={() => setForm('closed')} />
        ) : current === undefined ? (
          <p className="empty">Select a lane or start a new one.</p>
        ) : (
          <>
            <LaneDetail
              key={current.id}
              lane={current}
              onPrompt={(text) => run(api.prompt(current.id, text))}
              onGate={() => run(api.runGate(current.id))}
              onMerge={() => run(api.merge(current.id))}
              onReject={() => run(api.reject(current.id))}
            />
            {reviewable && files !== undefined && <DiffView files={files} />}
          </>
        )}
      </main>
      {asking !== undefined && request !== undefined && (
        <PermissionDialog
          key={request.requestId}
          laneId={asking.id}
          request={request}
          onAnswer={(optionId) => run(api.answerPermission(asking.id, request.requestId, optionId))}
        />
      )}
      {request === undefined && questioning !== undefined && question !== undefined && (
        <QuestionDialog
          key={question.requestId}
          laneId={questioning.id}
          question={question}
          onAnswer={(answer) => run(api.answerQuestion(questioning.id, question.requestId, answer))}
        />
      )}
    </div>
  );
}
