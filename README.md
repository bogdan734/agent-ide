<div align="center">

<img src="assets/banner.png" alt="agent-ide: a team of coding agents on one repository" width="100%">

**Chat with coding agents as you would in ChatGPT or Claude, with an IDE around the chat.**<br>
Each chat works in its own git worktree, on your machine or on a server over SSH. Only what passes your tests gets merged.

![Licence](https://img.shields.io/badge/licence-Apache--2.0-4c8eda)
![App](https://img.shields.io/badge/app-macOS-999999?logo=apple&logoColor=white)
![Servers](https://img.shields.io/badge/servers-Linux%20over%20SSH-333333?logo=linux&logoColor=white)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.12-3c873a?logo=nodedotjs&logoColor=white)
![Status](https://img.shields.io/badge/status-early-e0913d)
![Interface](https://img.shields.io/badge/interface-EN%20%7C%20RU-6f5bd6)

[A look around](#a-look-around) · [What you get](#what-you-get) · [Quick start](#quick-start) · [Agents](#agents) · [Safety](#safety) · [Guide](GUIDE.md)

<br>

<img src="assets/screenshots/workspace.png" alt="Chats with their sub-chats on the left, the diff and a terminal in the middle, the selected chat with its passed check on the right" width="100%">

<sub>Screenshots are taken with a scripted demo agent. No model was called.</sub>

</div>

## Why

Two agents in one checkout overwrite each other, and code nobody ran ends up on your branch. agent-ide gives every chat a worktree and a branch of its own, runs your check before anything lands, and keeps all of them on one screen.

## A look around

<table>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/start.png" alt="The first screen: one box for the task, the folder to work in, and buttons to open, clone or connect"></td>
<td width="50%" valign="top"><img src="assets/screenshots/float.png" alt="A file open in the editor with the chat in a window over it"></td>
</tr>
<tr>
<td valign="top"><b>Start with a sentence.</b> Type what to do, pick the folder, press Enter. Add a file or a chat from the ChatGPT or Claude app, clone a repository or connect over SSH.</td>
<td valign="top"><b>The chat where you want it.</b> Drag the panels, resize them, or lift the chat into a window over the code.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/queue.png" alt="Three messages waiting in line under a chat whose agent is working"></td>
<td width="50%" valign="top"><img src="assets/screenshots/permission.png" alt="A chat asking permission to run the tests"></td>
</tr>
<tr>
<td valign="top"><b>Keep typing.</b> Messages wait in line and go out as soon as their chat, or a free agent, can take them.</td>
<td valign="top"><b>Nothing runs behind your back.</b> A command waits for your word, and a notification tells you when you are elsewhere. Or press <b>Bypass</b> and let them run.</td>
</tr>
</table>

<img src="assets/screenshots/runs.png" alt="A planned run: the plan, two writers, the check and the review, with each agent's work as a sub-chat" width="100%">

**Several agents on one task.** A planner splits it and you approve the plan, writers work in parallel, your check judges, another agent reviews. Each one's work folds under the chat as a sub-chat.

## What you get

| Feature | What it does |
|---|---|
| **Chats** | All work in one list, the newest first. A chat's other agents and earlier attempts fold under it. |
| **Auto** | The cheapest agent that fits writes the task. A stronger one takes over after two red checks. |
| **Gate before merge** | `npm test`, `cargo test` or your own command. Merge fast-forwards to exactly what passed. |
| **Auto-apply** | One button: work that passes lands on your branch by itself. |
| **Sign in, no config** | Sign in with the vendor's own tool from **Accounts** and its agents appear. |
| **Over SSH** | Open `ssh://you@server/project`: agents, files and terminal are on the server. |
| **Editor and terminal** | Files, diffs, notes on lines sent back to the agent, follow mode, a shell in each chat's copy. |
| **Cost meter** | Tokens and dollars per chat and per run, with a budget that stops a run. |
| **Voice and pictures** | Paste a screenshot, grab a part of your screen or dictate (macOS). |
| **Earlier chats** | Continue a Claude Code chat, or bring one in from a ChatGPT or Claude export. |

## English and Russian

The window and the menu follow your system language, and one button switches between **English** and **Русский**.

<img src="assets/screenshots/russian.png" alt="The same window with its buttons and labels in Russian" width="100%">

## How it works

```mermaid
flowchart LR
    T([Your message]) --> A{Auto picks<br/>an agent}
    A --> L1[Chat<br/>worktree + agent]
    A --> L2[Chat<br/>worktree + agent]
    L1 --> G{Your check}
    L2 --> G
    G -- red twice --> S[Stronger agent<br/>new worktree]
    S --> G
    G -- green --> M([Apply to your branch])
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

Then type what to do on the first screen, pick the folder and press Enter. agent-ide suggests a check from your files, asks you once to trust it, and starts the agents you are signed in to.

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
- Commands ask you first, unless an agent's own settings say otherwise (the guide says which). In a folder without a config, edits inside a chat's own copy go through without asking.
- **Bypass** switches the asking off for every agent. Only your click can, never a repository. A worktree is not a sandbox: with Bypass on, an agent can do whatever your account can.
- Work reaches your branch when you press **Apply** or **Merge**, or by itself with **Auto-apply** on, and only once your check passed.
- API keys come from your shell. They are never written to disk, to a command line or to a log.
- The window loads no remote content, and its page can only call an allowlist.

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
