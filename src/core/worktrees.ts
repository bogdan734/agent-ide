import { gitOut, runGit } from './git';
import type { ExecResult, Runner } from './runner-types';
import { serial } from './serial';

/** What a restart needs to know about a lane besides its worktree: kept in the repo's git config, beside its base. */
/** `agent` is absent for a lane a person works by hand. */
export type LaneNote = { agent?: string; task: string; claims: string[] };
export type Lane = { id: string; branch: string; path: string; base: string; note?: LaneNote };
export type FileChange = { path: string; oldPath?: string; status: 'A' | 'M' | 'D' | 'R'; patch: string };

export interface WorktreeManager {
  /** `base` is a branch (or commit) to fork from and later merge back into; the lane keeps the name. A `note` is listed back with the lane. */
  create(id: string, base: string, note?: LaneNote): Promise<Lane>;
  list(): Promise<Lane[]>;
  /** Everything the lane changed since it left its base: agent commits, edits and new files. Touches no index of the lane. */
  diff(id: string): Promise<FileChange[]>;
  /** A side where the file does not exist reads as empty text. */
  fileAt(id: string, path: string, side: 'base' | 'lane'): Promise<string>;
  commit(id: string, message: string): Promise<{ head: string; empty: boolean }>;
  /** Discards the lane's uncommitted work; the branch stays unless `deleteBranch`. */
  remove(id: string, o?: { deleteBranch: boolean }): Promise<void>;
}

const LANE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const BASE_KEY = 'cockpit-base'; // stored as branch.cockpit/<id>.cockpit-base in the repo's git config
const NOTE_KEY = 'cockpit-note'; // the lane's note as one line of JSON, beside the base
const CONFIG_LINE = new RegExp(`^branch\\.cockpit/([a-z0-9-]+)\\.(${BASE_KEY}|${NOTE_KEY}) (.+)$`);

// Appends ".cockpit/" and "node_modules/", which a check may install in a lane, to the repo's info/exclude unless lines
// already say so, without gluing one to a last line that lacks a newline.
export const EXCLUDE_SCRIPT = [
  'set -e',
  'f=$(git rev-parse --git-path info/exclude)',
  'mkdir -p "$(dirname "$f")"',
  'for line in .cockpit/ node_modules/; do',
  '  grep -qxF "$line" "$f" 2>/dev/null && continue',
  '  [ -z "$(tail -c 1 "$f" 2>/dev/null)" ] || echo >> "$f"',
  '  echo "$line" >> "$f"',
  'done',
].join('\n');

// A copy of the lane's index, so looking at the lane never takes the index lock an agent may be using.
const INDEX_COPY_SCRIPT =
  'idx=$(git rev-parse --git-path cockpit-index) && cp "$(git rev-parse --git-path index)" "$idx" && printf %s "$idx"';

function assertLaneId(id: string): void {
  if (!LANE_ID.test(id)) throw new Error(`invalid lane id: "${id}" (use a-z, 0-9 and -, at most 32 characters)`);
}

function assertBase(base: string): void {
  if (base === 'HEAD') throw new Error('base must name a branch or commit, not HEAD');
  if (base === '' || base.startsWith('-') || /\s/.test(base)) throw new Error(`invalid base: "${base}"`);
}

function parseNote(id: string, text: string): LaneNote {
  let value: Partial<LaneNote> | null = null;
  try {
    value = JSON.parse(text) as Partial<LaneNote> | null;
  } catch {
    // reported below, with the text
  }
  const { agent, task, claims } = value ?? {};
  if ((agent === undefined || typeof agent === 'string') && typeof task === 'string' && Array.isArray(claims) && claims.every((c) => typeof c === 'string')) {
    return { agent, task, claims };
  }
  throw new Error(`lane ${id}: ${NOTE_KEY} in the repo's git config is not a lane note: ${text.slice(0, 80)}`);
}

function assertRelativePath(path: string): void {
  if (path === '' || path.startsWith('/') || path.includes('\0') || path.split('/').includes('..')) {
    throw new Error(`invalid path: "${path}"`);
  }
}

function parseNameStatus(text: string): Omit<FileChange, 'patch'>[] {
  const tokens = text.split('\0').slice(0, -1); // the output ends with a NUL
  const next = (): string => {
    const token = tokens.shift();
    if (token === undefined) throw new Error('truncated git diff output');
    return token;
  };
  const changes: Omit<FileChange, 'patch'>[] = [];
  while (tokens.length > 0) {
    const code = next();
    const kind = code[0];
    if (kind === 'R') {
      const oldPath = next();
      changes.push({ status: 'R', oldPath, path: next() });
    } else if (kind === 'A' || kind === 'M' || kind === 'D') {
      changes.push({ status: kind, path: next() });
    } else if (kind === 'T') {
      changes.push({ status: 'M', path: next() }); // a type change shows as a modification
    } else {
      throw new Error(`unsupported change status in git diff: ${code}`);
    }
  }
  return changes;
}

class GitWorktrees implements WorktreeManager {
  private readonly repoRoot: string;
  // Creating and removing a lane write .git/config, which git locks: two at once and one fails.
  private readonly exclusive = serial();

  constructor(
    private readonly runner: Runner,
    repoRoot: string,
  ) {
    this.repoRoot = repoRoot.replace(/\/+$/, '');
  }

  create(id: string, base: string, note?: LaneNote): Promise<Lane> {
    return this.exclusive(() => this.createLane(id, base, note));
  }

  remove(id: string, o: { deleteBranch: boolean } = { deleteBranch: false }): Promise<void> {
    return this.exclusive(() => this.removeLane(id, o));
  }

  private async createLane(id: string, base: string, note?: LaneNote): Promise<Lane> {
    assertLaneId(id);
    assertBase(base);
    if ((await this.run(['rev-parse', '--verify', '--quiet', `${base}^{commit}`])).code !== 0) {
      throw new Error(`unknown base: ${base}`);
    }
    const branch = `cockpit/${id}`;
    if ((await this.run(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0) {
      throw new Error(`lane ${id} already exists`);
    }
    await this.sh(EXCLUDE_SCRIPT, [], this.repoRoot);
    const path = this.pathOf(id);
    await this.git(['worktree', 'add', '--no-track', '-b', branch, path, base]);
    await this.git(['config', '--local', `branch.${branch}.${BASE_KEY}`, base]);
    if (note === undefined) return { id, branch, path, base };
    await this.git(['config', '--local', `branch.${branch}.${NOTE_KEY}`, JSON.stringify(note)]);
    return { id, branch, path, base, note };
  }

  // Lanes are the cockpit worktrees whose base was recorded at create; other worktrees and hand-made cockpit/* branches are not ours.
  async list(): Promise<Lane[]> {
    const [listing, configured] = await Promise.all([
      this.git(['worktree', 'list', '--porcelain']),
      this.run(['config', '--local', '--get-regexp', `^branch\\..+\\.(${BASE_KEY}|${NOTE_KEY})$`]),
    ]);
    if (configured.code > 1) throw new Error(`git config failed (exit ${configured.code}): ${configured.stderr.trim()}`);
    const bases = new Map<string, string>();
    const notes = new Map<string, string>();
    for (const line of configured.stdout.split('\n')) {
      const [, id, key, value] = CONFIG_LINE.exec(line) ?? [];
      if (id !== undefined && value !== undefined) (key === BASE_KEY ? bases : notes).set(id, value);
    }
    const lanes: Lane[] = [];
    for (const block of listing.split(/\n\n+/)) {
      const path = /^worktree (.+)$/m.exec(block)?.[1];
      const id = /^branch refs\/heads\/cockpit\/([a-z0-9-]+)$/m.exec(block)?.[1];
      const base = id === undefined ? undefined : bases.get(id);
      if (path !== undefined && id !== undefined && base !== undefined) {
        const note = notes.get(id);
        lanes.push({ id, branch: `cockpit/${id}`, path, base, ...(note === undefined ? {} : { note: parseNote(id, note) }) });
      }
    }
    return lanes.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  }

  diff(id: string): Promise<FileChange[]> {
    return this.exclusive(() => this.diffLane(id)); // one at a time: every run stages into the lane's single temp index
  }

  async fileAt(id: string, path: string, side: 'base' | 'lane'): Promise<string> {
    assertRelativePath(path);
    const lane = await this.lane(id);
    if (side === 'lane') {
      return this.sh('if [ -f "$1" ]; then cat -- "$1"; fi', [`${lane.path}/${path}`], lane.path);
    }
    const mergeBase = await this.mergeBase(lane);
    const listed = await this.git(['ls-tree', '--name-only', mergeBase, '--', path], { cwd: lane.path });
    if (listed.trim() === '') return '';
    return this.git(['cat-file', 'blob', `${mergeBase}:${path}`], { cwd: lane.path });
  }

  async commit(id: string, message: string): Promise<{ head: string; empty: boolean }> {
    const lane = await this.lane(id);
    const where = { cwd: lane.path };
    await this.git(['add', '--all'], where);
    const staged = await this.run(['diff', '--cached', '--quiet'], where); // exit 1: there is something to commit
    if (staged.code > 1) throw new Error(`git diff failed (exit ${staged.code}): ${staged.stderr.trim()}`);
    if (staged.code === 1) await this.git(['commit', '--message', message], where);
    return { head: (await this.git(['rev-parse', 'HEAD'], where)).trim(), empty: staged.code === 0 };
  }

  private async diffLane(id: string): Promise<FileChange[]> {
    const lane = await this.lane(id);
    const index = await this.stagedCopy(lane);
    const mergeBase = await this.mergeBase(lane);
    const flags = ['diff', '--cached', '--find-renames', '--no-color', '--no-ext-diff', '--no-textconv'];
    const where = { cwd: lane.path, env: { GIT_INDEX_FILE: index } };
    const names = parseNameStatus(await this.git([...flags, '--name-status', '-z', mergeBase], where));
    const text = await this.git([...flags, mergeBase], where);
    const patches = text === '' ? [] : text.split(/^(?=diff --git )/m); // a content line never starts with "diff --git"
    if (names.length !== patches.length) throw new Error(`git diff listed ${names.length} files but ${patches.length} patches`);
    return names.map((change, i) => ({ ...change, patch: patches[i] ?? '' }));
  }

  private async removeLane(id: string, o: { deleteBranch: boolean }): Promise<void> {
    const lane = await this.lane(id);
    await this.git(['worktree', 'remove', '--force', lane.path]);
    if (o.deleteBranch) await this.git(['branch', '--delete', '--force', lane.branch]); // drops its recorded base too
  }

  private pathOf(id: string): string {
    return `${this.repoRoot}/.cockpit/worktrees/${id}`;
  }

  private async lane(id: string): Promise<Lane> {
    assertLaneId(id);
    const branch = `cockpit/${id}`;
    const base = await this.run(['config', '--local', '--get', `branch.${branch}.${BASE_KEY}`]);
    if (base.code !== 0) throw new Error(`no such lane: ${id}`);
    return { id, branch, path: this.pathOf(id), base: base.stdout.trim() };
  }

  private async mergeBase(lane: Lane): Promise<string> {
    return (await this.git(['merge-base', lane.base, 'HEAD'], { cwd: lane.path })).trim();
  }

  /** The lane's index copied aside with everything staged, untracked files included; returns its path. */
  private async stagedCopy(lane: Lane): Promise<string> {
    const index = (await this.sh(INDEX_COPY_SCRIPT, [], lane.path)).trim();
    await this.git(['add', '--all'], { cwd: lane.path, env: { GIT_INDEX_FILE: index } });
    return index;
  }

  private run(args: string[], o: { cwd?: string; env?: Record<string, string> } = {}): Promise<ExecResult> {
    return runGit(this.runner, o.cwd ?? this.repoRoot, args, o.env);
  }

  private git(args: string[], o: { cwd?: string; env?: Record<string, string> } = {}): Promise<string> {
    return gitOut(this.runner, o.cwd ?? this.repoRoot, args, o.env);
  }

  private async sh(script: string, args: string[], cwd: string): Promise<string> {
    const result = await this.runner.exec(['sh', '-c', script, 'sh', ...args], { cwd });
    if (result.code !== 0) throw new Error(`shell step failed (exit ${result.code}): ${result.stderr.trim()}`);
    return result.stdout;
  }
}

export function createWorktreeManager(runner: Runner, repoRoot: string): WorktreeManager {
  return new GitWorktrees(runner, repoRoot);
}
