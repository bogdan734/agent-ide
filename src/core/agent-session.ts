import { Readable, Writable } from 'node:stream';
import { setImmediate as afterPromises } from 'node:timers/promises';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type ElicitationSchema,
  type PermissionOption,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionUpdate,
  type ToolCallStatus,
  type SessionModeState,
} from '@agentclientprotocol/sdk';
import { passedVariable } from './env-pass';
import { checkAnswer, fieldsOf, type QuestionAnswer, type QuestionField } from './question';
import type { ExitInfo, Runner, StdioProcess } from './runner-types';
import { insideLane } from './lane-paths';
import { describeExit, terminateAll } from './stdio';

export type { QuestionAnswer, QuestionField, QuestionOption } from './question';

export const TIERS = ['local', 'fast', 'strong'] as const;
/** What the person says an agent is worth: `local` runs on a machine of theirs, `fast` is a cheap model, `strong` the best they have. */
export type Tier = (typeof TIERS)[number];

/** What an agent's tokens cost the person, in US dollars per million tokens: the person's own table, not whatever the agent claims. */
export type Price = { input: number; output: number; cached: number };

/**
 * `env` is plain environment from the config file, shown to the person before anything runs (an endpoint, a model name).
 * `envPass` names are looked up in this process's environment (or where a session's `variables` says) and sent as
 * `secretEnv`: never argv, never a log.
 * `tier` (default fast) and `family` (default the id) only steer which agent an automatic choice of roles picks.
 * `worktree: false` says the agent answers from its prompt and sees no file of its lane (a cloud agent such as Manus):
 * an automatic choice makes it a critic and nothing else, and no lane is handed over to it.
 * `price` is only for the cost meter; an agent without one is not counted, except a `local` one, which costs nothing.
 */
export type AgentSpec = {
  id: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  envPass?: string[];
  tier?: Tier;
  family?: string;
  worktree?: boolean;
  price?: Price;
};

/** Where the value of a variable an `envPass` entry names is looked up. */
export type Variables = (name: string) => string | undefined;

/** An earlier conversation an agent kept, one of which a lane can continue. */
export type Chat = { id: string; title: string; updatedAt?: string };

export type AgentEvent =
  // `user` is a follow-up the person sent: the cockpit puts it in a lane's log, no agent emits it. `notice` is a line of
  // the cockpit's own, about what it did for the person.
  | { type: 'message'; kind: 'agent' | 'thought' | 'user' | 'notice'; text: string }
  | { type: 'tool'; id: string; title: string; status: 'pending' | 'running' | 'done' | 'failed'; path?: string }
  | {
      type: 'permission';
      requestId: string;
      title: string;
      /** `always` marks an option that also allows it from now on: nothing picks it for the person. */
      options: { id: string; label: string; kind: 'allow' | 'reject'; always?: true }[];
      /** Allowed for the person, because bypass is on. */
      bypassed?: true;
    }
  | { type: 'question'; requestId: string; title: string; fields: QuestionField[] }
  | { type: 'done'; stopReason: string }
  | { type: 'error'; message: string };
export type PermissionEvent = Extract<AgentEvent, { type: 'permission' }>;
export type QuestionEvent = Extract<AgentEvent, { type: 'question' }>;
type ToolStatus = Extract<AgentEvent, { type: 'tool' }>['status'];

/**
 * What one turn spent, as the agent counted it. Cache reads are apart because they cost less and are not in `inputTokens`;
 * cache writes are taken as input. Thinking is counted only where the agent has it inside its output count.
 */
export type TurnUsage = { inputTokens: number; outputTokens: number; cachedReadTokens: number };

export interface AgentSession {
  subscribe(cb: (e: AgentEvent) => void): () => void;
  /**
   * Resolves when the turn ends, with what the agent says the turn spent: undefined when it does not count. Rejects when
   * the agent dies or the session is closed.
   */
  prompt(text: string): Promise<TurnUsage | undefined>;
  /** `'cancel'` answers the request as cancelled. Throws for an unknown request or option. */
  answerPermission(requestId: string, optionId: string | 'cancel'): void;
  /**
   * Answers a `question` event; `'decline'` is the person saying no. Throws for an unknown request and for an answer that
   * does not fit the form (a missing required field, a value of the wrong kind): the question then stays open.
   */
  answerQuestion(requestId: string, answer: QuestionAnswer | 'decline'): void;
  /** Asks the agent to stop the running turn; the turn then ends with `stopReason: 'cancelled'`. */
  cancel(): Promise<void>;
  close(): Promise<void>;
}

const ASK_MODE = 'default'; // what Claude's adapter and the Gemini CLI both call the session mode that asks before changes
const STDERR_TAIL = 4096;
const EXIT_WAIT_MS = 1000;
const TOOL_STATUS: Record<ToolCallStatus, ToolStatus> = {
  pending: 'pending',
  in_progress: 'running',
  completed: 'done',
  failed: 'failed',
};

function readSecretEnv(agent: AgentSpec, variables: Variables = (name) => process.env[name]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of agent.envPass ?? []) {
    const pass = passedVariable(entry);
    if (pass === undefined) throw new Error(`agent ${agent.id}: an envPass entry is not NAME or NAME=$SOURCE`); // the entry itself may hold a secret: not repeated
    const value = variables(pass.from);
    if (value === undefined || value === '') throw new Error(`${pass.from} is not set in the environment; agent ${agent.id} needs it`);
    env[pass.name] = value;
  }
  return env;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);

/**
 * The `usage` in an agent's answer to a prompt (an unstable part of ACP, so not in the typed answer); undefined when it is
 * missing, null or malformed. Agents disagree on what their input count holds: Claude's adapter keeps cache reads apart
 * and adds them to its total, Gemini CLI counts them inside the input and leaves them out of the total. The total tells
 * which, and an agent that gives none is taken to keep the cache apart, as ACP's own field list does.
 */
function usageOf(answer: object): TurnUsage | undefined {
  const raw: unknown = (answer as { usage?: unknown }).usage;
  if (typeof raw !== 'object' || raw === null) return undefined;
  const fields = raw as Record<string, unknown>;
  const input = count(fields.inputTokens);
  const output = count(fields.outputTokens);
  if (input === undefined || output === undefined) return undefined;
  const read = count(fields.cachedReadTokens) ?? 0;
  const written = count(fields.cachedWriteTokens) ?? 0;
  const readInsideInput = read > 0 && fields.totalTokens === input + output;
  return { inputTokens: readInsideInput ? Math.max(0, input - read) : input + written, outputTokens: output, cachedReadTokens: read };
}

async function waitForExit(proc: StdioProcess, ms: number): Promise<ExitInfo | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([proc.exit, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function toOption(option: PermissionOption): PermissionEvent['options'][number] {
  const always = option.kind === 'allow_always' ? ({ always: true } as const) : {};
  return { id: option.optionId, label: option.name, kind: option.kind.startsWith('allow') ? 'allow' : 'reject', ...always };
}

type PendingPermission = { optionIds: Set<string>; resolve: (response: RequestPermissionResponse) => void };
type PendingQuestion = { fields: QuestionField[]; resolve: (response: CreateElicitationResponse) => void };

/**
 * An ACP client for one agent process. Mode A: the agent runs wherever the runner runs it and uses its own file and
 * shell access; the only client capability advertised is forms, so that it can ask the person.
 */
class AcpSession implements AgentSession {
  private readonly subscribers = new Set<(e: AgentEvent) => void>();
  private backlog: AgentEvent[] | undefined = []; // what came before anyone listened: a loaded chat's history
  private loading = false;
  private readonly pending = new Map<string, PendingPermission>();
  private readonly questions = new Map<string, PendingQuestion>();
  private readonly tools = new Map<string, { title: string; status: ToolStatus; path?: string }>();
  private readonly connection: ClientConnection;
  private sessionId = '';
  private permissionCount = 0;
  private questionCount = 0;
  private stderrTail = '';
  private turnRunning = false;
  private ended: string | undefined; // why the session can no longer be used

  constructor(
    private readonly id: string,
    private readonly proc: StdioProcess,
    /** Present when edits inside the lane are accepted without asking: tells whether every one of the paths is inside it. */
    private readonly inLane?: (paths: string[]) => Promise<boolean>,
  ) {
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL);
    });
    // The same stream, typed as the sdk wants it: with the DOM typings that the page's type check loads, Node's
    // ReadableStream and the DOM's differ on BYOB readers.
    const input = Readable.toWeb(proc.stdout) as unknown as ReadableStream<Uint8Array>;
    this.connection = client({ name: 'cockpit' })
      .onRequest('session/request_permission', ({ params, signal }) => this.askUser(params, signal))
      .onRequest('elicitation/create', ({ params, signal }) => this.askQuestion(params, signal))
      .onNotification('session/update', ({ params }) => this.onUpdate(params.update))
      .connect(ndJsonStream(Writable.toWeb(proc.stdin), input));
    void proc.exit.then((exit) => this.fail(`agent ${id} exited (${describeExit(exit)})${this.stderrText()}`));
  }

  /** Opens a session: a new one, or, with `chat`, one that continues an earlier chat of the agent. */
  async open(cwd: string, chat?: string): Promise<void> {
    try {
      const { agentCapabilities } = await this.initialize();
      if (chat === undefined) {
        const created = await this.connection.agent.request('session/new', { cwd, mcpServers: [] });
        this.sessionId = created.sessionId;
        await this.askFirst(created.modes);
        return;
      }
      if (agentCapabilities?.loadSession !== true) throw new Error(`agent ${this.id} cannot continue an earlier chat`);
      this.sessionId = chat;
      this.loading = true;
      const loaded = await this.connection.agent.request('session/load', { sessionId: chat, cwd, mcpServers: [] });
      await afterPromises(); // the last of the history arrives right before this response
      this.loading = false;
      await this.askFirst(loaded.modes);
    } catch (error) {
      throw new Error(await this.explain(error), { cause: error });
    }
  }

  async chats(cwd: string): Promise<Chat[]> {
    try {
      const { agentCapabilities } = await this.initialize();
      if (!agentCapabilities?.sessionCapabilities?.list) throw new Error(`agent ${this.id} does not list its chats`);
      const { sessions } = await this.connection.agent.request('session/list', { cwd });
      return sessions.map((found) => ({ id: found.sessionId, title: found.title ?? found.sessionId, ...(found.updatedAt ? { updatedAt: found.updatedAt } : {}) }));
    } catch (error) {
      throw new Error(await this.explain(error), { cause: error });
    }
  }

  private async initialize() {
    const init = await this.connection.agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { elicitation: { form: {} } },
      clientInfo: { name: 'cockpit', version: '0.0.0' },
    });
    if (init.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`agent ${this.id} speaks ACP v${init.protocolVersion}, this client speaks v${PROTOCOL_VERSION}`);
    }
    return init;
  }

  /**
   * Claude's adapter starts in a mode that decides permissions itself, so no request would ever reach the person.
   * Start every session in the mode that asks first; an agent that has no such mode keeps its own.
   */
  private async askFirst(modes: SessionModeState | null | undefined): Promise<void> {
    if (modes && modes.currentModeId !== ASK_MODE && modes.availableModes.some((mode) => mode.id === ASK_MODE)) {
      await this.connection.agent.request('session/set_mode', { sessionId: this.sessionId, modeId: ASK_MODE });
    }
  }

  subscribe(cb: (e: AgentEvent) => void): () => void {
    this.subscribers.add(cb);
    const backlog = this.backlog ?? [];
    this.backlog = undefined;
    backlog.forEach(cb);
    return () => {
      this.subscribers.delete(cb);
    };
  }

  async prompt(text: string): Promise<TurnUsage | undefined> {
    if (this.ended !== undefined) throw new Error(this.ended);
    if (this.turnRunning) throw new Error('a turn is already running');
    this.turnRunning = true;
    try {
      const answer = await this.connection.agent.request('session/prompt', {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text }],
      });
      // The agent sends its last update right before this response, and the sdk hands an update to its handler a few
      // promise steps after it settles the response (one more for every handler registered ahead of the update's): let
      // the update arrive before `done`.
      await afterPromises();
      this.emit({ type: 'done', stopReason: answer.stopReason });
      return usageOf(answer);
    } catch (error) {
      throw new Error(await this.explain(error), { cause: error });
    } finally {
      this.turnRunning = false;
    }
  }

  answerPermission(requestId: string, optionId: string): void {
    const request = this.pending.get(requestId);
    if (request === undefined) throw new Error(`no pending permission request ${requestId}`);
    if (optionId !== 'cancel' && !request.optionIds.has(optionId)) {
      throw new Error(`permission request ${requestId} has no option ${optionId}`);
    }
    this.pending.delete(requestId);
    request.resolve(optionId === 'cancel' ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId } });
  }

  answerQuestion(requestId: string, answer: QuestionAnswer | 'decline'): void {
    const question = this.questions.get(requestId);
    if (question === undefined) throw new Error(`no pending question ${requestId}`);
    if (answer !== 'decline') checkAnswer(question.fields, answer);
    this.questions.delete(requestId);
    question.resolve(answer === 'decline' ? { action: 'decline' } : { action: 'accept', content: answer });
  }

  async cancel(): Promise<void> {
    if (this.ended !== undefined) throw new Error(this.ended);
    this.cancelRequests(); // the protocol wants every pending request for the person answered as cancelled
    await this.connection.agent.notify('session/cancel', { sessionId: this.sessionId });
  }

  async close(): Promise<void> {
    this.ended ??= 'the session is closed'; // set first: the exit we cause below is not an error
    this.subscribers.clear();
    this.cancelRequests();
    this.connection.close();
    await terminateAll([this.proc]);
  }

  /**
   * With the option on: an edit of files that all lie inside the lane, which the agent offers to do once, is accepted here and
   * the lane's log says so. Anything else, and anything that cannot be checked, is left for the person. Never `allow_always`.
   */
  private async acceptEdit(params: RequestPermissionRequest): Promise<RequestPermissionResponse | undefined> {
    const { toolCall } = params;
    const allow = params.options.find((option) => option.kind === 'allow_once');
    const paths = (toolCall.locations ?? []).map((location) => location.path);
    if (this.inLane === undefined || toolCall.kind !== 'edit' || allow === undefined || !(await this.inLane(paths))) return undefined;
    this.emit({ type: 'message', kind: 'notice', text: `Accepted without asking: ${toolCall.title ?? 'an edit'}` });
    return { outcome: { outcome: 'selected', optionId: allow.optionId } };
  }

  private async askUser(params: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const accepted = await this.acceptEdit(params);
    if (accepted !== undefined) return signal.aborted ? { outcome: { outcome: 'cancelled' } } : accepted;
    const requestId = `perm-${++this.permissionCount}`;
    return new Promise((resolve) => {
      this.pending.set(requestId, { optionIds: new Set(params.options.map((o) => o.optionId)), resolve });
      signal.addEventListener(
        'abort',
        () => {
          if (this.pending.delete(requestId)) resolve({ outcome: { outcome: 'cancelled' } });
        },
        { once: true },
      );
      this.emit({
        type: 'permission',
        requestId,
        title: params.toolCall.title ?? 'The agent asks for permission',
        options: params.options.map(toOption),
      });
    });
  }

  /** A form becomes a `question` event for the person to answer. Anything else, or a form with a field the cockpit cannot show, is declined and says so. */
  private askQuestion(params: CreateElicitationRequest, signal: AbortSignal): Promise<CreateElicitationResponse> {
    if (params.mode !== 'form') return Promise.resolve(this.declineQuestion(`a ${params.mode} request, and only forms can be shown`));
    const shown = fieldsOf(params.requestedSchema as ElicitationSchema);
    if ('problem' in shown) return Promise.resolve(this.declineQuestion(shown.problem));
    const requestId = `ask-${++this.questionCount}`;
    return new Promise((resolve) => {
      this.questions.set(requestId, { fields: shown.fields, resolve });
      signal.addEventListener(
        'abort',
        () => {
          if (this.questions.delete(requestId)) resolve({ action: 'cancel' });
        },
        { once: true },
      );
      this.emit({ type: 'question', requestId, title: params.message, fields: shown.fields });
    });
  }

  private declineQuestion(why: string): CreateElicitationResponse {
    this.emit({ type: 'message', kind: 'notice', text: `The agent asked a question that the cockpit cannot show: ${why}. It was declined.` });
    return { action: 'decline' };
  }

  // Messages, tool calls, permissions and questions only; plans, modes and usage are not shown in the spike.
  private onUpdate(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        // only as history: during a turn the cockpit already has what the person sent
        if (this.loading && update.content.type === 'text') this.emit({ type: 'message', kind: 'user', text: update.content.text });
        return;
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        if (update.content.type === 'text') {
          this.emit({ type: 'message', kind: update.sessionUpdate === 'agent_message_chunk' ? 'agent' : 'thought', text: update.content.text });
        }
        return;
      case 'tool_call':
      case 'tool_call_update': {
        const known = this.tools.get(update.toolCallId);
        const title = update.title ?? known?.title ?? update.toolCallId;
        const status = update.status === undefined || update.status === null ? (known?.status ?? 'pending') : TOOL_STATUS[update.status];
        const path = update.locations?.[0]?.path ?? known?.path; // the file it touches, when the agent says
        const tool = { title, status, ...(path === undefined ? {} : { path }) };
        this.tools.set(update.toolCallId, tool);
        this.emit({ type: 'tool', id: update.toolCallId, ...tool });
        return;
      }
      default:
        return;
    }
  }

  private emit(event: AgentEvent): void {
    this.backlog?.push(event);
    for (const cb of [...this.subscribers]) cb(event);
  }

  /** Everything the agent is waiting on the person for is answered as cancelled. */
  private cancelRequests(): void {
    for (const [requestId, request] of this.pending) {
      this.pending.delete(requestId);
      request.resolve({ outcome: { outcome: 'cancelled' } });
    }
    for (const [requestId, question] of this.questions) {
      this.questions.delete(requestId);
      question.resolve({ action: 'cancel' });
    }
  }

  /** The session is unusable. The first reason wins; it is emitted once and returned. */
  private fail(reason: string): string {
    if (this.ended === undefined) {
      this.ended = reason;
      this.cancelRequests();
      this.emit({ type: 'error', message: reason });
    }
    return this.ended;
  }

  /** A request failed, most likely because the agent died: its exit status and stderr are the better message. */
  private async explain(error: unknown): Promise<string> {
    await waitForExit(this.proc, EXIT_WAIT_MS);
    return this.fail(`agent ${this.id} failed: ${errorMessage(error)}${this.stderrText()}`);
  }

  private stderrText(): string {
    const text = this.stderrTail.trim();
    return text === '' ? '' : `\n${text}`;
  }
}

async function spawnSession(o: { runner: Runner; agent: AgentSpec; cwd: string; variables?: Variables; inLane?: (paths: string[]) => Promise<boolean> }): Promise<AcpSession> {
  const secretEnv = readSecretEnv(o.agent, o.variables);
  const proc = await o.runner.spawn([o.agent.command, ...o.agent.args], { cwd: o.cwd, env: o.agent.env, secretEnv });
  return new AcpSession(o.agent.id, proc, o.inLane);
}

/**
 * Starts the agent in `cwd` and opens a session, or continues the earlier chat `chat`. With `autoAcceptEdits`, an edit of
 * files inside `cwd` that the agent offers to do once is accepted without asking the person; every other permission request
 * still goes to them.
 */
export async function startAgentSession(o: { runner: Runner; agent: AgentSpec; cwd: string; variables?: Variables; autoAcceptEdits?: true; chat?: string }): Promise<AgentSession> {
  const inLane = o.autoAcceptEdits === true ? (paths: string[]) => insideLane(o.runner, o.cwd, paths) : undefined;
  const session = await spawnSession({ ...o, inLane });
  try {
    await session.open(o.cwd, o.chat);
  } catch (error) {
    await session.close();
    throw error;
  }
  return session;
}

/** The chats an agent kept for `cwd`, as it lists them, for one of them to be continued. */
export async function listAgentChats(o: { runner: Runner; agent: AgentSpec; cwd: string; variables?: Variables }): Promise<Chat[]> {
  const session = await spawnSession(o);
  try {
    return await session.chats(o.cwd);
  } finally {
    await session.close();
  }
}
