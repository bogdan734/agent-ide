import { Fragment } from 'react';
import { dollars, type ConfigSummary } from '../shared/ipc';

const PLAIN = /^[\w@%+=:,./-]+$/;

/** The command as a person would type it: a word with spaces or quotes shows in quotes, so the arguments stay countable. */
function commandLine(command: string, args: string[]): string {
  return [command, ...args].map((word) => (PLAIN.test(word) ? word : JSON.stringify(word))).join(' ');
}

/** What `.cockpit.yml` would run, shown before the workspace opens. Cancel has focus, so a stray Enter declines rather than trusts. */
export function TrustPrompt(p: { workspace: string; config: ConfigSummary; busy: boolean; onTrust(): void; onCancel(): void }) {
  return (
    <section className="trust" aria-labelledby="trust-heading">
      <h2 id="trust-heading">Trust this workspace?</h2>
      {p.config.detected === true ? (
        <p>
          agent-ide runs your signed-in agents in <code>{p.workspace}</code>, and the check below before their work is applied. The check runs the project's own scripts: trust only a project you trust.
        </p>
      ) : (
        <p>
          <code>.cockpit.yml</code> in <code>{p.workspace}</code> decides what agent-ide runs there, with your account, and which of your environment variables it receives. Trust it only if you wrote it or have read it.
        </p>
      )}
      <dl>
        <dt>Gate</dt>
        <dd>
          <code>{p.config.gate}</code>
        </dd>
        {p.config.autoAcceptEdits === true && (
          <>
            <dt>Edits</dt>
            <dd>Accepted without asking when they are inside a lane's worktree. Commands, deletes and everything else still ask.</dd>
          </>
        )}
        {p.config.detected === true && (
          <>
            <dt>Agents</dt>
            <dd>{p.config.agents.map((agent) => agent.name).join(', ') || 'none signed in yet'}</dd>
          </>
        )}
        {(p.config.detected === true ? [] : p.config.agents).map((agent) => (
          <Fragment key={agent.name}>
            <dt>Agent {agent.name}</dt>
            <dd>
              <code>{commandLine(agent.command, agent.args)}</code>
              {agent.env.map(({ name, value }) => (
                <span key={name} className="muted">{`sets ${name}=${value}`}</span>
              ))}
              <span className="muted">{agent.envPass.length === 0 ? 'receives no secrets' : `receives ${agent.envPass.join(', ')}`}</span>
              {agent.price !== undefined && (
                <span className="muted">{`priced at ${dollars(agent.price.input)} in, ${dollars(agent.price.output)} out, ${dollars(agent.price.cached)} cached per million tokens`}</span>
              )}
            </dd>
          </Fragment>
        ))}
      </dl>
      <div className="actions">
        <button type="button" autoFocus onClick={p.onCancel}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={p.busy} onClick={p.onTrust}>
          Trust and open
        </button>
      </div>
    </section>
  );
}
