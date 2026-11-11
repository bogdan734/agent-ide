import { spawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCockpit, type Cockpit } from '../src/core/cockpit';
import { smokeLane, watchForKeys } from './helpers/agent-smoke';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

const FAKE_AGENT = new URL('./fixtures/fake-agent.mjs', import.meta.url).pathname;
const KEY = 'sk-smoke-secret-0123456789';

let repo: TempRepo;
let cockpit: Cockpit;

beforeEach(async () => {
  isolateGit();
  vi.stubEnv('COCKPIT_SMOKE_KEY', KEY);
  repo = makeRepo();
  repo.write(
    '.cockpit.yml',
    [
      'gate: "true"',
      'agents:',
      '  fake:',
      '    command: node',
      `    args: [${JSON.stringify(FAKE_AGENT)}]`,
      '    envPass: [COCKPIT_SMOKE_KEY]',
      '  broken:',
      '    command: no-such-agent-binary',
      '',
    ].join('\n'),
  );
  repo.commitAll('init');
  cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir } });
});

afterEach(async () => {
  await cockpit.close();
  repo.remove();
  vi.unstubAllEnvs();
});

describe('smokeLane', () => {
  it('returns the file the agent wrote and counts no permission request when none was raised', async () => {
    const result = await smokeLane(cockpit, 'fake', 'edit hello.txt hello');
    expect(result.lane.state).toBe('review');
    expect(result.hello).toBe('hello');
    expect(result.permissions).toBe(0);
  });

  it('allows a permission request, so the agent finishes its turn', async () => {
    const result = await smokeLane(cockpit, 'fake', 'ask write hello.txt');
    expect(result.permissions).toBe(1);
    expect(result.lane.state).toBe('review');
    expect(result.hello).toBeUndefined(); // the fake agent only asks here, it writes nothing
  });

  it('returns a lane that could not start, with its error, instead of waiting for it', async () => {
    const result = await smokeLane(cockpit, 'broken', 'edit hello.txt hello');
    expect(result.lane.state).toBe('failed');
    expect(result.lane.error).toMatch(/no-such-agent-binary/);
    expect(result.hello).toBeUndefined();
  });
});

describe('watchForKeys', () => {
  it('names a process that carries a key in its arguments, without repeating the key', async () => {
    const stop = watchForKeys([KEY], 50);
    // $0 is the key, so it shows in the process list; two commands, or the shell would exec the first and drop $0
    const child = spawn('sh', ['-c', 'sleep 3; true', KEY], { stdio: 'ignore' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    child.kill('SIGKILL');
    const leak = await stop();
    expect(leak).toMatch(/key in its arguments/);
    expect(leak?.includes(KEY)).toBe(false);
  });

  it('finds nothing when no process carries the key', async () => {
    const stop = watchForKeys([KEY], 50);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await stop()).toBeUndefined();
  });
});
