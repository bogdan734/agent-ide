import type { Runner } from './runner-types';

/** What a folder is before it can be a workspace, and what a first setup would use. */
export type Inspection = {
  /** The top of the git repository the folder is in, or the folder itself when it is in none. */
  root: string;
  git: boolean;
  config: boolean;
  /** A check command the folder's own files suggest, for the gate. */
  check: string;
  /** The agent programs on the PATH of the machine that holds the folder, and its local Ollama models. */
  found: string[];
  models: string[];
};

// The first check whose file is there wins: the order is the order of the lines.
const INSPECT = [
  'cd -- "$1" || exit 3',
  'if top=$(git rev-parse --show-toplevel 2>/dev/null); then echo "git:$top"; cd -- "$top" || exit 3; else echo "root:$(pwd -P)"; fi',
  '[ -f .cockpit.yml ] && echo config',
  `[ -f package.json ] && grep -q '"test"[[:space:]]*:' package.json && ! grep -q 'no test specified' package.json && echo 'check:npm test'`,
  "[ -f Cargo.toml ] && echo 'check:cargo test'",
  "[ -f go.mod ] && echo 'check:go test ./...'",
  "{ [ -f pytest.ini ] || [ -f conftest.py ] || grep -qs pytest pyproject.toml; } && echo 'check:python3 -m pytest'",
  "grep -qs '^test:' Makefile && echo 'check:make test'",
  'for tool in claude codex copilot agy opencode ollama; do command -v "$tool" >/dev/null 2>&1 && echo "found:$tool"; done',
  `command -v ollama >/dev/null 2>&1 && ollama list 2>/dev/null | awk 'NR>1 {print "model:"$1}'`,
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
    found: all('found:'),
    models: all('model:'),
  };
}

/** A `.cockpit.yml` of a check and the blocks of its agents, each made by `providers`. */
export function configText(check: string, agents: string[]): string {
  return `gate: ${JSON.stringify(check)}\nagents:\n${agents.join('')}`;
}

// A repository without commits gets one of everything, but never dependencies or files that look like secrets. The
// commit runs none of the folder's hooks: setup happens before the person has trusted anything it could run.
const SECRETS = ['node_modules/', '.env', '.env.*', '*.pem', '*.key', 'id_rsa*', 'id_ed25519*'];
const WRITE = [
  'cd -- "$1" || exit 3',
  '[ -e .cockpit.yml ] && { echo "$1 already has a .cockpit.yml" >&2; exit 6; }',
  'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || git init -q || exit 4',
  'printf %s "$2" > .cockpit.yml || exit 5',
  'if git rev-parse --verify -q HEAD >/dev/null; then',
  "  git add -- .cockpit.yml && git -c core.hooksPath=/dev/null commit -q -m 'Set up agent-ide' -- .cockpit.yml",
  'else',
  '  exclude=$(git rev-parse --git-path info/exclude) && mkdir -p "$(dirname "$exclude")"',
  `  printf '%s\\n' ${SECRETS.map((line) => `'${line}'`).join(' ')} >> "$exclude"`,
  "  git add -A && git -c core.hooksPath=/dev/null commit -q -m 'Set up agent-ide'",
  'fi',
].join('\n');

/** Writes and commits `.cockpit.yml`, starting git where there is none. Never overwrites one that is there. */
export async function writeSetup(runner: Runner, root: string, config: string): Promise<void> {
  const answer = await runner.exec(['sh', '-c', WRITE, 'sh', root, config]);
  if (answer.code !== 0) throw new Error(`cannot set up ${root}: ${(answer.stderr || answer.stdout).trim()}`);
}
