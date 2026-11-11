// A local stand-in for the Manus API v2 (https://api.manus.ai), following open.manus.ai/docs/v2/openapi_v2.json as read on 2026-11-11:
// the {ok, request_id, ...} envelope, task.create, task.sendMessage, task.listMessages (order, limit, cursor, start_event_id,
// verbose), task.confirmAction and task.stop, 429 with `rate_limited`, and a `/files/<name>` route for attachment downloads.
// What the agent does is up to the test: `script` is called when a message arrives and pushes the events it wants.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type FakeEvent = { id: string; type: string; timestamp: number } & Record<string, unknown>;

export type FakeTask = {
  id: string;
  events: FakeEvent[];
  /** Adds an event with the next id; `body` is what sits under the key named like the type (`assistant_message: { content }`). */
  push(type: string, body?: Record<string, unknown>): FakeEvent;
  say(content: string, attachments?: Record<string, unknown>[]): FakeEvent;
  status(agentStatus: 'running' | 'stopped' | 'waiting' | 'error', detail?: Record<string, unknown>): FakeEvent;
};

export type FakeScript = {
  /** A message reached the task: the first one with `create`, later ones with `send`. */
  message?(task: FakeTask, text: string, how: 'create' | 'send'): void;
  /** task.confirmAction came in; the answer says whether the input was taken (default true). */
  confirm?(task: FakeTask, eventId: string, input: unknown): boolean | void;
};

export type FakeCall = { path: string; query: Record<string, string>; body: unknown; key: string | undefined };

export type FakeManus = {
  /** http://127.0.0.1:<port> */
  url: string;
  calls: FakeCall[];
  tasks: Map<string, FakeTask>;
  /** Bytes served at `<url>/files/<name>`. */
  files: Map<string, string | Uint8Array>;
  /** The next requests get this answer instead, one answer each, before anything else happens. */
  answerNext(...answers: { status: number; body?: unknown; raw?: string; headers?: Record<string, string> }[]): void;
  /** Calls to one route, e.g. `of('task.stop')`. */
  of(route: string): FakeCall[];
  close(): Promise<void>;
};

const TERSE = new Set(['user_message', 'assistant_message', 'error_message', 'status_update', 'user_stop']);

/** `pageSize` caps how many events one task.listMessages answer holds, whatever `limit` asks: a server may send fewer. */
export async function startFakeManus(o: { key: string; script?: FakeScript; pageSize?: number }): Promise<FakeManus> {
  const calls: FakeCall[] = [];
  const tasks = new Map<string, FakeTask>();
  const files = new Map<string, string | Uint8Array>();
  const forced: { status: number; body?: unknown; raw?: string; headers?: Record<string, string> }[] = [];
  let requests = 0;

  const newTask = (): FakeTask => {
    const id = `task_${tasks.size + 1}`;
    const events: FakeEvent[] = [];
    const task: FakeTask = {
      id,
      events,
      push(type, body) {
        const event = { id: `${id}_evt_${events.length + 1}`, type, timestamp: 1_700_000_000 + events.length, ...(body === undefined ? {} : { [type]: body }) } as FakeEvent;
        events.push(event);
        return event;
      },
      say: (content, attachments) => task.push('assistant_message', { content, ...(attachments === undefined ? {} : { attachments }) }),
      status: (agentStatus, detail) => task.push('status_update', { agent_status: agentStatus, ...(detail === undefined ? {} : { status_detail: detail }) }),
    };
    tasks.set(id, task);
    return task;
  };

  const reply = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const fail = (res: ServerResponse, status: number, code: string, message: string) =>
    reply(res, status, { ok: false, request_id: `req_${requests}`, error: { code, message } });
  const ok = (res: ServerResponse, body: Record<string, unknown> = {}) => reply(res, 200, { ok: true, request_id: `req_${requests}`, ...body });

  const readBody = async (req: IncomingMessage): Promise<unknown> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    return text === '' ? undefined : JSON.parse(text);
  };

  const server = createServer((req, res) => {
    void (async () => {
      requests++;
      const url = new URL(req.url ?? '/', 'http://fake');
      const body = await readBody(req);
      const key = req.headers['x-manus-api-key'];
      calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), body, key: typeof key === 'string' ? key : undefined });

      const answer = forced.shift();
      if (answer?.raw !== undefined) {
        res.writeHead(answer.status, { 'content-type': 'text/html', ...answer.headers });
        return void res.end(answer.raw);
      }
      if (answer !== undefined) return reply(res, answer.status, answer.body ?? {}, answer.headers);

      if (url.pathname.startsWith('/files/')) {
        const file = files.get(decodeURIComponent(url.pathname.slice('/files/'.length)));
        if (file === undefined) return fail(res, 404, 'not_found', 'no such file');
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return void res.end(file);
      }
      if (key !== o.key) return fail(res, 401, 'unauthenticated', 'Missing or invalid API key');

      const input = (body ?? {}) as { task_id?: string; message?: { content?: unknown }; event_id?: string; input?: unknown };
      const taskId = url.searchParams.get('task_id') ?? input.task_id;
      const taskOf = () => (taskId == null ? undefined : tasks.get(taskId));
      const text = typeof input.message?.content === 'string' ? input.message.content : '';

      switch (url.pathname) {
        case '/v2/task.create': {
          if (typeof input.message?.content !== 'string') return fail(res, 400, 'invalid_argument', 'message.content is required');
          const task = newTask();
          task.push('user_message', { content: text });
          o.script?.message?.(task, text, 'create');
          return ok(res, { task_id: task.id, task_title: 'Untitled', task_url: `https://manus.im/app/${task.id}` });
        }
        case '/v2/task.sendMessage': {
          const task = taskOf();
          if (task === undefined) return fail(res, 404, 'not_found', 'task not found');
          task.push('user_message', { content: text });
          o.script?.message?.(task, text, 'send');
          return ok(res, { task_id: task.id });
        }
        case '/v2/task.listMessages': {
          const task = taskOf();
          if (task === undefined) return fail(res, 404, 'not_found', 'task not found');
          const verbose = url.searchParams.get('verbose') === 'true';
          const all = verbose ? task.events : task.events.filter((event) => TERSE.has(event.type));
          const ordered = url.searchParams.get('order') === 'asc' ? all : [...all].reverse();
          const limit = Math.min(Number(url.searchParams.get('limit') ?? 50), o.pageSize ?? 200);
          const cursor = url.searchParams.get('cursor');
          const startEvent = url.searchParams.get('start_event_id');
          let start = 0;
          if (cursor !== null) start = Number(cursor);
          else if (startEvent !== null) {
            start = ordered.findIndex((event) => event.id === startEvent);
            if (start === -1) return fail(res, 404, 'not_found', 'event not found');
          }
          const page = ordered.slice(start, start + limit);
          const next = start + page.length;
          return ok(res, { task_id: task.id, messages: page, has_more: next < ordered.length, ...(next < ordered.length ? { next_cursor: String(next) } : {}) });
        }
        case '/v2/task.confirmAction': {
          const task = taskOf();
          if (task === undefined) return fail(res, 404, 'not_found', 'task not found');
          const confirmed = o.script?.confirm?.(task, input.event_id ?? '', input.input) ?? true;
          return ok(res, { task_id: task.id, confirmed });
        }
        case '/v2/task.stop': {
          const task = taskOf();
          if (task === undefined) return fail(res, 404, 'not_found', 'task not found');
          task.push('user_stop', {});
          task.status('stopped');
          return ok(res);
        }
        default:
          return fail(res, 404, 'not_found', `no route ${url.pathname}`);
      }
    })().catch((error: unknown) => fail(res, 500, 'internal', String(error)));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    tasks,
    files,
    answerNext: (...answers) => void forced.push(...answers),
    of: (route) => calls.filter((call) => call.path === `/v2/${route}`),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
