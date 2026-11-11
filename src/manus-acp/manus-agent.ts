// An ACP agent that hands each prompt to Manus (a cloud agent with no ACP of its own) and streams its answer back.
// Manus does not see the lane's worktree: it gets the prompt text and nothing else, so it is a consultant, not a writer.
// What it attaches is saved under manus-output/ in the lane, where the person reviews it like any other change.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { agent, PROTOCOL_VERSION, RequestError, type AgentApp, type AgentContext, type ContentBlock, type PromptResponse } from '@agentclientprotocol/sdk';
import { ManusError, type ManusApi, type ManusAttachment, type ManusEvent, type ManusStatusDetail } from './manus-api';

const PROFILES = ['standard', 'lite', 'max', 'max-medium', 'max-high', 'max-extra', 'max-ultra'];
const VERSIONED = /^(?:manus-)?[0-9]+(?:\.[0-9]+)+(?:-(?:standard|lite|max(?:-(?:medium|high|extra|ultra))?))?$/;

/** The agent profile to ask Manus for: one of its own names or a model version. Refuses anything else, without repeating it. */
export function profileOf(text: string | undefined): string | undefined {
  if (text === undefined || text === '') return undefined;
  if (PROFILES.includes(text) || VERSIONED.test(text)) return text;
  throw new ManusError('profile', `manus: MANUS_AGENT_PROFILE must be ${PROFILES.join(', ')} or a version such as 1.6-lite`);
}

const OUTPUT_DIR = 'manus-output';
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_FILES_PER_MESSAGE = 20;
/** A poll that fails this many times in a row ends the turn: the task may still be running in Manus, so it is stopped too. */
const POLL_FAILURES = 3;
const TRANSIENT = new Set(['network', 'timeout', 'http', 'internal']);
/** Any ordinary message skips the action Manus waits on (task-lifecycle, "Confirm an action"). */
const SKIP_TEXT = 'I did not approve that action. Skip it and carry on without it.';
const END: PromptResponse = { stopReason: 'end_turn' };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function textOf(prompt: ContentBlock[]): string {
  const parts = prompt.flatMap((block) => {
    switch (block.type) {
      case 'text':
        return [block.text];
      case 'resource_link':
        return [`[${block.name}](${block.uri})`];
      case 'resource':
        return 'text' in block.resource ? [block.resource.text] : [];
      default:
        return []; // images and audio are not offered in `initialize`
    }
  });
  const text = parts.join('\n').trim();
  if (text === '') throw new ManusError('prompt', 'manus: the prompt has no text');
  return text;
}

/** Whether the only thing Manus asks for is an `accept` flag: the one answer the person's allow or reject can give. */
function acceptsOnly(schema: unknown): boolean {
  const { properties, required } = (schema ?? {}) as { properties?: { accept?: { type?: unknown } }; required?: unknown };
  return properties?.accept?.type === 'boolean' && Array.isArray(required) && required.every((name) => name === 'accept');
}

/** The name a file is saved under: its own last part, never a path. */
function fileName(raw: string | undefined): string | undefined {
  const name = basename((raw ?? '').replaceAll('\\', '/'))
    .replace(/[\u0000-\u001f<>:"|?*]/g, '_')
    .slice(0, 120);
  return name === '' || name === '.' || name === '..' ? undefined : name;
}

/** Writes `bytes` as a new file in manus-output/ and gives its path from the lane's root. Never overwrites, never follows a link out of the lane. */
async function save(cwd: string, name: string, bytes: Uint8Array): Promise<string> {
  const dir = join(cwd, OUTPUT_DIR);
  const found = await lstat(dir).catch(() => undefined);
  if (found === undefined) await mkdir(dir);
  else if (!found.isDirectory()) throw new Error(`${OUTPUT_DIR} is not a plain directory`);
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 1; n <= 50; n++) {
    const candidate = n === 1 ? name : `${stem}-${n}${extension}`;
    try {
      await writeFile(join(dir, candidate), bytes, { flag: 'wx' });
      return `${OUTPUT_DIR}/${candidate}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`${OUTPUT_DIR} already holds fifty files named like ${name}`);
}

/** Waits `ms`, or less when `signal` fires. The listener goes when the wait ends: a turn polls for hours. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });

type Session = { cwd: string; taskId?: string; taskUrl?: string; lastId?: string; turn?: AbortController };

export function manusAgent(o: { api: ManusApi; pollMs?: number; profile?: string }): { app: AgentApp; stopRunning(): Promise<void> } {
  const { api } = o;
  const pollMs = o.pollMs ?? 3000;
  const sessions = new Map<string, Session>();

  /** Saves what Manus attached and says what happened to each file. */
  async function saveFiles(cwd: string, attachments: ManusAttachment[]): Promise<string[]> {
    const notes: string[] = [];
    for (const attachment of attachments.slice(0, MAX_FILES_PER_MESSAGE)) {
      const name = fileName(attachment.filename);
      if (name === undefined || attachment.url === undefined) continue;
      try {
        notes.push(`Saved ${await save(cwd, name, await api.download(attachment.url, MAX_FILE_BYTES))}`);
      } catch (error) {
        notes.push(`Could not save ${name}: ${messageOf(error)}`);
      }
    }
    if (attachments.length > MAX_FILES_PER_MESSAGE) notes.push(`${attachments.length - MAX_FILES_PER_MESSAGE} more files were not fetched.`);
    return notes;
  }

  async function converse(session: Session, sessionId: string, text: string, client: AgentContext, signal: AbortSignal): Promise<PromptResponse> {
    const say = (words: string) => client.notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words } } });
    if (session.taskId === undefined) {
      const task = await api.createTask(text, o.profile);
      session.taskId = task.taskId;
      session.taskUrl = task.url;
    } else await api.sendMessage(session.taskId, text);
    const taskId = session.taskId;
    let problem: string | undefined; // what an error_message said, for the status that follows it

    const cancelled = async (): Promise<PromptResponse> => {
      await api.stop(taskId).catch(() => undefined);
      return { stopReason: 'cancelled' };
    };
    const leaveToPerson = async (what: string): Promise<PromptResponse> => {
      await say(`Manus waits for ${what}, which this bridge cannot decide for you. Decide it in Manus${session.taskUrl === undefined ? '.' : `: ${session.taskUrl}`}`);
      return END;
    };

    /** A task that waits on the person: a question ends the turn, an action is put to them, anything else is theirs to decide in Manus. */
    async function waiting(detail: ManusStatusDetail | undefined): Promise<PromptResponse | undefined> {
      const type = detail?.waiting_for_event_type;
      if (type === 'messageAskUser' || type === 'cascadeAskUser') return END; // the question is in the transcript; the next prompt answers it
      const target = detail?.waiting_for_event_id;
      const what = detail?.waiting_description ?? type ?? 'a decision';
      if (target === undefined || !acceptsOnly(detail?.confirm_input_schema)) return leaveToPerson(what);

      const params = (await api.event(taskId, target).catch(() => undefined))?.tool_used?.params;
      const answer = await client.request(
        'session/request_permission',
        {
          sessionId,
          toolCall: { toolCallId: target, title: what, kind: 'other', status: 'pending', ...(params === undefined ? {} : { rawInput: params }) },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
          ],
        },
        { cancellationSignal: signal },
      );
      if (answer.outcome.outcome === 'cancelled') return cancelled();
      if (answer.outcome.optionId !== 'allow') {
        await api.sendMessage(taskId, SKIP_TEXT);
        return undefined;
      }
      if (await api.confirm(taskId, target, { accept: true })) return undefined;
      return leaveToPerson(`${what} (Manus did not take the confirmation)`);
    }

    async function handle(event: ManusEvent): Promise<PromptResponse | undefined> {
      switch (event.type) {
        case 'assistant_message': {
          const message = event.assistant_message;
          if (message?.content) await say(message.content);
          for (const note of await saveFiles(session.cwd, message?.attachments ?? [])) await say(note);
          return undefined;
        }
        case 'error_message':
          problem = event.error_message?.content;
          return undefined;
        case 'status_update': {
          const status = event.status_update?.agent_status;
          if (status === 'stopped') return END;
          if (status === 'error') throw new RequestError(-32603, `Manus: ${problem ?? 'the task failed'}`);
          return status === 'waiting' ? waiting(event.status_update?.status_detail) : undefined;
        }
        default:
          return undefined;
      }
    }

    try {
      for (let failures = 0; ; ) {
        if (signal.aborted) return await cancelled();
        let events: ManusEvent[] = [];
        try {
          events = await api.eventsAfter(taskId, session.lastId);
          failures = 0;
        } catch (error) {
          if (!(error instanceof ManusError && TRANSIENT.has(error.code)) || ++failures >= POLL_FAILURES) throw error;
        }
        for (const event of events) {
          session.lastId = event.id;
          const end = await handle(event);
          if (end !== undefined) return end;
        }
        await pause(pollMs, signal);
      }
    } catch (error) {
      await api.stop(taskId).catch(() => undefined); // a turn that fails leaves no task running unattended
      throw error;
    }
  }

  const app = agent({ name: 'manus-acp' })
    .onRequest('initialize', () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { promptCapabilities: {} },
      authMethods: [],
      agentInfo: { name: 'manus-acp', title: 'Manus bridge', version: '0.1.0' },
    }))
    .onRequest('session/new', ({ params }) => {
      const sessionId = randomUUID();
      sessions.set(sessionId, { cwd: params.cwd });
      return { sessionId };
    })
    .onNotification('session/cancel', ({ params }) => void sessions.get(params.sessionId)?.turn?.abort())
    .onRequest('session/prompt', async ({ params, client, signal }) => {
      const session = sessions.get(params.sessionId);
      if (session === undefined) throw RequestError.invalidParams(undefined, 'unknown session');
      if (session.turn !== undefined) throw new RequestError(-32602, 'manus: this session is still working on the last prompt');
      const turn = new AbortController();
      session.turn = turn;
      try {
        return await converse(session, params.sessionId, textOf(params.prompt), client, AbortSignal.any([turn.signal, signal]));
      } catch (error) {
        throw error instanceof RequestError ? error : new RequestError(-32603, messageOf(error));
      } finally {
        session.turn = undefined;
      }
    });

  return {
    app,
    async stopRunning() {
      const running = [...sessions.values()].flatMap((session) => (session.turn === undefined || session.taskId === undefined ? [] : [session.taskId]));
      await Promise.allSettled(running.map((taskId) => api.stop(taskId)));
    },
  };
}
