// The part of the Manus API v2 (https://open.manus.ai/docs/v2, read on 2026-11-11) that the bridge uses. Every call goes to
// `<base>/v2/<route>` with the key in `x-manus-api-key`; every answer is {ok, request_id, ...} or {ok: false, error: {code, message}}.

export type ManusAttachment = { filename?: string; url?: string };
export type ManusStatusDetail = {
  waiting_for_event_id?: string;
  waiting_for_event_type?: string;
  waiting_description?: string;
  confirm_input_schema?: unknown;
};
/** The fields of an event of task.listMessages that the bridge reads; everything else Manus sends is left alone. */
export type ManusEvent = {
  id: string;
  type: string;
  assistant_message?: { content?: string; attachments?: ManusAttachment[] };
  error_message?: { error_type?: string; content?: string };
  status_update?: { agent_status?: string; status_detail?: ManusStatusDetail };
  tool_used?: { tool?: string; description?: string; params?: unknown };
};

export type ManusApi = {
  createTask(text: string, profile?: string): Promise<{ taskId: string; url?: string }>;
  sendMessage(taskId: string, text: string): Promise<void>;
  /** The events that came after `lastId` (all of them without it), oldest first, however many pages that takes. */
  eventsAfter(taskId: string, lastId?: string): Promise<ManusEvent[]>;
  /** One event of any kind, the detailed ones (tool calls) included; undefined when Manus has no such event. */
  event(taskId: string, eventId: string): Promise<ManusEvent | undefined>;
  /** Whether Manus took the input for the pending action; false means the task is still waiting. */
  confirm(taskId: string, eventId: string, input: unknown): Promise<boolean>;
  stop(taskId: string): Promise<void>;
  /** Fetches a file by the link Manus gave. The key is not sent: the link carries its own permission. */
  download(url: string, maxBytes: number): Promise<Uint8Array>;
};

export class ManusError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ManusError';
  }
}

const DEFAULT_URL = 'https://api.manus.ai';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const TIMEOUT_MS = 30_000;
/** A limit that does not lift after this many waits (about a minute in all) is reported, not waited out. */
const RATE_LIMIT_RETRIES = 5;
const MAX_PAGES = 100;

/** https anywhere, plain http only to this machine, so the key and the files never cross a network in the clear. */
function secure(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
}

function baseOf(text: string): string {
  const refused = new ManusError('address', 'manus: the address must be https, or http on this machine, with no user, query or fragment');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw refused;
  }
  if (!secure(url) || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw refused;
  return url.origin + url.pathname.replace(/\/+$/, '');
}

const shapeError = (route: string) => new ManusError('shape', `manus: ${route} answered in a shape this bridge does not know`);

/** The wait before retry number `attempt` (from 0): doubles from a second to half a minute, with jitter so parallel bridges drift apart. */
const backoff = (attempt: number): number => Math.min(30_000, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2);

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const tooBig = () => new ManusError('too_big', `manus: a file is bigger than ${maxBytes} bytes`);
  if (Number(response.headers.get('content-length')) > maxBytes) throw tooBig();
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw tooBig();
    }
    chunks.push(value);
  }
}

export function manusApi(o: { key: string; baseUrl?: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }): ManusApi {
  if (o.key === '') throw new ManusError('key', 'manus: no API key');
  const base = baseOf(o.baseUrl ?? DEFAULT_URL);
  const get = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const redact = (text: string) => text.replaceAll(o.key, '[key]');

  /** One call. Waits and tries again on a rate limit, which means the call was not run; fails on anything else Manus refuses. */
  async function call(method: 'GET' | 'POST', route: string, input: { query?: Record<string, string>; body?: unknown } = {}): Promise<Record<string, unknown>> {
    const url = `${base}/v2/${route}${input.query === undefined ? '' : `?${new URLSearchParams(input.query)}`}`;
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await get(url, {
          method,
          headers: { 'x-manus-api-key': o.key, ...(input.body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') throw new ManusError('timeout', `manus: no answer from the server in ${TIMEOUT_MS / 1000} s`);
        const code = (error as { cause?: { code?: unknown } }).cause?.code;
        throw new ManusError('network', `manus: could not reach the server${typeof code === 'string' ? ` (${code})` : ''}`);
      }
      let answer: unknown;
      try {
        answer = await response.json();
      } catch {
        throw new ManusError('http', `manus: HTTP ${response.status}`);
      }
      if (typeof answer !== 'object' || answer === null) throw shapeError(route);
      const body = answer as { ok?: unknown; error?: { code?: unknown; message?: unknown } };
      if (body.ok === true) return body as Record<string, unknown>;
      if (body.ok !== false || typeof body.error?.code !== 'string') throw shapeError(route);
      if (response.status === 429 && attempt < RATE_LIMIT_RETRIES) {
        await sleep(backoff(attempt));
        continue;
      }
      const message = typeof body.error.message === 'string' ? body.error.message : '';
      throw new ManusError(body.error.code, redact(`manus: ${body.error.code}: ${message}`));
    }
  }

  const eventsOf = (route: string, answer: Record<string, unknown>): ManusEvent[] => {
    const { messages } = answer;
    if (!Array.isArray(messages)) throw shapeError(route);
    return messages.map((message: unknown) => {
      const event = message as { id?: unknown; type?: unknown };
      if (typeof message !== 'object' || message === null || typeof event.id !== 'string' || typeof event.type !== 'string') throw shapeError(route);
      return message as ManusEvent;
    });
  };

  return {
    async createTask(text, profile) {
      const answer = await call('POST', 'task.create', { body: { message: { content: text }, ...(profile === undefined ? {} : { agent_profile: profile }) } });
      if (typeof answer.task_id !== 'string') throw shapeError('task.create');
      return { taskId: answer.task_id, ...(typeof answer.task_url === 'string' ? { url: answer.task_url } : {}) };
    },

    async sendMessage(taskId, text) {
      await call('POST', 'task.sendMessage', { body: { task_id: taskId, message: { content: text } } });
    },

    async eventsAfter(taskId, lastId) {
      const events: ManusEvent[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        // start_event_id cannot go with a cursor: the first page starts at the event, the rest follow the cursor
        const where: Record<string, string> = cursor !== undefined ? { cursor } : lastId !== undefined ? { start_event_id: lastId } : {};
        const answer = await call('GET', 'task.listMessages', { query: { task_id: taskId, order: 'asc', limit: '200', ...where } });
        events.push(...eventsOf('task.listMessages', answer));
        if (answer.has_more !== true || typeof answer.next_cursor !== 'string') break;
        cursor = answer.next_cursor;
      }
      // start_event_id is inclusive
      if (lastId !== undefined && events[0]?.id === lastId) events.shift();
      return events;
    },

    async event(taskId, eventId) {
      try {
        const answer = await call('GET', 'task.listMessages', { query: { task_id: taskId, verbose: 'true', start_event_id: eventId, limit: '1', order: 'asc' } });
        return eventsOf('task.listMessages', answer).find((event) => event.id === eventId);
      } catch (error) {
        if (error instanceof ManusError && error.code === 'not_found') return undefined;
        throw error;
      }
    },

    async confirm(taskId, eventId, input) {
      const answer = await call('POST', 'task.confirmAction', { body: { task_id: taskId, event_id: eventId, input } });
      return answer.confirmed === true;
    },

    async stop(taskId) {
      await call('POST', 'task.stop', { body: { task_id: taskId } });
    },

    async download(link, maxBytes) {
      const refused = new ManusError('link', 'manus: a file link must be https, or http on this machine');
      let url: URL;
      try {
        url = new URL(link);
      } catch {
        throw refused;
      }
      if (!secure(url) || url.username !== '' || url.password !== '') throw refused;
      let response: Response;
      try {
        response = await get(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch {
        throw new ManusError('network', 'manus: could not fetch the file');
      }
      if (!response.ok) throw new ManusError('http', `manus: the file could not be fetched (HTTP ${response.status})`);
      return readCapped(response, maxBytes);
    },
  };
}
