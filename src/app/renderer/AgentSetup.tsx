import { Fragment, useState, type ReactNode } from 'react';
import { accountSignIn, agentBlock, customEndpoint, MANUS_NOTES, manusBlock, RECIPES, SIGNED_IN, signedInBlock, type Recipe, type SignedIn } from '../../core/providers';
import { registryBlock, REGISTRY_URL } from '../../core/registry';
import type { Registry, RegistryAgent } from '../shared/ipc';
import { AgentBlock } from './AgentBlock';
import { messageOf } from './message';
import { bridgeHere } from './places';
import { t } from '../shared/text';

/** What is picked, and how to show it. The key tells a new pick from an edit of the same one, so a pick starts with its own fields. */
type Choice = { key: string; show: () => ReactNode };
type Loading = { state: 'idle' } | { state: 'loading' } | { state: 'failed'; message: string } | { state: 'loaded'; registry: Registry };

function Field(p: { label: string; value: string; placeholder?: string; onChange(value: string): void }) {
  return (
    <label>
      {p.label}
      <input value={p.value} placeholder={p.placeholder} onChange={(event) => p.onChange(event.target.value)} />
    </label>
  );
}

function KeyHint(p: { variable: string | undefined }) {
  return p.variable === undefined ? (
    <p>{t('No key needed.')}</p>
  ) : (
    <p>
      {t('Export your key in the shell that starts agent-ide:')} <code>export {p.variable}=…</code>. {t('The block names this variable and never holds the key.')}
    </p>
  );
}

function RecipeDetail(p: { recipe: Recipe }) {
  const { recipe } = p;
  const [name, setName] = useState(recipe.id);
  const [model, setModel] = useState(recipe.model);
  const [baseUrl, setBaseUrl] = useState(recipe.baseUrl);
  return (
    <section className="setup-detail">
      <h3>{t(recipe.label)}</h3>
      <ul className="notes">
        {recipe.notes.map((note) => (
          <li key={note}>{t(note)}</li>
        ))}
      </ul>
      <p className="muted">
        {t('Read from {docs} on {date}.', { docs: recipe.docs, date: recipe.checked })}
      </p>
      <KeyHint variable={recipe.keyVar} />
      <Field label={t('Agent name')} value={name} onChange={setName} />
      <Field label={t('Model')} value={model} onChange={setModel} />
      <Field label={t('Address')} value={baseUrl} onChange={setBaseUrl} />
      <AgentBlock build={() => agentBlock(recipe, { name: name.trim(), model: model.trim(), baseUrl: baseUrl.trim() })} />
    </section>
  );
}

function SignedInDetail(p: { agent: SignedIn; server: boolean }) {
  const { agent } = p;
  const [name, setName] = useState(agent.id);
  const [account, setAccount] = useState('');
  const [bridge, setBridge] = useState(() => bridgeHere(p.server));
  const signIn = account.trim() === '' ? undefined : accountSignIn(agent, account.trim());
  return (
    <section className="setup-detail">
      <h3>{t(agent.label)}</h3>
      <ul className="notes">
        {agent.notes.map((note) => (
          <li key={note}>{t(note)}</li>
        ))}
      </ul>
      <p className="muted">
        {t('Read from {docs} on {date}.', { docs: agent.docs, date: agent.checked })}
      </p>
      <Field label={t('Agent name')} value={name} onChange={setName} />
      {agent.bridged === true && <Field label={t('Path to the bridge')} value={bridge} placeholder="/path/to/agent-ide/out/claude-cli-acp/main.mjs" onChange={setBridge} />}
      {agent.account !== undefined && <Field label={t('Account folder (for a second account)')} value={account} placeholder="/home/you/.work-account" onChange={setAccount} />}
      {signIn !== undefined && (
        <p>
          {t('Sign this account in once, in a terminal on the machine where the agent runs:')} <code>{signIn}</code>
        </p>
      )}
      {(agent.bridged !== true || bridge.trim() !== '') && <AgentBlock build={() => signedInBlock(agent, { name: name.trim(), account: account.trim(), bridge: bridge.trim() })} />}
    </section>
  );
}

function CustomDetail() {
  const [name, setName] = useState('custom');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [keyVar, setKeyVar] = useState('');
  const typed = baseUrl.trim() !== '' && model.trim() !== '' && keyVar.trim() !== '';
  return (
    <section className="setup-detail">
      <h3>{t('Another Anthropic-compatible server')}</h3>
      <p>{t("Any server that answers the Anthropic API works through Claude's adapter. Its documentation gives the address and the model names; the key stays in your shell.")}</p>
      <Field label={t('Agent name')} value={name} onChange={setName} />
      <Field label={t('Address')} value={baseUrl} placeholder="https://api.example.com/anthropic" onChange={setBaseUrl} />
      <Field label={t('Model')} value={model} onChange={setModel} />
      <Field label={t('Key variable')} value={keyVar} placeholder="EXAMPLE_API_KEY" onChange={setKeyVar} />
      {typed && <AgentBlock build={() => agentBlock(customEndpoint(baseUrl.trim(), model.trim(), keyVar.trim()), { name: name.trim() })} />}
    </section>
  );
}

function ManusDetail() {
  const [name, setName] = useState('manus');
  const [bridge, setBridge] = useState('');
  const [profile, setProfile] = useState('');
  return (
    <section className="setup-detail">
      <h3>Manus</h3>
      <ul className="notes">
        {MANUS_NOTES.map((note) => (
          <li key={note}>{t(note)}</li>
        ))}
      </ul>
      <KeyHint variable="MANUS_API_KEY" />
      <Field label={t('Agent name')} value={name} onChange={setName} />
      <Field label={t('Path to the bridge')} value={bridge} placeholder="/path/to/agent-ide/out/manus-acp/main.mjs" onChange={setBridge} />
      <Field label={t('Profile (optional)')} value={profile} placeholder={t('standard, lite, max or a version such as 1.6-lite')} onChange={setProfile} />
      {bridge.trim() !== '' && <AgentBlock build={() => manusBlock({ bridge: bridge.trim(), name: name.trim(), profile: profile.trim() })} />}
    </section>
  );
}

function startNote(agent: RegistryAgent): string {
  const check = t('Check that the command in the block is the one your install puts on the PATH of the machine where the agent runs.');
  if (agent.launch.command === 'npx') return t('It starts with npx, so Node must be installed where the agent runs. The registry pins the version.');
  if (agent.launch.command === 'uvx') return t('It starts with uvx, so uv must be installed where the agent runs.');
  return agent.install === undefined
    ? t('It is a program to install by hand, and the registry names no page for it. {check}', { check })
    : t('It is a program to install by hand, from {place}. {check}', { place: agent.install, check });
}

function RegistryDetail(p: { agent: RegistryAgent }) {
  const { agent } = p;
  const [name, setName] = useState(agent.id);
  return (
    <section className="setup-detail">
      <h3>{agent.name}</h3>
      <p>{agent.description}</p>
      <p className="muted">
        {t('Version {version}, licence {license}.', { version: agent.version, license: agent.license })}
        {agent.website !== undefined && ` ${t('Website: {url}.', { url: agent.website })}`}
        {agent.repository !== undefined && ` ${t('Source: {url}.', { url: agent.repository })}`}
      </p>
      <p>{startNote(agent)}</p>
      <p>{t('The block gives it none of your environment variables. If it reads a key from the environment, add that variable under')} <code>envPass:</code> {t('yourself.')}</p>
      <Field label={t('Agent name')} value={name} onChange={setName} />
      <AgentBlock build={() => registryBlock(agent, { name: name.trim() })} />
    </section>
  );
}

/**
 * Turns a recipe, a server of your own or an agent of the ACP registry into a block to paste into `.cockpit.yml`.
 * It writes nothing: the file decides what runs with your account, so the person puts the block there and commits it.
 * `loadRegistry` is the only network call, and it runs when the person asks.
 */
export function AgentSetup(p: { loadRegistry(): Promise<Registry>; server: boolean; onClose(): void }) {
  const [choice, setChoice] = useState<Choice>();
  const [registry, setRegistry] = useState<Loading>({ state: 'idle' });

  const load = () => {
    setRegistry({ state: 'loading' });
    p.loadRegistry().then(
      (loaded) => setRegistry({ state: 'loaded', registry: loaded }),
      (error: unknown) => setRegistry({ state: 'failed', message: messageOf(error) }),
    );
  };
  const pick = (key: string, show: Choice['show']) => ({ 'aria-pressed': choice?.key === key, onClick: () => setChoice({ key, show }) });

  return (
    <div className="backdrop">
      <div
        className="dialog setup"
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-heading"
        onKeyDown={(event) => event.key === 'Escape' && p.onClose()}
      >
        <h2 id="setup-heading">{t('Add an agent')}</h2>
        <p className="muted">
          {t('Pick one, copy its block, paste it under')} <code>agents:</code> {t('in')} <code>.cockpit.yml</code> {t('at the root of the repository, commit the file and open the workspace again. agent-ide writes nothing for you and never holds your keys.')}
        </p>
        <fieldset>
          <legend>{t('Your own plans and accounts: the block holds no key')}</legend>
          <div className="picker-row">
            {SIGNED_IN.map((agent) => (
              <button key={agent.id} type="button" className="lane" {...pick(`own:${agent.id}`, () => <SignedInDetail agent={agent} server={p.server} />)}>
                {t(agent.label)}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>{t("Through Claude's adapter: cheap and local models")}</legend>
          <div className="picker-row">
            {RECIPES.map((recipe, index) => (
              <button key={recipe.id} type="button" className="lane" autoFocus={index === 0} {...pick(`recipe:${recipe.id}`, () => <RecipeDetail recipe={recipe} />)}>
                {t(recipe.label)}
              </button>
            ))}
            <button type="button" className="lane" {...pick('custom', () => <CustomDetail />)}>
              {t('Another Anthropic-compatible server')}
            </button>
          </div>
        </fieldset>
        <fieldset>
          <legend>{t('Through a bridge that agent-ide builds: a cloud agent with no ACP of its own')}</legend>
          <div className="picker-row">
            <button type="button" className="lane" {...pick('manus', () => <ManusDetail />)}>
              Manus
            </button>
          </div>
        </fieldset>
        <fieldset>
          <legend>{t('From the ACP registry')}</legend>
          {registry.state !== 'loaded' && (
            <>
              <button type="button" disabled={registry.state === 'loading'} onClick={load}>
                {registry.state === 'loading' ? t('Loading…') : registry.state === 'failed' ? t('Try again') : t('Load the ACP registry')}
              </button>
              <small className="muted">
                {t('Fetches')} <code>{REGISTRY_URL}</code> {t('once. It is the only thing this window fetches.')}
              </small>
            </>
          )}
          {registry.state === 'failed' && (
            <p role="alert" className="error">
              {registry.message}
            </p>
          )}
          {registry.state === 'loaded' && (
            <>
              <ul className="picker">
                {registry.registry.agents.map((agent) => (
                  <li key={agent.id}>
                    <button type="button" className="lane" {...pick(`registry:${agent.id}`, () => <RegistryDetail agent={agent} />)}>
                      <span className="lane-top">
                        <strong>{agent.name}</strong>
                        <span className="muted">
                          {agent.version} · {agent.license}
                        </span>
                      </span>
                      <span className="lane-agent">{agent.description}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {registry.registry.skipped.length > 0 && (
                <details>
                  <summary>
                    {registry.registry.skipped.length === 1 ? t('{n} entry could not be used', { n: 1 }) : t('{n} entries could not be used', { n: registry.registry.skipped.length })}
                  </summary>
                  <ul>
                    {registry.registry.skipped.map((entry) => (
                      <li key={entry.id}>
                        {entry.id}: {entry.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </fieldset>
        {choice !== undefined && <Fragment key={choice.key}>{choice.show()}</Fragment>}
        <div className="actions">
          <button type="button" onClick={p.onClose}>
            {t('Close')}
          </button>
        </div>
      </div>
    </div>
  );
}
