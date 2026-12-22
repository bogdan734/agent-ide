<div align="center">

<img src="assets/icon.png" width="96" alt="">

# agent-ide

**Run a team of coding agents on one repository, on your machine or on a server over SSH.**<br>
Each agent works in its own git worktree. Only what passes your tests gets merged.

![Licence](https://img.shields.io/badge/licence-Apache--2.0-4c8eda)
![App](https://img.shields.io/badge/app-macOS-999999?logo=apple&logoColor=white)
![Servers](https://img.shields.io/badge/servers-Linux%20over%20SSH-333333?logo=linux&logoColor=white)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.12-3c873a?logo=nodedotjs&logoColor=white)
![Status](https://img.shields.io/badge/status-early-e0913d)

[Features](#what-you-get) · [How it works](#how-it-works) · [Quick start](#quick-start) · [Agents](#agents) · [Safety](#safety) · [Guide](GUIDE.md)

<br>

<img src="assets/screenshots/lanes.png" alt="Two lanes, an agent's conversation with its passed check, a terminal in the lane and the diff" width="100%">

<sub>Screenshots are taken with scripted demo agents. No model was called.</sub>

</div>

## Why

Two agents in one checkout overwrite each other, and code nobody ran ends up on your branch. agent-ide gives every agent a worktree and a branch of its own, runs your check before anything lands, and keeps all of them on one screen.

## What you get

<table>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/permission.png" alt="A lane asking permission to run the tests"></td>
<td width="50%" valign="top"><img src="assets/screenshots/task.png" alt="The task box with an attached image, a microphone and a screenshot button"></td>
</tr>
<tr>
<td valign="top"><b>Nothing runs behind your back.</b> A command or an edit that needs your word waits for it, and a notification tells you when you are elsewhere.</td>
<td valign="top"><b>Show it, or say it.</b> Paste or drop a picture, grab a part of your screen, or dictate. The agent reads the image from the repository, on your server too.</td>
</tr>
</table>

| Feature | What it does |
|---|---|
| **Parallel lanes** | One worktree per agent. Lanes that claim the same files get a warning. |
| **Auto** | The cheapest agent that fits writes the task. A stronger one takes over after two red checks. |
| **Runs** | A planner splits the task, writers work in parallel, your check judges, a second model family reviews. |
| **Gate before merge** | `npm test`, `cargo test` or your own command. Merge fast-forwards to exactly what passed. |
| **Over SSH** | Open `ssh://you@server/project`: agents, files and terminal are on the server. |
| **Your plans and keys** | Sign in with the vendor's own tool, or point an agent at a key or a local model. |
| **Cost meter** | Tokens and dollars per lane and per run, with a budget that stops a run. |
| **Editor and terminal** | Files, diffs, notes on lines sent back to the agent, follow mode, a shell in each lane. |
| **Earlier chats** | Continue a Claude Code chat, or bring one in from a ChatGPT or Claude export. |

## How it works

```mermaid
flowchart LR
    T([Your task]) --> A{Auto picks<br/>an agent}
    A --> L1[Lane<br/>worktree + agent]
    A --> L2[Lane<br/>worktree + agent]
    L1 --> G{Your check}
    L2 --> G
    G -- red twice --> S[Stronger agent<br/>new lane]
    S --> G
    G -- green --> M([You read the diff<br/>and merge])
```

## Quick start

You need Node 22.12 or newer, git 2.38 or newer and at least one agent.

```bash
git clone https://github.com/bogdan734/agent-ide
cd agent-ide
npm install
npm run app
```

On a Mac you can build a real app instead, with a `.dmg`:

```bash
scripts/package-app.sh
```

Then **Open folder**, accept the check and the agents it suggests from your files and your PATH, type a task and press Enter.

No account yet? [Ollama](https://ollama.com) runs a model on your own machine: no key and no bill. See [a local model](GUIDE.md#agents) in the guide.

## Agents

Anything that speaks the [Agent Client Protocol](https://agentclientprotocol.com) works. **Add agent** writes the config block for these:

| Agent | How you connect it |
|---|---|
| Claude Code | your Pro or Max plan, through the unmodified `claude` |
| Codex | your ChatGPT plan |
| GitHub Copilot | its own CLI, free plan included |
| Google Antigravity | your Google account |
| OpenCode | its providers, free models through OpenRouter among them |
| MiniMax, Kimi, GLM | your API key |
| Ollama | a local model, nothing else |
| Manus | your API key, as a reviewer |

No config is needed: what you are signed in to is found. To choose agents yourself, put them in `.cockpit.yml`, next to the check:

```yaml
gate: npm test
agents:
  claude:
    command: npx
    args: [-y, "@agentclientprotocol/claude-agent-acp@0.106.0"]
    envPass: [ANTHROPIC_API_KEY] # billed by API key
    tier: strong
```

Each vendor's terms decide what a plan may be used for. The guide lists them under [Terminal and accounts](GUIDE.md#terminal-and-accounts).

## Safety

- A workspace opens only after you trust its check and its agent commands, and asks again when they change.
- Permission requests ask you by default. Accepting edits automatically is off unless you write it.
- API keys come from your shell. They are never written to disk, to a command line or to a log.
- The window loads no remote content, and its page can only call an allowlist.
- A run never merges. Merging is yours.

## Status

Early. The tests run on macOS and Linux, the end-to-end ones over SSH in Docker. It has been tried with scripted agents and with the real Claude Code on a local Ollama model. It has **not** been tried with a paid plan or with the vendors' live APIs, and not on Windows.

## Develop

```bash
npm install
scripts/check
```

`scripts/check` runs the type check and the unit tests. End-to-end tests need Docker: `COCKPIT_E2E=1 npx vitest run test/e2e`.

## Licence

Apache-2.0, see [LICENSE](LICENSE). "agent-ide" is a working name. Product names above belong to their owners.
