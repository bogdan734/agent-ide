import type { Runner } from './runner-types';
import type { Lane } from './worktrees';

export type GateResult = { ok: boolean; code: number; durationMs: number; tail: string };

const TAIL_LINES = 200;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
// stderr joins stdout, so the tail reads as a terminal would have shown it; the gate text is an argument to eval, never spliced into the script
const GATE_SCRIPT = 'exec 2>&1; eval "$1"';

/** Runs the project's check command in the lane worktree. A timeout kills its whole process tree and reports code 124. */
export async function runGate(runner: Runner, lane: Lane, gate: string, o: { timeoutMs?: number } = {}): Promise<GateResult> {
  if (gate.trim() === '') throw new Error('gate command is empty: it would pass everything');
  const started = Date.now();
  const result = await runner.exec(['sh', '-c', GATE_SCRIPT, 'sh', gate], {
    cwd: lane.path,
    timeoutMs: o.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  const output = result.stdout + result.stderr; // stderr is only what the runner itself reports, such as a dropped ssh connection
  return { ok: result.code === 0, code: result.code, durationMs: Date.now() - started, tail: lastLines(output, TAIL_LINES) };
}

function lastLines(text: string, count: number): string {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop(); // the newline that ends the output
  return lines.slice(-count).join('\n');
}
