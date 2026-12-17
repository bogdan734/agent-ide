/** A service to sign in to: what that gives, what has to be installed first, and the vendor's own commands. */
type Account = { name: string; gives: string; needs?: string; commands: { label: string; command: string }[] };

/** `server`: the commands run over ssh, where no browser can hand a sign-in back. */
function accounts(server: boolean): Account[] {
  return [
    {
      name: 'Claude',
      gives: 'Claude Code with your Pro or Max plan, or an API key, here and as an agent in lanes. Anthropic allows a plan only in Claude Code itself, which is what runs.',
      needs: 'Claude Code, from code.claude.com/docs/en/setup',
      commands: [{ label: 'Start Claude Code', command: 'claude' }],
    },
    {
      name: 'ChatGPT',
      gives: 'Codex on your ChatGPT plan, here and as an agent in lanes.',
      commands: [{ label: 'Sign in to ChatGPT', command: `npx -y @openai/codex login${server ? ' --device-auth' : ''}` }],
    },
    {
      name: 'GitHub',
      gives: 'git pull and push with your account, here and in lanes. Clone a repository, then open its folder.',
      needs: 'the GitHub CLI, from cli.github.com',
      commands: [
        { label: 'Sign in to GitHub', command: 'gh auth login --web --git-protocol https && gh auth setup-git' },
        { label: 'Clone a repository', command: 'cd ~ && gh repo clone ' },
      ],
    },
    {
      name: 'GitHub Copilot',
      gives: 'Copilot, which has a free plan. Type /login once it runs.',
      commands: [{ label: 'Start Copilot', command: 'npx -y @github/copilot' }],
    },
    {
      name: 'Google',
      gives: 'Antigravity with your Google account.',
      needs: 'the Antigravity CLI, from antigravity.google/docs/cli-getting-started',
      commands: [{ label: 'Start Antigravity', command: 'agy' }],
    },
    {
      name: 'Free and other APIs',
      gives: 'OpenCode takes a key from many providers; some, such as OpenRouter and Groq, have free tiers. Type /connect once it runs.',
      needs: 'OpenCode, from opencode.ai',
      commands: [{ label: 'Start OpenCode', command: 'opencode' }],
    },
  ];
}

/**
 * Where a person signs in. Each button puts a vendor's own command on the terminal's line and stops there: they read it
 * and press Enter, so the sign-in is between them and that tool.
 */
export function Accounts(p: { server: boolean; onRun(command: string): void; onClose(): void }) {
  return (
    <div className="backdrop">
      <div className="dialog setup" role="dialog" aria-modal="true" aria-labelledby="accounts-heading" onKeyDown={(event) => event.key === 'Escape' && p.onClose()}>
        <h2 id="accounts-heading">Accounts</h2>
        <p className="muted">
          The commands run where your agents run: {p.server ? "the workspace's server" : 'this machine'}. Those with <code>npx</code> need Node there. Nothing runs until you press Enter, and agent-ide saves no password or key. To give lanes an agent on one of these, take its block from Add agent.
        </p>
        <ul className="accounts">
          {accounts(p.server).map((account, index) => (
            <li key={account.name}>
              <h3>{account.name}</h3>
              <p>{account.gives}</p>
              {account.needs !== undefined && <p className="muted">Needs {account.needs}.</p>}
              <div className="actions">
                {account.commands.map(({ label, command }) => (
                  <button key={label} type="button" autoFocus={index === 0} title={command} onClick={() => p.onRun(command)}>
                    {label}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
        <div className="actions">
          <button type="button" onClick={p.onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
