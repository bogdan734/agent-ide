import { useState } from 'react';
import { agentBlock, RECIPES, SIGNED_IN, signedInBlock, type Recipe } from '../../core/providers';
import { configText } from '../../core/setup';
import type { FolderView } from '../shared/ipc';
import { folderName } from './places';

const PROGRAMS: Record<string, string> = { claude: 'claude', codex: 'codex', copilot: 'copilot', antigravity: 'agy', opencode: 'opencode' };

type Choice = { id: string; label: string; found: boolean; block(): string };

/** The agents a first setup offers: the signed-in ones that can run there, and a local model when Ollama has one. */
function choicesFor(folder: FolderView, bridge: string): Choice[] {
  const own = SIGNED_IN.flatMap((agent): Choice[] => {
    const found = folder.found.includes(PROGRAMS[agent.id] ?? agent.id);
    // an npx agent fetches itself; the others need their program, and the bridge is only on this machine
    if ((!found && agent.command !== 'npx') || (agent.bridged === true && bridge === '')) return [];
    return [{ id: agent.id, label: agent.label, found, block: () => signedInBlock(agent, { bridge }) }];
  });
  const model = folder.models[0];
  const local = RECIPES.find((recipe) => recipe.id === 'ollama') as Recipe;
  const offline = model === undefined ? [] : [{ id: 'local', label: `Local model: ${model} (free)`, found: true, block: () => agentBlock(local, { name: 'local', model }) }];
  return [...own, ...offline];
}

/** A folder that is not a workspace yet, made one with a check and some agents: written, committed and opened. */
export function Setup(p: { folder: FolderView; bridge: string; busy: boolean; onSetUp(config: string): void; onAccounts(): void; onBack(): void }) {
  const choices = choicesFor(p.folder, p.bridge);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => {
    const installed = choices.filter((choice) => choice.found && choice.id !== 'local');
    return new Set((installed.length > 0 ? installed : choices.filter((choice) => choice.id === 'local')).map((choice) => choice.id));
  });
  const [check, setCheck] = useState(p.folder.check);
  const agents = choices.filter((choice) => picked.has(choice.id));
  const config = configText(check.trim(), agents.map((choice) => choice.block()));
  const toggle = (id: string) => setPicked((current) => new Set(current.has(id) ? [...current].filter((other) => other !== id) : [...current, id]));
  const name = folderName(p.folder.workspace);

  return (
    <section className="folder-setup" aria-label={`Set up ${name}`}>
      <h2>Set up {name}</h2>
      <p className="muted">
        {p.folder.git
          ? 'agent-ide writes .cockpit.yml, which says which agents work here, and commits it.'
          : 'This folder is not a git repository yet: setting up starts one and commits it, without node_modules and files that look like secrets.'}
      </p>
      <label>
        Check before a merge
        <input value={check} onChange={(event) => setCheck(event.target.value)} />
      </label>
      <small className="muted">The check runs the project's own scripts: set up only a project you trust.</small>
      <fieldset>
        <legend>Agents</legend>
        {choices.length === 0 && <p className="muted">No agent is installed here: sign in to one in Accounts.</p>}
        {choices.map((choice) => (
          <label key={choice.id} className="inline">
            <input type="checkbox" aria-label={choice.label} checked={picked.has(choice.id)} onChange={() => toggle(choice.id)} />
            {choice.label}
            {!choice.found && <span className="muted">installs on first use</span>}
          </label>
        ))}
      </fieldset>
      <details>
        <summary>What .cockpit.yml will say</summary>
        <pre>{config}</pre>
      </details>
      <div className="actions">
        <button type="button" className="primary" disabled={p.busy || agents.length === 0 || check.trim() === ''} onClick={() => p.onSetUp(config)}>
          Set up and open
        </button>
        <button type="button" onClick={p.onAccounts}>
          Accounts
        </button>
        <button type="button" onClick={p.onBack}>
          Back
        </button>
      </div>
    </section>
  );
}
