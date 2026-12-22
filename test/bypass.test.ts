import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCockpit, type Cockpit, type LaneView } from '../src/core/cockpit';
import { createRunner, type Runner } from '../src/core/runner';
import { waitForLaneState } from './helpers/cockpit';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

const FAKE_AGENT = new URL('./fixtures/fake-agent.mjs', import.meta.url).pathname;

let repo: TempRepo;
let runner: Runner;
let cockpit: Cockpit;

beforeEach(async () => {
  isolateGit();
  repo = makeRepo();
  repo.write('.cockpit.yml', ['gate: "true"', 'agents:', '  fake:', '    command: node', `    args: [${JSON.stringify(FAKE_AGENT)}]`, ''].join('\n'));
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
  cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner });
});

afterEach(async () => {
  await cockpit.close();
  await runner.close();
  repo.remove();
});

function lane(id: string): LaneView {
  const view = cockpit.lanes().find((l) => l.id === id);
  if (view === undefined) throw new Error(`no lane ${id}`);
  return view;
}

const said = (id: string) => lane(id).log.filter((entry) => entry.type === 'message' && entry.kind === 'agent').map((entry) => (entry.type === 'message' ? entry.text : ''));
const asked = (id: string) => lane(id).log.filter((entry) => entry.type === 'permission');
const OPTIONS = (options: string[]) => `ask-tool ${JSON.stringify({ title: 'run rm', options })}`;

describe('bypass', () => {
  it('allows a request once without waiting for the person, and the log says so', async () => {
    cockpit.setBypass(true);
    const states: string[] = [];
    cockpit.onChange((changed) => states.push(changed.state));

    await cockpit.startLane({ id: 'a1', agent: 'fake', prompt: OPTIONS(['allow_always', 'allow_once', 'reject_once']) });

    expect(states).not.toContain('awaiting-permission');
    expect(said('a1')).toEqual(['chose allow_once']);
    expect(asked('a1')).toMatchObject([{ title: 'run rm', bypassed: true }]);
    expect(lane('a1').pendingPermission).toBeUndefined();
  });

  it('turned on, answers what is already waiting', async () => {
    const turn = cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask delete the build folder' });
    await waitForLaneState(cockpit, 'a1', 'awaiting-permission');

    cockpit.setBypass(true);
    await turn;

    expect(said('a1')).toEqual(['allowed']);
    expect(asked('a1')).toMatchObject([{ bypassed: true }]);
    expect(lane('a1').state).toBe('review');
  });

  it('turned off, asks again', async () => {
    cockpit.setBypass(true);
    cockpit.setBypass(false);
    void cockpit.startLane({ id: 'a1', agent: 'fake', prompt: 'ask delete the build folder' });

    await waitForLaneState(cockpit, 'a1', 'awaiting-permission');
  });

  it('never chooses allow always for the person', async () => {
    cockpit.setBypass(true);
    void cockpit.startLane({ id: 'a1', agent: 'fake', prompt: OPTIONS(['allow_always', 'reject_once']) });

    await waitForLaneState(cockpit, 'a1', 'awaiting-permission');
  });

  it('leaves a read-only lane refused', async () => {
    cockpit.setBypass(true);

    await expect(cockpit.consult({ id: 'c1', agent: 'fake', prompt: 'ask write a file' })).resolves.toBe('rejected');
  });
});
