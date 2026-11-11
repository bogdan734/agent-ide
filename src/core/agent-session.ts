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
} from '@agentclientprotocol/sdk';
import { checkAnswer, fieldsOf, type QuestionAnswer, type QuestionField } from './question';
import type { ExitInfo, Runner, StdioProcess } from './runner-types';
import { describeExit, terminateAll } from './stdio';

export type { QuestionAnswer, QuestionField, QuestionOption } from './question';

export const TIERS = ['local', 'fast', 'strong'] as const;
/** What the person says an agent is worth: `local` runs on a machine of theirs, `fast` is a cheap model, `strong` the best they have. */
export type Tier = (typeof TIERS)[number];

/** What an agent's tokens cost the person, in US dollars per million tokens: the person's own table, not whatever the agent claims. */
export type Price = { input: number; output: number; cached: number };

/**
 * `env` is plain environment from the config file, shown to the person before anything runs (an endpoint, a model name).
 * `envPass` names are read from this process's environment and sent as `secretEnv`: never argv, never a log.
 * `tier` (default fast) and `family` (default the id) only steer which agent an automatic choice of roles picks.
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
  price?: Price;
};

export type AgentEvent =
  | { type: 'message'; kind: 'agent' | 'thought'; text: string }
  | { type: 'tool'; id: string; title: string; status: 'pending' | 'running' | 'done' | 'failed' }
  | {
      type: 'permission';
      requestId: string;
      title: string;
      options: { id: string; label: string; kind: 'allow' | 'reject' }[];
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

const PASS_ENTRY = /^([A-Za-z_][A-Za-z0-9_]*)(?:=\$([A-Za-z_][A-Za-z0-9_]*))?$/;

/**
 * An `envPass` entry: `NAME` hands the agent the shell variable of that name; `NAME=$SOURCE` hands it SOURCE's value under
 * the name NAME, so one shell can hold the keys of several providers while each agent finds its own under the name it reads.
 * What follows the `=` is always a variable name, never a value: a secret does not belong in the file.
 */
export function passedVariable(entry: string): { name: string; from: string } | undefined {
  const match = PASS_ENTRY.exec(entry);
  const name = match?.[1];
  return name === undefined ? undefined : { name, from: match?.[2] ?? name };
}

function readSecretEnv(agent: AgentSpec): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of agent.envPass ?? []) {
    const pass = passedVariable(entry);
    if (pass === undefined) throw new Error(`agent ${agent.id}: an envPass entry is not NAME or NAME=$SOURCE`); // the entry itself may hold a secret: not repeated
    const value = process.env[pass.from];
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
  return { id: option.optionId, label: option.name, kind: option.kind.startsWith('allow') ? 'allow' : 'reject' };
}

type PendingPermission = { optionIds: Set<string>; resolve: (response: RequestPermissionResponse) => void };
type PendingQuestion = { fields: QuestionField[]; resolve: (response: CreateElicitationResponse) => void };

/**
 * An ACP client for one agent process. Mode A: the agent runs wherever the runner runs it and uses its own file and
 * shell access; the only client capability advertised is forms, so that it can ask the person.
 */
class AcpSession implements AgentSession {
  private readonly subscribers = new Set<(e: AgentEvent) => void>();
  private readonly pending = new Map<string, PendingPermission>();
  private readonly questions = new Map<string, PendingQuestion>();
  private readonly tools = new Map<string, { title: string; status: ToolStatus }>();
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

  async open(cwd: string): Promise<void> {
    try {
      const init = await this.connection.agent.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { elicitation: { form: {} } },
        clientInfo: { name: 'cockpit', version: '0.0.0' },
      });
      if (init.protocolVersion !== PROTOCOL_VERSION) {
        throw new Error(`agent ${this.id} speaks ACP v${init.protocolVersion}, this client speaks v${PROTOCOL_VERSION}`);
      }
      const created = await this.connection.agent.request('session/new', { cwd, mcpServers: [] });
      this.sessionId = created.sessionId;
      // Claude's adapter starts in a mode that decides permissions itself, so no request would ever reach the person.
      // Start every session in the mode that asks first; an agent that has no such mode keeps its own.
      const modes = created.modes ?? undefined;
      if (modes !== undefined && modes.currentModeId !== ASK_MODE && modes.availableModes.some((mode) => mode.id === ASK_MODE)) {
        await this.connection.agent.request('session/set_mode', { sessionId: this.sessionId, modeId: ASK_MODE });
      }
    } catch (error) {
      throw new Error(await this.explain(error), { cause: error });
    }
  }

  subscribe(cb: (e: AgentEvent) => void): () => void {
    this.subscribers.add(cb);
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

  private askUser(params: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> {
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
    this.emit({ type: 'message', kind: 'thought', text: `The agent asked a question that the cockpit cannot show: ${why}. It was declined.` });
    return { action: 'decline' };
  }

  // Messages, tool calls, permissions and questions only; plans, modes and usage are not shown in the spike.
  private onUpdate(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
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
        this.tools.set(update.toolCallId, { title, status });
        this.emit({ type: 'tool', id: update.toolCallId, title, status });
        return;
      }
      default:
        return;
    }
  }

  private emit(event: AgentEvent): void {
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

export async function startAgentSession(o: { runner: Runner; agent: AgentSpec; cwd: string }): Promise<AgentSession> {
  const secretEnv = readSecretEnv(o.agent);
  const proc = await o.runner.spawn([o.agent.command, ...o.agent.args], { cwd: o.cwd, env: o.agent.env, secretEnv });
  const session = new AcpSession(o.agent.id, proc);
  try {
    await session.open(o.cwd);
  } catch (error) {
    await session.close();
    throw error;
  }
  return session;
}
