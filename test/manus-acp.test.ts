import { lstat, mkdtemp, readdir, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { client, PROTOCOL_VERSION, type RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { manusAgent, profileOf } from '../src/manus-acp/manus-agent';
import { manusApi } from '../src/manus-acp/manus-api';
import { startFakeManus, type FakeManus, type FakeScript, type FakeTask } from './fixtures/fake-manus';

const KEY = 'sk-test-key-123';
const ACCEPT_ONLY = { type: 'object', properties: { accept: { type: 'boolean' }, save_draft: { type: 'boolean' } }, required: ['accept'] };
const MAIL_WAIT = (target: string, schema: unknown = ACCEPT_ONLY) => ({
  waiting_for_event_id: target,
  waiting_for_event_type: 'gmailSendAction',
  waiting_description: 'Send email to a@example.com',
  confirm_input_schema: schema,
});

const open: { fake: FakeManus; stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of open.splice(0)) {
    await one.stop();
    await one.fake.close();
  }
});

type Answer = 'allow' | 'reject' | 'cancel';

/** The bridge connected in process to an ACP client that records what it is told and asked, over a fake Manus. */
async function connect(script: FakeScript | FakeScript['message'], o: { pageSize?: number } = {}) {
  const fake = await startFakeManus({ key: KEY, script: typeof script === 'function' ? { message: script } : script, ...o });
  const { app, stopRunning } = manusAgent({ api: manusApi({ key: KEY, baseUrl: fake.url }), pollMs: 1 });
  open.push({ fake, stop: stopRunning });
  const said: string[] = [];
  const asked: RequestPermissionRequest[] = [];
  let answer: Answer = 'allow';
  const connection = client({ name: 'test' })
    .onRequest('session/request_permission', ({ params }) => {
      asked.push(params);
      return { outcome: answer === 'cancel' ? { outcome: 'cancelled' as const } : { outcome: 'selected' as const, optionId: answer } };
    })
    .onNotification('session/update', ({ params }) => {
      const update = params.update;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') said.push(update.content.text);
    })
    .connect(app);
  const init = await connection.agent.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
  const cwd = await mkdtemp(join(tmpdir(), 'manus-acp-'));
  const { sessionId } = await connection.agent.request('session/new', { cwd, mcpServers: [] });
  return {
    fake,
    init,
    cwd,
    said,
    asked,
    sessionId,
    connection,
    stopRunning,
    answerWith: (next: Answer) => void (answer = next),
    prompt: (text: string) => connection.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }),
  };
}

/** Waits until `check` holds, for a turn that is still going. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
}

const finish = (task: FakeTask, ...words: string[]) => {
  for (const word of words) task.say(word);
  task.status('stopped');
};

describe('the Manus bridge', () => {
  it('offers no modes, no sign-in and no loading of old sessions', async () => {
    const { init, fake } = await connect(() => {});
    expect(init.authMethods).toEqual([]);
    expect(init.agentCapabilities?.loadSession).toBeFalsy();
    expect(fake.calls).toEqual([]); // nothing is sent to Manus before there is a prompt
  });

  it('the first prompt creates a task, streams what Manus says and ends when it stops', async () => {
    const { prompt, said, fake } = await connect((task) => {
      task.status('running');
      finish(task, 'Hello', 'World');
    });
    expect(await prompt('say hello')).toEqual({ stopReason: 'end_turn' });
    expect(said).toEqual(['Hello', 'World']);
    expect(fake.of('task.create')).toHaveLength(1);
    expect(fake.of('task.create')[0]?.body).toEqual({ message: { content: 'say hello' } });
  });

  it('keeps asking until the task has finished', async () => {
    const { prompt, said, fake } = await connect((task) => {
      task.status('running');
      setTimeout(() => task.say('part one'), 30);
      setTimeout(() => finish(task, 'part two'), 60);
    });
    expect(await prompt('go')).toEqual({ stopReason: 'end_turn' });
    expect(said).toEqual(['part one', 'part two']);
    expect(fake.of('task.listMessages').length).toBeGreaterThan(3);
  });

  it('does not pile up listeners on a turn that takes many polls', async () => {
    const warnings: string[] = [];
    const watch = (warning: Error) => void warnings.push(warning.name);
    process.on('warning', watch);
    try {
      const { prompt } = await connect((task) => {
        task.status('running');
        setTimeout(() => finish(task, 'late'), 80);
      });
      await prompt('go');
      await new Promise((resolve) => setImmediate(resolve)); // warnings are emitted on the next tick
    } finally {
      process.off('warning', watch);
    }
    expect(warnings).not.toContain('MaxListenersExceededWarning');
  });

  it('a second prompt goes to the same task and does not repeat what was said before', async () => {
    const { prompt, said, fake } = await connect((task, _text, how) => finish(task, how === 'create' ? 'first' : 'second'));
    await prompt('one');
    await prompt('two');
    expect(said).toEqual(['first', 'second']);
    expect(fake.of('task.create')).toHaveLength(1);
    expect(fake.of('task.sendMessage')[0]?.body).toEqual({ task_id: 'task_1', message: { content: 'two' } });
  });

  it('puts every text block and every link of a prompt into the message', async () => {
    const { connection, sessionId, fake } = await connect((task) => finish(task, 'ok'));
    await connection.agent.request('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: 'Summarise this' },
        { type: 'resource_link', name: 'spec', uri: 'file:///repo/docs/spec.md' },
        { type: 'resource', resource: { uri: 'file:///repo/a.txt', text: 'the text of a' } },
      ],
    });
    expect(fake.of('task.create')[0]?.body).toEqual({
      message: { content: 'Summarise this\n[spec](file:///repo/docs/spec.md)\nthe text of a' },
    });
  });

  it('refuses a prompt that has no text', async () => {
    const { connection, sessionId, fake } = await connect(() => {});
    await expect(connection.agent.request('session/prompt', { sessionId, prompt: [] })).rejects.toThrow('manus: the prompt has no text');
    expect(fake.calls).toEqual([]);
  });

  it('a question from Manus ends the turn, and the next prompt is the answer', async () => {
    const { prompt, said, asked, fake } = await connect((task, _text, how) => {
      if (how === 'create') {
        task.say('Which format?');
        task.status('waiting', { waiting_for_event_type: 'messageAskUser' });
      } else finish(task, 'Done');
    });
    expect(await prompt('export it')).toEqual({ stopReason: 'end_turn' });
    expect(said).toEqual(['Which format?']);
    expect(await prompt('PDF')).toEqual({ stopReason: 'end_turn' });
    expect(said).toEqual(['Which format?', 'Done']);
    expect(asked).toEqual([]);
    expect(fake.of('task.sendMessage')[0]?.body).toEqual({ task_id: 'task_1', message: { content: 'PDF' } });
  });

  describe('an action that waits for confirmation', () => {
    const waitForMail = (task: FakeTask) => {
      const target = task.push('tool_used', { tool: 'gmail', description: 'Preparing Gmail messages', params: { messages: [{ to: ['a@example.com'] }] } });
      task.status('waiting', MAIL_WAIT(target.id));
    };

    it('is put to the person, and allowed confirms exactly that event with accept: true', async () => {
      const { prompt, said, asked, fake } = await connect({
        message: waitForMail,
        confirm: (task) => {
          finish(task, 'Sent');
        },
      });
      expect(await prompt('mail them')).toEqual({ stopReason: 'end_turn' });

      expect(asked).toHaveLength(1);
      expect(asked[0]?.toolCall.title).toBe('Send email to a@example.com');
      expect(asked[0]?.toolCall.rawInput).toEqual({ messages: [{ to: ['a@example.com'] }] });
      expect(asked[0]?.options.map((option) => option.kind)).toEqual(['allow_once', 'reject_once']);
      expect(fake.of('task.confirmAction')[0]?.body).toEqual({ task_id: 'task_1', event_id: 'task_1_evt_2', input: { accept: true } });
      expect(said).toEqual(['Sent']);
    });

    it('rejected confirms nothing: a plain message tells Manus to skip it and go on', async () => {
      const { prompt, said, answerWith, fake } = await connect((task, _text, how) => (how === 'create' ? waitForMail(task) : finish(task, 'Skipped it')));
      answerWith('reject');
      expect(await prompt('mail them')).toEqual({ stopReason: 'end_turn' });

      expect(fake.of('task.confirmAction')).toEqual([]);
      const sent = fake.of('task.sendMessage')[0]?.body as { message: { content: string } };
      expect(sent.message.content).toMatch(/did not approve/);
      expect(said).toEqual(['Skipped it']);
    });

    it('is left to the person, with the task page, when its input is more than accept', async () => {
      const { prompt, said, asked, fake } = await connect((task) => {
        const target = task.push('tool_used', { tool: 'browser' });
        task.status('waiting', MAIL_WAIT(target.id, { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] }));
      });
      expect(await prompt('x')).toEqual({ stopReason: 'end_turn' });
      expect(asked).toEqual([]);
      expect(fake.of('task.confirmAction')).toEqual([]);
      expect(said.join('')).toContain('Send email to a@example.com');
      expect(said.join('')).toContain('https://manus.im/app/task_1');
    });

    it('is left to the person when Manus says nothing about what it waits for', async () => {
      const { prompt, said, asked } = await connect((task) => task.status('waiting'));
      expect(await prompt('x')).toEqual({ stopReason: 'end_turn' });
      expect(asked).toEqual([]);
      expect(said.join('')).toContain('https://manus.im/app/task_1');
    });

    it('stops with the task when the person cancels the question', async () => {
      const { prompt, answerWith, fake } = await connect(waitForMail);
      answerWith('cancel');
      expect(await prompt('mail them')).toEqual({ stopReason: 'cancelled' });
      expect(fake.of('task.stop')).toHaveLength(1);
      expect(fake.of('task.confirmAction')).toEqual([]);
    });

    it('says so, and ends the turn, when Manus does not take the confirmation', async () => {
      const { prompt, said } = await connect({ message: waitForMail, confirm: () => false });
      expect(await prompt('mail them')).toEqual({ stopReason: 'end_turn' });
      expect(said.join('')).toContain('did not take');
    });
  });

  it('a task that fails fails the prompt, in the words of Manus', async () => {
    const { prompt } = await connect((task) => {
      task.push('error_message', { error_type: 'quota', content: 'credits are used up' });
      task.status('error');
    });
    await expect(prompt('x')).rejects.toThrow('Manus: credits are used up');
  });

  it('a failed task with no explanation still says it failed', async () => {
    const { prompt } = await connect((task) => task.status('error'));
    await expect(prompt('x')).rejects.toThrow('Manus: the task failed');
  });

  it('cancel stops the task and ends the turn as cancelled', async () => {
    const { prompt, connection, sessionId, fake } = await connect((task) => task.status('running'));
    const turn = prompt('long job');
    await until(() => fake.of('task.listMessages').length > 2);
    await connection.agent.notify('session/cancel', { sessionId });
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(fake.of('task.stop')).toEqual([{ path: '/v2/task.stop', query: {}, body: { task_id: 'task_1' }, key: KEY }]);
  });

  it('stopRunning stops the task of a turn that is still going, and only those', async () => {
    const { prompt, stopRunning, fake } = await connect((task, text) => (text === 'long job' ? task.status('running') : finish(task, 'quick')));
    const turn = prompt('long job');
    await until(() => fake.of('task.listMessages').length > 2);
    await stopRunning();
    await turn;
    expect(fake.of('task.stop')).toHaveLength(1);

    await stopRunning();
    expect(fake.of('task.stop')).toHaveLength(1); // nothing is running now
  });

  describe('when Manus cannot be reached', () => {
    it('tries again after a failed poll', async () => {
      const { prompt, said, fake } = await connect((task) => {
        task.status('running');
        setTimeout(() => finish(task, 'late'), 40);
      });
      const turn = prompt('go');
      await until(() => fake.of('task.listMessages').length > 0);
      fake.answerNext({ status: 502, raw: 'bad gateway' });
      expect(await turn).toEqual({ stopReason: 'end_turn' });
      expect(said).toEqual(['late']);
    });

    it('gives up after three failed polls in a row, and stops the task', async () => {
      const { prompt, fake } = await connect((task) => task.status('running'));
      const turn = prompt('go');
      await until(() => fake.of('task.listMessages').length > 0);
      fake.answerNext(...Array.from({ length: 10 }, () => ({ status: 502, raw: 'bad gateway' })));
      await expect(turn).rejects.toThrow('manus: HTTP 502');
      expect(fake.of('task.stop')).toHaveLength(1);
    });

    it('does not retry what retrying cannot mend', async () => {
      const { prompt, fake } = await connect((task) => task.status('running'));
      const turn = prompt('go');
      await until(() => fake.of('task.listMessages').length > 0);
      fake.answerNext({ status: 401, body: { ok: false, request_id: 'r', error: { code: 'unauthenticated', message: 'Missing or invalid API key' } } });
      await expect(turn).rejects.toThrow('manus: unauthenticated');
      expect(fake.of('task.listMessages').length).toBeLessThan(10);
    });
  });

  describe('files Manus attaches', () => {
    /** A session whose Manus attaches `names` to its answer; `files` holds the bytes behind the links. */
    async function withFiles(files: Record<string, string>, names = Object.keys(files)) {
      let fake!: FakeManus;
      const session = await connect((task) => {
        task.say('Report ready', names.map((filename) => ({ type: 'file', filename, url: `${fake.url}/files/${encodeURIComponent(filename)}` })));
        task.status('stopped');
      });
      fake = session.fake;
      for (const [name, text] of Object.entries(files)) fake.files.set(name, text);
      return session;
    }

    it('are saved under manus-output in the session directory, and the turn says where', async () => {
      const session = await withFiles({ 'report.txt': 'the report' });
      await session.prompt('write it');

      expect(await readFile(join(session.cwd, 'manus-output', 'report.txt'), 'utf8')).toBe('the report');
      expect(session.said.join('\n')).toContain('manus-output/report.txt');
    });

    it('keep their own name only: a path in it is cut off, and an earlier file is never overwritten', async () => {
      const session = await withFiles({ '../../evil.txt': 'one', 'a/b/evil.txt': 'two' });
      await session.prompt('write it');

      expect((await readdir(join(session.cwd, 'manus-output'))).sort()).toEqual(['evil-2.txt', 'evil.txt']);
      expect(await readFile(join(session.cwd, 'manus-output', 'evil.txt'), 'utf8')).toBe('one');
      expect(await readFile(join(session.cwd, 'manus-output', 'evil-2.txt'), 'utf8')).toBe('two');
    });

    it('that cannot be fetched are reported, and the turn goes on', async () => {
      const session = await withFiles({}, ['gone.txt']);
      expect(await session.prompt('write it')).toEqual({ stopReason: 'end_turn' });
      expect(session.said.join('\n')).toMatch(/Could not save gone\.txt: manus: the file could not be fetched \(HTTP 404\)/);
    });

    it('are not written through a manus-output that is a link out of the directory', async () => {
      const session = await withFiles({ 'report.txt': 'the report' });
      const outside = await mkdtemp(join(tmpdir(), 'manus-outside-'));
      await symlink(outside, join(session.cwd, 'manus-output'));
      await session.prompt('write it');

      expect(await readdir(outside)).toEqual([]);
      expect(session.said.join('\n')).toContain('Could not save report.txt');
      expect((await lstat(join(session.cwd, 'manus-output'))).isSymbolicLink()).toBe(true);
    });
  });
});

describe('profileOf', () => {
  it.each(['standard', 'lite', 'max', 'max-medium', 'max-high', 'max-extra', 'max-ultra', '1.6', 'manus-1.6-lite', '1.6-max-high'])('takes %s', (profile) => {
    expect(profileOf(profile)).toBe(profile);
  });

  it('takes none', () => {
    expect(profileOf(undefined)).toBeUndefined();
    expect(profileOf('')).toBeUndefined();
  });

  it.each(['fast', 'MAX', 'lite; drop', '1.6-huge'])('refuses %s and does not repeat it', (profile) => {
    expect(() => profileOf(profile)).toThrow('manus: MANUS_AGENT_PROFILE must be standard, lite, max, max-medium, max-high, max-extra, max-ultra or a version such as 1.6-lite');
    try {
      profileOf(profile);
    } catch (error) {
      expect((error as Error).message).not.toContain(profile);
    }
  });
});
