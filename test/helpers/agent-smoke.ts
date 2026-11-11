import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Cockpit, LaneView } from '../../src/core/cockpit';

const run = promisify(execFile);

export type SmokeResult = {
  lane: LaneView;
  /** What the agent left in hello.txt, or undefined when it left no such file. */
  hello: string | undefined;
  /** How many permission requests the agent raised; every one was allowed. */
  permissions: number;
};

/** Runs `agent` on `prompt` in a lane of the same name, allows each permission request it raises, and reports what it left. */
export async function smokeLane(cockpit: Cockpit, agent: string, prompt: string): Promise<SmokeResult> {
  const answered = new Set<string>();
  const off = cockpit.onChange((view) => {
    const request = view.pendingPermission;
    if (view.id !== agent || request === undefined || answered.has(request.requestId)) return;
    answered.add(request.requestId);
    cockpit.answerPermission(agent, request.requestId, request.options.find((option) => option.kind === 'allow')?.id ?? 'cancel');
  });
  try {
    await cockpit.startLane({ id: agent, agent, prompt }); // settles at the end of the turn; a lane that cannot start is `failed`, not a rejection
  } finally {
    off();
  }
  const lane = cockpit.lanes().find((view) => view.id === agent);
  if (lane === undefined) throw new Error(`lane ${agent} is gone`);
  const wroteHello = (await cockpit.review(agent)).some((change) => change.path === 'hello.txt');
  return { lane, hello: wroteHello ? await cockpit.fileAt(agent, 'hello.txt', 'lane') : undefined, permissions: answered.size };
}

/**
 * Polls the process list and remembers the first process whose arguments hold one of `keys`. The returned
 * function stops the polling and gives that finding, which never repeats the key.
 */
export function watchForKeys(keys: string[], everyMs = 250): () => Promise<string | undefined> {
  let leak: string | undefined;
  let failure: unknown;
  const scan = async (): Promise<void> => {
    const { stdout } = await run('ps', ['-axww', '-o', 'args=']);
    for (const line of stdout.split('\n')) {
      const key = keys.find((candidate) => candidate !== '' && line.includes(candidate));
      if (key !== undefined && leak === undefined) leak = `a process has a key in its arguments: ${line.replaceAll(key, '[key]').slice(0, 120)}`;
    }
  };
  const timer = setInterval(() => void scan().catch((error: unknown) => (failure = error)), everyMs);
  return async () => {
    clearInterval(timer);
    await scan();
    if (failure !== undefined) throw failure;
    return leak;
  };
}
