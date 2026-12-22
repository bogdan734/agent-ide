import type { Account } from '../shared/ipc';

type Command = { label: string; command: string; /** Runs at once: a sign-in asks everything it needs itself. */ enter?: true };
/** A service to sign in to: what that gives, what has to be installed first, and the vendor's own commands. */
type Service = { id: Account['id'] | 'github'; name: string; gives: string; needs?: string; commands: Command[] };

/** `server`: the commands run over ssh, where no browser can hand a sign-in back. */
function services(server: boolean): Service[] {
  return [
    {
      id: 'claude',
      name: 'Claude',
      gives: 'Claude Code with your Pro or Max plan, here and as an agent. Anthropic allows a plan only in Claude Code itself, which is what runs.',
      needs: 'Claude Code, from code.claude.com/docs/en/setup',
      commands: [{ label: 'Sign in to Claude', command: 'claude auth login', enter: true }],
    },
    {
      id: 'codex',
      name: 'ChatGPT',
      gives: 'Codex on your ChatGPT plan.',
      needs: 'Node, from nodejs.org',
      commands: [{ label: 'Sign in to ChatGPT', command: `npx -y @openai/codex login${server ? ' --device-auth' : ''}`, enter: true }],
    },
    {
      id: 'github',
      name: 'GitHub',
      gives: 'git pull and push with your account. Clone a repository, then open its folder.',
      needs: 'the GitHub CLI, from cli.github.com',
      commands: [
        { label: 'Sign in to GitHub', command: 'gh auth login --web --git-protocol https && gh auth setup-git', enter: true },
        { label: 'Clone a repository', command: 'cd ~ && gh repo clone ' },
      ],
    },
    {
      id: 'copilot',
      name: 'GitHub Copilot',
      gives: 'Copilot, which has a free plan. Type /login once it runs.',
      needs: 'Node, from nodejs.org',
      commands: [{ label: 'Start Copilot', command: 'npx -y @github/copilot', enter: true }],
    },
    {
      id: 'antigravity',
      name: 'Google',
      gives: 'Antigravity with your Google account.',
      needs: 'the Antigravity CLI, from antigravity.google/docs/cli-getting-started',
      commands: [{ label: 'Start Antigravity', command: 'agy', enter: true }],
    },
    {
      id: 'opencode',
      name: 'Free and other APIs',
      gives: 'OpenCode 2 takes a key from many providers; some, such as OpenRouter and Groq, have free tiers. Type /connect once it runs.',
      needs: 'OpenCode 2, from opencode.ai',
      commands: [{ label: 'Start OpenCode', command: 'opencode', enter: true }],
    },
    {
      id: 'ollama',
      name: 'On this computer',
      gives: 'A local model through Ollama: free, used when nothing else is signed in.',
      needs: 'Ollama, from ollama.com',
      commands: [{ label: 'Get a small coding model', command: 'ollama pull qwen2.5-coder:7b', enter: true }],
    },
  ];
}

const STATES: Record<Account['state'], string> = { ready: '✓ Ready', 'signed-out': 'Not signed in', missing: 'Not installed' };

/**
 * Where a person signs in. Each button puts a vendor's own command on the terminal's line and runs it, so the sign-in
 * is between them and that tool. What is signed in gives the open folder its agents at once.
 */
export function Accounts(p: { server: boolean; accounts?: Account[]; onRun(command: string, service: Service['id']): void; onCheck(): void; onClose(): void }) {
  return (
    <div className="backdrop">
      <div className="dialog setup" role="dialog" aria-modal="true" aria-labelledby="accounts-heading" onKeyDown={(event) => event.key === 'Escape' && p.onClose()}>
        <h2 id="accounts-heading">Accounts</h2>
        <p className="muted">
          Signing in gives the agents at once, with nothing to write. The commands run where your agents run: {p.server ? "the workspace's server" : 'this machine'}. agent-ide saves no password or key. A <code>.cockpit.yml</code> in a folder overrides what is found.
        </p>
        <ul className="accounts">
          {services(p.server).map((service, index) => {
            const account = p.accounts?.find((one) => one.id === service.id);
            return (
              <li key={service.name}>
                <h3>
                  {service.name}
                  {account !== undefined && (
                    <span className={`account-state ${account.state}`}>{`${STATES[account.state]}${account.agents.length > 0 ? `: ${account.agents.join(', ')}` : ''}`}</span>
                  )}
                </h3>
                <p>{service.gives}</p>
                {service.needs !== undefined && account?.state !== 'ready' && <p className="muted">Needs {service.needs}.</p>}
                <div className="actions">
                  {service.commands.map(({ label, command, enter }) => (
                    <button key={label} type="button" autoFocus={index === 0} title={command} onClick={() => p.onRun(enter === true ? `${command}\r` : command, service.id)}>
                      {label}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="actions">
          <button type="button" onClick={p.onCheck}>
            Check again
          </button>
          <button type="button" onClick={p.onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
