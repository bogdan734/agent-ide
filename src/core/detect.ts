import type { AgentSpec, Variables } from './agent-session';
import { endpointSpec, RECIPES, SIGNED_IN, signedInSpecs, type Recipe, type SignedIn } from './providers';
import type { Runner } from './runner-types';

export type AccountId = 'claude' | 'codex' | 'copilot' | 'antigravity' | 'opencode' | 'ollama';
/** `agents` are the ones of this service the cockpit uses now: a ready service may be left unused, as a local model is. */
export type Account = { id: AccountId; state: 'ready' | 'signed-out' | 'missing'; agents: string[] };
export type Detected = { agents: Record<string, AgentSpec>; accounts: Account[] };

const PLANS = ['claude', 'codex', 'copilot', 'antigravity', 'opencode'] as const;

// Only the answers leave the shell: a sign-in's status and its files hold email addresses and tokens.
const PROBE = [
  'for tool in claude agy npx; do command -v "$tool" >/dev/null 2>&1 && echo "found:$tool"; done',
  // the two keys are emptied as in the agent, so that only a plan counts
  `command -v claude >/dev/null 2>&1 && ANTHROPIC_API_KEY= ANTHROPIC_AUTH_TOKEN= claude auth status --json 2>/dev/null | grep -q '"loggedIn": *true' && echo in:claude`,
  '[ -s "${CODEX_HOME:-$HOME/.codex}/auth.json" ] && echo in:codex',
  `tr -d ' \\n\\t' 2>/dev/null < "$HOME/.copilot/config.json" | grep -qE '"(loggedInUsers|logged_in_users)":\\[\\{' && echo in:copilot`,
  // OpenCode before 2 reads its permissions under another name, so the rules that make it ask would be ignored
  "command -v opencode >/dev/null 2>&1 && opencode --version 2>/dev/null | grep -qE '^v?2\\.' && echo found:opencode2",
  `grep -qs '"type"' "\${XDG_DATA_HOME:-$HOME/.local/share}/opencode/auth.json" && echo in:opencode`,
  `command -v ollama >/dev/null 2>&1 && ollama list 2>/dev/null | awk 'NR>1 {print "model:"$1}'`,
  'exit 0',
].join('\n');

/**
 * The agents a folder gets without a config: every plan signed in on the machine that holds it; without one, the keys
 * the shell has for other vendors; without those, a local model. `bridge` is the file that runs Claude Code, which
 * exists on this machine only.
 */
export async function detectAgents(runner: Runner, o: { bridge?: string; variables?: Variables } = {}): Promise<Detected> {
  const probe = await runner.exec(['sh', '-c', PROBE], { timeoutMs: 30_000 });
  if (probe.code !== 0) throw new Error(`cannot look for agents: ${probe.stderr.trim()}`);
  const lines = probe.stdout.split('\n');
  const has = (line: string) => lines.includes(line);
  const models = lines.filter((line) => line.startsWith('model:')).map((line) => line.slice('model:'.length));
  const npx = has('found:npx');
  const signed = (id: string, there: boolean): Account['state'] => (!there ? 'missing' : has(`in:${id}`) ? 'ready' : 'signed-out');
  const states: Record<AccountId, Account['state']> = {
    claude: signed('claude', has('found:claude') && (o.bridge ?? '') !== ''),
    codex: signed('codex', npx),
    copilot: signed('copilot', npx),
    antigravity: has('found:agy') ? 'ready' : 'missing', // whether its program is signed in cannot be read
    opencode: signed('opencode', has('found:opencode2')),
    ollama: npx && models.length > 0 ? 'ready' : 'missing',
  };

  const plans = new Map(
    PLANS.filter((id) => states[id] === 'ready').map((id) => [id, signedInSpecs(SIGNED_IN.find((agent) => agent.id === id) as SignedIn, { bridge: o.bridge })]),
  );
  const variables = o.variables ?? ((name: string) => process.env[name]);
  const signedInAgents = [...plans.values()].flat();
  const keyed =
    signedInAgents.length === 0 && npx ? RECIPES.filter((recipe) => recipe.keyVar !== undefined && Boolean(variables(recipe.keyVar))).map((recipe) => endpointSpec(recipe)) : [];
  const model = models.find((name) => name.includes('coder')) ?? models[0];
  const local =
    signedInAgents.length === 0 && keyed.length === 0 && npx && model !== undefined
      ? [endpointSpec(RECIPES.find((recipe) => recipe.id === 'ollama') as Recipe, { name: 'local', model })]
      : [];

  const used = (id: AccountId) => (id === 'ollama' ? local : (plans.get(id) ?? [])).map((spec) => spec.id);
  return {
    agents: Object.fromEntries([...signedInAgents, ...keyed, ...local].map((spec) => [spec.id, spec])),
    accounts: ([...PLANS, 'ollama'] as const).map((id) => ({ id, state: states[id], agents: used(id) })),
  };
}
