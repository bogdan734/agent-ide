import type { Runner } from './runner-types';

/** What a folder is before it can be a workspace. */
export type Inspection = {
  /** The top of the git repository the folder is in, or the folder itself when it is in none. */
  root: string;
  git: boolean;
  config: boolean;
  /** A check command the folder's own files suggest, for the gate. */
  check: string;
};

// The first check whose file is there wins: the order is the order of the lines.
const INSPECT = [
  'cd -- "$1" || exit 3',
  'if top=$(git rev-parse --show-toplevel 2>/dev/null); then echo "git:$top"; cd -- "$top" || exit 3; else echo "root:$(pwd -P)"; fi',
  '[ -f .cockpit.yml ] && echo config',
  // a new lane has nothing installed, so what a JavaScript project needs is installed before its test
  `if [ -f package.json ] && grep -q '"test"[[:space:]]*:' package.json && ! grep -q 'no test specified' package.json; then`,
  "  if [ -f pnpm-lock.yaml ]; then echo 'check:pnpm install --frozen-lockfile && pnpm test'",
  "  elif [ -f yarn.lock ]; then echo 'check:yarn install --frozen-lockfile && yarn test'",
  "  else echo 'check:npm install --no-audit --no-fund --no-save && npm test'; fi",
  'fi',
  "[ -f Cargo.toml ] && echo 'check:cargo test'",
  "[ -f go.mod ] && echo 'check:go test ./...'",
  "{ [ -f pytest.ini ] || [ -f conftest.py ] || grep -qs pytest pyproject.toml; } && echo 'check:python3 -m pytest'",
  "grep -qs '^test:' Makefile && echo 'check:make test'",
  'exit 0',
].join('\n');

export async function inspectFolder(runner: Runner, folder: string): Promise<Inspection> {
  const answer = await runner.exec(['sh', '-c', INSPECT, 'sh', folder]);
  if (answer.code !== 0) throw new Error(`cannot open ${folder}: ${answer.stderr.trim()}`);
  const lines = answer.stdout.split('\n');
  const all = (prefix: string) => lines.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
  const [top] = all('git:');
  return {
    root: top ?? (all('root:')[0] as string),
    git: top !== undefined,
    config: lines.includes('config'),
    check: all('check:')[0] ?? 'true',
  };
}

// A new repository gets one commit of everything, but never dependencies or files that look like secrets. The commit runs
// none of the folder's hooks: it happens before the person has trusted anything they could run.
const SECRETS = ['node_modules/', '.env', '.env.*', '*.pem', '*.key', 'id_rsa*', 'id_ed25519*'];
const START = [
  'cd -- "$1" || exit 3',
  'git rev-parse --verify -q HEAD >/dev/null 2>&1 && exit 0',
  'if [ "$(pwd -P)" = "$(cd -- "$HOME" && pwd -P)" ] || [ "$(pwd -P)" = / ]; then echo "not in your home folder or the whole disk: pick a project folder" >&2; exit 6; fi',
  'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || git init -q || exit 4',
  'exclude=$(git rev-parse --git-path info/exclude) && mkdir -p "$(dirname "$exclude")"',
  `printf '%s\\n' ${SECRETS.map((line) => `'${line}'`).join(' ')} >> "$exclude"`,
  "git add -A && git -c core.hooksPath=/dev/null commit -q --allow-empty -m 'first commit'",
].join('\n');

/** Gives a folder that has no commit a git repository with one: lanes are branches of it. */
export async function ensureRepository(runner: Runner, root: string): Promise<void> {
  const answer = await runner.exec(['sh', '-c', START, 'sh', root]);
  if (answer.code !== 0) throw new Error(`cannot start a repository in ${root}: ${(answer.stderr || answer.stdout).trim()}`);
}
