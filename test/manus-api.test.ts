import { afterEach, describe, expect, it } from 'vitest';
import { manusApi, ManusError, type ManusApi } from '../src/manus-acp/manus-api';
import { startFakeManus, type FakeManus, type FakeScript } from './fixtures/fake-manus';

const KEY = 'sk-test-key-123';
let fake: FakeManus | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

/** `script` is what Manus does with a message, or a whole FakeScript. */
async function setup(script?: FakeScript | FakeScript['message'], over: { sleep?: (ms: number) => Promise<void>; pageSize?: number } = {}): Promise<{ fake: FakeManus; api: ManusApi }> {
  fake = await startFakeManus({
    key: KEY,
    ...(script === undefined ? {} : { script: typeof script === 'function' ? { message: script } : script }),
    ...(over.pageSize === undefined ? {} : { pageSize: over.pageSize }),
  });
  return { fake, api: manusApi({ key: KEY, baseUrl: fake.url, ...(over.sleep === undefined ? {} : { sleep: over.sleep }) }) };
}

describe('manusApi', () => {
  it('creates a task with the key in the header, and returns its id and its page', async () => {
    const { fake, api } = await setup();
    const task = await api.createTask('write a haiku', 'lite');

    expect(task).toEqual({ taskId: 'task_1', url: 'https://manus.im/app/task_1' });
    const [call] = fake.of('task.create');
    expect(call?.key).toBe(KEY);
    expect(call?.body).toEqual({ message: { content: 'write a haiku' }, agent_profile: 'lite' });
  });

  it('leaves the profile out when none is given', async () => {
    const { fake, api } = await setup();
    await api.createTask('hello');
    expect(fake.of('task.create')[0]?.body).toEqual({ message: { content: 'hello' } });
  });

  it('sends a follow-up message to a task', async () => {
    const { fake, api } = await setup();
    const { taskId } = await api.createTask('one');
    await api.sendMessage(taskId, 'two');
    expect(fake.of('task.sendMessage')[0]?.body).toEqual({ task_id: taskId, message: { content: 'two' } });
  });

  it('reads the events of a task oldest first, across pages', async () => {
    const { api } = await setup((task) => {
      task.say('a');
      task.say('b');
      task.status('stopped');
    }, { pageSize: 2 });
    const { taskId } = await api.createTask('go');

    const events = await api.eventsAfter(taskId);
    expect(events.map((event) => event.type)).toEqual(['user_message', 'assistant_message', 'assistant_message', 'status_update']);
    expect(events[1]?.assistant_message?.content).toBe('a');
  });

  it('reads only what came after an event, and nothing when nothing did', async () => {
    const { fake, api } = await setup((task, _text, how) => {
      task.say(`answer ${how}`);
      task.status('stopped');
    }, { pageSize: 2 });
    const { taskId } = await api.createTask('one');
    const first = await api.eventsAfter(taskId);
    const last = first.at(-1)?.id as string;
    expect(await api.eventsAfter(taskId, last)).toEqual([]);

    await api.sendMessage(taskId, 'two');
    const later = await api.eventsAfter(taskId, last);
    expect(later.map((event) => event.type)).toEqual(['user_message', 'assistant_message', 'status_update']);
    expect(later[1]?.assistant_message?.content).toBe('answer send');
    // the first page starts at the event, the rest follow the cursor, and the page asked for is the biggest allowed
    const reads = fake.of('task.listMessages').slice(-2);
    expect(reads[0]?.query).toMatchObject({ order: 'asc', limit: '200', start_event_id: last });
    expect(reads[1]?.query.cursor).toBeDefined();
    expect(reads[1]?.query.start_event_id).toBeUndefined();
  });

  it('reads one event of any kind, the detailed ones too', async () => {
    let target = '';
    const { api } = await setup((task) => {
      target = task.push('tool_used', { tool: 'gmail', status: 'pending_confirmation', params: { messages: [{ to: ['a@example.com'] }] } }).id;
    });
    const { taskId } = await api.createTask('mail');
    const event = await api.event(taskId, target);
    expect(event?.tool_used?.params).toEqual({ messages: [{ to: ['a@example.com'] }] });
    expect(await api.event(taskId, 'nope')).toBeUndefined();
  });

  it('confirms an action with the input given and says whether Manus took it', async () => {
    const { fake, api } = await setup({ confirm: (_task, _event, input) => (input as { accept?: boolean }).accept === true });
    const { taskId } = await api.createTask('x');
    expect(await api.confirm(taskId, 'evt', { accept: true })).toBe(true);
    expect(await api.confirm(taskId, 'evt', { accept: false })).toBe(false);
    expect(fake.of('task.confirmAction')[0]?.body).toEqual({ task_id: taskId, event_id: 'evt', input: { accept: true } });
  });

  it('stops a task', async () => {
    const { fake, api } = await setup();
    const { taskId } = await api.createTask('x');
    await api.stop(taskId);
    expect(fake.of('task.stop')[0]?.body).toEqual({ task_id: taskId });
    expect(fake.tasks.get(taskId)?.events.at(-1)?.status_update).toMatchObject({ agent_status: 'stopped' });
  });

  it('an error answer becomes a ManusError with its code and message', async () => {
    const { api } = await setup();
    const error = await api.sendMessage('task_404', 'hi').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ManusError);
    expect((error as ManusError).code).toBe('not_found');
    expect((error as ManusError).message).toBe('manus: not_found: task not found');
  });

  it('a wrong key says so', async () => {
    fake = await startFakeManus({ key: KEY });
    const api = manusApi({ key: 'another-key', baseUrl: fake.url });
    await expect(api.createTask('x')).rejects.toThrow('manus: unauthenticated: Missing or invalid API key');
  });

  it('never repeats the key, even when the server does', async () => {
    const { fake, api } = await setup();
    fake.answerNext({ status: 400, body: { ok: false, request_id: 'r', error: { code: 'invalid_argument', message: `key ${KEY} is not allowed` } } });
    const error = (await api.createTask('x').catch((e: unknown) => e)) as Error;
    expect(error.message).toBe('manus: invalid_argument: key [key] is not allowed');
    expect(error.message).not.toContain(KEY);
  });

  it('an answer that is not JSON gives the status, nothing else', async () => {
    const { fake, api } = await setup();
    fake.answerNext({ status: 502, raw: '<html>Bad gateway</html>' });
    fake.answerNext({ status: 200, body: { unexpected: true } });
    await expect(api.createTask('x')).rejects.toThrow('manus: HTTP 502');
    await expect(api.createTask('x')).rejects.toThrow('manus: task.create answered in a shape this bridge does not know');
  });

  it('waits and tries again when Manus says rate_limited, with a longer wait each time', async () => {
    const waits: number[] = [];
    const { fake, api } = await setup(undefined, { sleep: async (ms) => void waits.push(ms) });
    const limited = { status: 429, body: { ok: false, request_id: 'r', error: { code: 'rate_limited', message: 'Rate limit exceeded' } } };
    fake.answerNext(limited, limited, limited);

    expect((await api.createTask('x')).taskId).toBe('task_1');
    expect(waits).toHaveLength(3);
    expect(waits[0]).toBeGreaterThanOrEqual(500);
    expect(waits[0]).toBeLessThanOrEqual(1000);
    expect(waits[1]).toBeGreaterThanOrEqual(1000);
    expect(waits[2]).toBeGreaterThanOrEqual(2000);
    expect(waits[2]).toBeLessThanOrEqual(4000);
  });

  it('gives up on a rate limit that does not lift, after five tries', async () => {
    const waits: number[] = [];
    const { fake, api } = await setup(undefined, { sleep: async (ms) => void waits.push(ms) });
    const limited = { status: 429, body: { ok: false, request_id: 'r', error: { code: 'rate_limited', message: 'Rate limit exceeded' } } };
    fake.answerNext(...Array.from({ length: 10 }, () => limited));

    const error = (await api.createTask('x').catch((e: unknown) => e)) as ManusError;
    expect(error.code).toBe('rate_limited');
    expect(waits).toHaveLength(5);
    expect(fake.of('task.create')).toHaveLength(6);
  });

  it('a network failure says so without the address', async () => {
    const api = manusApi({ key: KEY, baseUrl: 'http://127.0.0.1:1' });
    const error = (await api.createTask('x').catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/^manus: could not reach the server/);
    expect(error.message).not.toContain('127.0.0.1');
  });

  it.each([
    ['plain http to another host', 'http://api.example.com'],
    ['a user and password in the address', 'https://user:pass@api.example.com'],
    ['a query in the address', 'https://api.example.com/?a=1'],
    ['something that is not an address', 'api.example.com'],
  ])('refuses %s', (_name, baseUrl) => {
    expect(() => manusApi({ key: KEY, baseUrl })).toThrow('manus: the address must be https, or http on this machine, with no user, query or fragment');
  });

  it('refuses an empty key', () => {
    expect(() => manusApi({ key: '' })).toThrow('manus: no API key');
  });

  describe('download', () => {
    it('fetches a file without sending the key to wherever the link points', async () => {
      const { fake, api } = await setup();
      fake.files.set('report.txt', 'the report');
      const bytes = await api.download(`${fake.url}/files/report.txt`, 1000);
      expect(new TextDecoder().decode(bytes)).toBe('the report');
      expect(fake.calls.find((call) => call.path === '/files/report.txt')?.key).toBeUndefined();
    });

    it('stops a file that is bigger than the cap', async () => {
      const { fake, api } = await setup();
      fake.files.set('big.bin', new Uint8Array(5000));
      await expect(api.download(`${fake.url}/files/big.bin`, 1000)).rejects.toThrow('manus: a file is bigger than 1000 bytes');
    });

    it('takes only https, or http to this machine', async () => {
      const { api } = await setup();
      await expect(api.download('http://example.com/a', 1000)).rejects.toThrow('manus: a file link must be https, or http on this machine');
      await expect(api.download('ftp://example.com/a', 1000)).rejects.toThrow('manus: a file link must be https, or http on this machine');
    });

    it('says what went wrong when the link has expired', async () => {
      const { fake, api } = await setup();
      await expect(api.download(`${fake.url}/files/gone.txt`, 1000)).rejects.toThrow('manus: the file could not be fetched (HTTP 404)');
    });
  });
});
