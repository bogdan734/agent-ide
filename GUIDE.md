# agent-ide guide

Everything the app does, in detail. For a first look start with the [README](README.md).

- [Running it](#running-it)
- [Tasks: pictures, your screen, your voice](#tasks-pictures-your-screen-your-voice)
- [Being told](#being-told)
- [Looking at the work](#looking-at-the-work)
- [Terminal and accounts](#terminal-and-accounts)
- [Servers](#servers)
- [Agents](#agents)
- [Chats](#chats)
- [Runs](#runs)
- [Gate and merge](#gate-and-merge)
- [After a restart](#after-a-restart)

## Running it

```sh
npm run app
```

Builds into `out/` and opens the window. Node 22.12 or newer: Electron's installer needs it. On an older Node, `npm install` warns and the first `npm run app` fails with `ERR_REQUIRE_ESM`.

On a Mac, `scripts/package-app.sh` makes `release/agent-ide.app` and `release/agent-ide.dmg` from the installed Electron, signed ad hoc: drag the app to Applications. It runs on the Mac it was built on; another Mac has to be told to allow it, since there is no Developer ID signature. Opened from Finder, the app reads your login shell once: `PATH` comes from it, so `node` and the agents' CLIs are found, and so do the variables your agents name in `envPass`, each handed only to the agent that names it and kept in memory. The page can only call what the preload script exposes, and Electron refuses every other IPC channel.

The window and the menu speak English or Russian, as your system does; **Русский** or **English**, in the toolbar and on the first screen, switches. What agents write, and the errors of their tools, stay as they are.

The first screen is a chat line. Type what to do, pick the project (a folder opened before, or **New project**, which makes one under `~/agent-ide-projects`) and press Enter: the folder opens and the message is sent. **Import** adds the text of a file, or a chat from the ChatGPT or Claude app, to the message. Below are **Open folder** (the system dialog), **Clone repository** (an https or ssh address, or `owner/name` on GitHub), **Connect via SSH** (your `~/.ssh/config` hosts are offered) and the folders opened last; what you typed stays in the box. A folder needs no config: it gets the agents signed in on that machine (see Terminal and accounts) and a check suggested from its files (`npm test`, `cargo test` and the like), and it opens after one click that trusts that check. Where there is no repository, that click starts one, leaving `node_modules` and files that look like secrets out of the first commit. Without a config, edits inside a chat's own copy need no confirmation; commands still ask. A `.cockpit.yml` overrides all of this. **File > Close Folder** goes back without a restart.

Inside, an empty stage is the box a new chat starts from. The window is laid out as in a JetBrains IDE: a toolbar with the folder's name, the **Auto-apply** and **Bypass** switches and the language button, a strip of buttons on the left, **Chats** (every piece of work in one list, the newest first) with the **Explorer** behind it, the code in the middle, the **AI Chat** with the selected chat on the right, and a status bar with the branch, the workspace and what runs or waits for you. Drag a panel by its tab to move it and drag an edge to size it; **Float chat** lifts the chat into a window over the code and **Dock chat** puts it back. The layout is kept for next time. The selected chat's changes (with line numbers) show where the code is, and while a file is open a **Changes** tab leads back to them. Keys (Cmd on a Mac, Ctrl elsewhere):

| Key | Does |
|---|---|
| Cmd+O | Open folder |
| Cmd+Shift+P or Cmd+K | Command palette |
| Cmd+P | Go to file |
| Cmd+N | New chat |
| Cmd+Shift+N | Plan with several agents |
| Cmd+B | Show or hide the side panels |
| Cmd+Option+B | Show or hide the changes |
| Cmd+Shift+E | Files of the chat or the repository |
| Cmd+S | Save the file on screen |
| Ctrl+` | Show or hide the terminal (Ctrl on a Mac too) |
| Enter / Shift+Enter | Send a follow-up / new line in it |
| Enter / Shift+Enter | Start a new chat from its box / new line in it |

**Explorer** shows the tree of the chat on screen (its own copy of the repository), or of the repository when no chat is selected, with changed files and the chat's claims marked. A file opens in an editor tab; Cmd+S saves it over the content that was read, and when it changed on disk meanwhile you choose to reload or overwrite it. While an agent works in a lane its files are read-only, and saving into a lane that passed the gate sends it back to review, so what merges is what the gate saw. Links, git's own files and anything outside the tree are not opened; binary files are not shown, and a file over 1 MiB shows only its start, read-only.

## Tasks: pictures, your screen, your voice

The task box and the follow-up box take more than typing.

- **An image.** Paste one or drop it on the box. It is saved in `.cockpit/attachments/` of the repository (on the server for an `ssh://` workspace) and the text names it by its path, so any agent that can read a file can look at it. Git does not see the folder. PNG, JPEG, GIF and WebP, up to 10 MB. The path is outside a lane's worktree, so an agent that keeps to its worktree asks before it reads it, and a model that cannot see pictures gets no more than the path.
- **A part of your screen** (Mac). The button with the corner marks hides the window, lets you select a region with macOS's own `screencapture` and attaches it. macOS asks for Screen Recording the first time.
- **Your voice** (Mac). The microphone button starts the system's dictation in the box, so your Mac's dictation language and privacy settings apply. On other systems use their own dictation.

## Being told

While the window is not in front, a system notification says that a lane asks for permission or has a question, is ready to review, passed or failed its check, or that a run waits for your plan or your budget. A click shows it.

## Looking at the work

- **The chat** is named by its task and reads as in GPT or Claude: what the agent writes is set as markdown, with a **Copy** button on code, several steps in a row fold into one line, and thinking folds away. **Apply** and **Changes** sit at its head; **Follow**, **Summarize**, **Run gate**, **Merge** and **Discard work** are under **⋯**. A web link opens in your browser.
- **Summarize** asks the worker agent for a few lines on what a lane changed.
- **Notes.** In a lane's file, put the cursor on a line and write a note; **Send to agent** hands the lane's notes to its agent in one prompt.
- **Follow** opens each file the lane's agent works on as it goes.
- A folder dropped on the first screen opens.

## Terminal and accounts

**Terminal** (Ctrl+`, or its button at the side) opens your login shell in a panel under the code: in the selected lane's worktree, in the repository, or at home before a workspace is open. For an `ssh://` workspace it is a shell on the server. It runs with your account's full rights, as any terminal does; its output is kept in memory only, never written to disk.

**Accounts** shows what is signed in and runs a vendor's own sign-in command in that terminal with one click, so the sign-in happens between you and the vendor's tool, and agent-ide saves no password or key. A signed-in service gives a folder without a config its agents at once: Claude Code (claude-fast and claude), Codex, Copilot, Antigravity and OpenCode 2. When none is signed in, the API keys your shell has for MiniMax, Kimi, GLM and OpenRouter are used, and when there are none, a local Ollama model. The window looks again when you come back to it, or on **Check again**. What each vendor allows, as read on 2026-12-17:

| Service | How it is used here | Terms |
|---|---|---|
| Claude (Pro, Max) | Claude Code itself: in the terminal, or as a lane agent through the bridge below | A plan may be used only by Claude Code, not through the Agent SDK or Claude's ACP adapter, which need an API key ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)) |
| ChatGPT | `codex login`, then the Codex agent | Apps that run on your machine, not hosted ones ([app server](https://learn.chatgpt.com/docs/app-server)) |
| GitHub | `gh auth login`, then `git pull`, `push` and `gh repo clone` | |
| GitHub Copilot | its own CLI, which has a free plan | |
| Google | Antigravity's `agy`; Gemini CLI's free sign-in ended on 2026-06-18 | |
| Free and other APIs | OpenCode (`/connect`), or the OpenRouter recipe for free models | each provider's own |

A product that runs Claude Code for other people has to accept Anthropic's Commercial Terms, keep the program unmodified and keep Anthropic's names out of its own name. Do that before you give agent-ide to anyone as a product that runs Claude Code.

## Servers

Open `ssh://[user@]host[:port]/absolute/path` as the workspace. agent-ide runs the system `ssh`, so your `~/.ssh/config`, keys and ssh agent apply; it never prompts, so the host key must already be trusted. It keeps one multiplexed connection per host. The server needs git 2.38 or newer, a login shell that is bash, zsh, dash or fish (tested on Debian; csh and tcsh are not supported) and the agent tools named in `.cockpit.yml`. Closing the app ends every agent it started there. Some HPC centres forbid long-running processes on login nodes: check your centre's rules before pointing it at one.

## Agents

An agent is a command-line tool that speaks the Agent Client Protocol (ACP) on stdio. Each lane starts one in its own worktree, on the machine that holds the repository: for an `ssh://` workspace that is the server, so the tool has to be installed there. A folder works without any config. To choose the agents or the check yourself, declare them in `.cockpit.yml` at the repository root and commit it:

```yaml
gate: npm test
agents:
  claude:
    command: npx
    args: [-y, "@agentclientprotocol/claude-agent-acp@0.106.0"]
    envPass: [ANTHROPIC_API_KEY]
    tier: strong
    price: { input: 3, output: 15, cached: 0.3 }
  gemini:
    command: gemini
    args: [--acp]
    envPass: [GEMINI_API_KEY]
    tier: fast
```

- `command` and `args` start the agent. `base` (optional) names the branch lanes start from and merge into; it defaults to the branch that is checked out. Unknown keys are errors.
- `autoAcceptEdits: true` (top level; off in a config unless you write it, on in a folder without one) accepts without asking an agent's edit of a file inside the lane's own worktree, when the agent offers to do it once. Commands, deletes, edits outside the worktree (links are followed), edits of git's own files or of the root `.cockpit.yml`, and anything the cockpit cannot check still ask, and the planner's and the critic's read-only lanes never get it. The lane's log shows each edit that was accepted. The trust question shows the setting and a change to it asks again. It saves clicks, not risk: with it on, a run's gate can execute what the agent wrote before you have read it, so turn it on only for a repository and agents you would let write there anyway.
- `tier` (`local`, `fast` or `strong`; default `fast`) says what an agent is worth to you, and `family` (default the agent's name) whose model it runs. `worktree: false` marks an agent that answers from its prompt and sees no file of its lane, such as the Manus bridge below: a run picks it only as a critic, and never hands a failing lane over to it. None of the three changes how the agent runs: they only steer which agent a run picks for each role (see Runs).
- `price` (`input` and `output`, and `cached` for input the agent read from its cache, which defaults to `input`) is your own price table, in US dollars per million tokens, for the cost meter (see Runs). Copy it from the provider's price page. Like `tier`, it does not change how the agent runs, but a budget leans on it, so the trust question shows it and a change to it asks again.
- Pin the version of anything `npx` fetches: the adapter receives your API key. A Gemini CLI from before the `--acp` flag needs `--experimental-acp` instead.
- `envPass` lists environment variables that are read from the shell that started agent-ide (from your login shell, when the app is opened from Finder) and handed to the agent. `NAME` hands over the variable of that name; `NAME=$OTHER` hands over the value of `OTHER` under the name `NAME`, so one shell can hold the keys of several providers while each agent reads its own under the name it expects (`ANTHROPIC_AUTH_TOKEN=$ZAI_API_KEY`). After the `$` goes the name of a shell variable, never a value. Over ssh the value travels on the connection's stdin, never in argv, and it is never logged or stored. A variable that is not set is an error and names the shell variable.
- `env` sets plain environment variables for the agent: an endpoint, a model name. A value is a string on one line (quote numbers) and the trust question shows it in full, so keep secrets out of this file and use `envPass` for them. A name cannot be in both.
- `.cockpit.yml` decides what runs with your account and which of your variables an agent receives, so a workspace opens only after you trust it. The first time, and again whenever the gate or an agent changes, agent-ide shows the gate, each agent's command, the variables it sets, the names of the secrets it receives and its price, and waits for you. Your answer is kept as a fingerprint of those commands in `trusted-workspaces.json` in the app's user-data folder; a change to `base` or to comments does not ask again. A folder without a config asks once about its check alone, since its agents are your own. New lanes pick their agent from this list.
- Every new session starts in the agent's `default` mode, the one that asks before changes. Claude's adapter would otherwise start in `auto`, which decides permissions itself, and no request would reach you. An agent that has no `default` mode keeps the mode it starts in.
- An agent can ask you a question (Claude's `AskUserQuestion`, for one): the lane waits in `awaiting-answer` and a form opens with a choice, a multi-select, text, a number or a yes/no per field. Send answers the agent; Decline tells it you will not, and it carries on. A question the cockpit cannot show (a link to open, a field type it does not know) is declined for you and the lane's transcript says why.
- Claude's ACP adapter runs on the Agent SDK, which may use only an API key, so these runs are billed at API rates: set a spend limit on the key first. A Claude plan works through Claude Code itself (see Your own accounts).

To check both adapters against your own keys (this bills them), run `COCKPIT_REAL_AGENTS=1 npx vitest run test/real-agents.test.ts` from a shell that has `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` exported.

### A local model instead of an API key

Ollama (0.14 or newer) answers the Anthropic API on its own address, so Claude's adapter can run against a model on your machine: no key, no bill. Small models write poorly; this is for trying agent-ide out and for mechanical lanes.

```yaml
agents:
  local:
    command: claude-agent-acp
    tier: local
    env:
      ANTHROPIC_BASE_URL: http://localhost:11434
      ANTHROPIC_AUTH_TOKEN: ollama # a placeholder, Ollama does not check it
      ANTHROPIC_MODEL: qwen2.5:14b
      ANTHROPIC_DEFAULT_OPUS_MODEL: qwen2.5:14b
      ANTHROPIC_DEFAULT_SONNET_MODEL: qwen2.5:14b
      ANTHROPIC_DEFAULT_HAIKU_MODEL: qwen2.5:14b
      CLAUDE_CODE_SUBAGENT_MODEL: qwen2.5:14b
```

The address is read where the agent runs: for an `ssh://` workspace `localhost` is the server, so name a model server that the server can reach. Agents can share one model server and use different models. `COCKPIT_LOCAL_AGENTS=1 npx vitest run test/local-agents.test.ts` runs two lanes on two Ollama models through a Docker server (needs Docker and `ollama pull qwen2.5 qwen2.5:14b`). The Add agent window below writes this block too.

### Add agent: cheap models and the ACP registry

**Add agent** (on the first screen and at the foot of the side panel; it needs no workspace) builds a block for `agents:` in `.cockpit.yml`. It writes nothing and holds no key: copy the block, paste it under `agents:`, commit the file and open the workspace again.

- **Recipes** for MiniMax M3.1 Flash, Kimi K3, GLM-5.3 Flash and an Ollama model, and a form for any other server that answers the Anthropic API. Each runs Claude's adapter against the vendor's address and names the shell variable that holds the key: you `export MINIMAX_API_KEY=...` and the block hands it over as `ANTHROPIC_AUTH_TOKEN=$MINIMAX_API_KEY`. Addresses, model names and prices come from the vendors' own pages, dated in the window; they were read there, not tried against a live account, and vendors change their models, so check them again before you rely on one.
- **The ACP registry**: **Load the ACP registry** fetches the public list at `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json` once, when you ask. It is the only thing the window fetches. Pick an agent and the window gives the block that starts it. An agent that is a program to install by hand has to be installed on the machine that holds the repository, and the command in the block must be the one your install puts on its PATH. The block hands the agent none of your variables: add the one it reads under `envPass`.
- **Terms and gotchas.** Z.ai documents its Anthropic address only for its Coding Plan, so check that your key's terms allow a tool like this one before you use it. MiniMax's guide calls its key an "M Plan API key"; that a pay-as-you-go key works there is not confirmed, so try it on one lane first. MiniMax and Kimi both say an `env` block in `~/.claude/settings.json` overrides what you pass in: if a lane talks to the wrong server, look there.

### Your own accounts

Add agent also has blocks for agents that use your own sign-in, with no key in the file. Sign in first (see Accounts above). Each is started so that changes come to you:

- **Claude Code (your plan)** runs the `claude` on the PATH through a bridge (`src/claude-cli-acp/`) that `npm run build` bundles into `out/claude-cli-acp/main.mjs`; for a server, copy that file there and give its path. It runs `claude -p` unmodified, with `--permission-mode default` and only your user settings: the repository's settings, hooks and MCP servers are not loaded, its `CLAUDE.md` is handed on, and every permission claude wants reaches you, except what your own settings already allow. Tried with a local Ollama model, not against a real plan.
- **Codex (your ChatGPT plan)** starts in read-only mode (`INITIAL_AGENT_MODE`), so every change asks.
- **GitHub Copilot** asks before tools run.
- **Google Antigravity** asks by its own preset, not the cockpit's: by default sandboxed commands run without asking.
- **OpenCode** allows everything by default, so its block sets rules that ask (`OPENCODE_CONFIG_CONTENT`) and turns the repository's own config off. Checked in OpenCode's source, not run.

Claude and Codex come as two entries, a cheap one and a strong one (Sonnet and Opus; low and high reasoning effort), so Auto has something to switch between. A second Claude or ChatGPT account gets its own folder (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`); the window shows the command that signs it in.

### Manus: a cloud agent through a bridge

Manus has an API and no ACP, so agent-ide builds a small bridge (`src/manus-acp/`): ACP on one side, the Manus API v2 on the other. `npm run build` bundles it into one file with everything in it, `out/manus-acp/main.mjs`; copy that file to the machine where the agent runs, which needs Node 22 and nothing else. **Manus** in the Add agent window writes the block:

```yaml
agents:
  manus:
    command: node
    args:
      - /path/to/agent-ide/out/manus-acp/main.mjs
    tier: strong
    family: manus
    worktree: false
    envPass:
      - MANUS_API_KEY
```

Then `export MANUS_API_KEY=...` in the shell that starts agent-ide, with a key from your Manus account: the block names the variable and never holds the key, and the bridge sends it to the Manus API and nowhere else (not with a file download either). `MANUS_AGENT_PROFILE` under `env` asks for one of Manus's agent profiles (`standard`, `lite`, `max`, `max-medium`, `max-high`, `max-extra`, `max-ultra`, or a version such as `1.6-lite`); leave it out for Manus's default.

- **A consultant, not a writer.** Manus runs in its own cloud and sees only the text of the prompt. It reads and writes none of the lane's files, and the prompt goes to Manus's servers: as a critic it is sent the diffs of the changes it reviews, so that code leaves your machine. `worktree: false` tells a run so: it picks Manus as a critic and never as planner, writer or worker, and never hands a failing lane over to it. You can still start a lane on it yourself, or name it as the planner of a run.
- **Its files come back into the lane.** What Manus attaches to an answer is saved under `manus-output/` in the lane (the file's own name only, up to 20 MB and 20 files a message, never over a file that is already there), so it shows among the lane's changes for you to review and merge like anything else.
- **Actions and questions.** An action Manus waits for your confirmation on reaches you as a permission request when all it asks is yes or no: allow confirms it in Manus, reject tells Manus to skip it. Any other decision it waits for the bridge cannot make for you: it says what, with the address of the task, and ends the turn, so decide it in Manus. A question Manus puts to you ends the turn too, and your next prompt in the lane answers it.
- **No tokens.** Manus counts credits and reports no tokens, so the cost meter shows nothing for it and a run with a budget cannot use it (see What a run costs).
- **Stopping and limits.** Cancelling a turn or closing the lane stops the task in Manus, so it does not go on spending credits with nobody watching. Each lane on Manus asks for news every 3 seconds, 20 times a minute against Manus's limit of 100 a minute for the account (about five lanes at once), and the bridge waits longer between tries when Manus says it is limited.
- **Not tried live.** The bridge was written from the Manus API documentation of 2026-11-11 (open.manus.ai) and is tested against a local copy of the API, `test/fixtures/fake-manus.ts`, never against the real service. Try your key on one small task before you rely on it. `MANUS_API_URL` points the bridge at another address, https or http on the same machine; the tests use it.

## Chats

Every piece of work is a chat. Under the hood it is a *lane*: an agent in its own git worktree and branch. When more than one lane worked for a chat, an arrow on it unfolds its **sub-chats**: an attempt that gave way, or the planner, writers and critic of a planned run. Pick one to read it or work in it; the chat itself is where the work goes on.

**New chat** is on **Auto**. The message goes to a queue, so the next one can be typed at once, as many as you like; up to three new tasks are worked on at a time, in the order sent. The cheapest agent that fits writes the task, the gate runs by itself and a stronger agent takes over after two red gates, saying so in the chat. A task whose words ask for design, debugging, refactoring and the like (English, Russian or Ukrainian), or a long one, goes to the strongest agent from the start. Choosing costs no tokens.

A message typed into a chat waits until that chat is free. Waiting messages are listed and can be removed; one that could not be sent stays there with the reason. The queue is kept in memory, so closing the app drops it.

**Apply** lands a chat's work on the base branch and the chat goes on. With **Auto-apply** on, work lands as soon as its check passes.

**Bypass**, red while on, answers every agent's permission requests with "allow once", so commands, deletes and edits outside the chat's copy run without asking; a planner and a critic are still refused. A worktree is not a sandbox: with Bypass on, an agent can do on your machine whatever your account can. It is off until you turn it on.

Pick an agent instead of Auto to keep a chat on it, or **No agent** to work in the chat's terminal yourself, with Claude Code for one; then run the gate and merge as in any chat. The changes panel has a refresh button, since a terminal tells the window nothing. **Add a file**, under **Options**, puts a text file's contents into the message.

**Earlier chats.** With an agent picked, **Show this agent's chats** lists what it kept for this repository, and the lane continues the chosen one: its history shows, then your task. Claude Code's chats, the desktop app's Code tab included, are continued as a copy, so the original stays as it was; any agent that offers `session/list` and `session/load` works. A chat from the ChatGPT or Claude app comes in from the app's data export: pick its `conversations.json`, and the chosen conversation is added after your task, where you can trim it.

## Runs

A run takes one task through several agents. **Plan with several agents…**, under **Options** of a new chat or Cmd+Shift+N, asks for the task and a preset. A careful or free run is one entry in **Chats**. Its page shows the steps and lists each task with its **Apply**, which works once the run has ended, and a message box that goes to the task you choose.

- **Quick**: one writer in a lane of its own, then the gate.
- **Careful**: a planner splits the task and you approve the plan, or edit it first; one writer per task works in parallel lanes, the gate checks each lane, and a critic reads what is green.
- **Free**: as careful, but only agents with `tier: local` take part: no API bill.

The cockpit picks the agent for each role by fixed rules and says why: the planner is the agent of the highest tier, the writer the cheapest one that is not local (the strongest for a large quick task, or for a task the planner marks large: the plan shows a box for it), the critic an agent of another family than the writer's when there is one. An agent marked `worktree: false` is only ever picked as the critic. Name an agent for any role to override that; the writer and the worker must work in the worktree.

A red gate sends the writer one more turn with the gate's output. If that is red too, a stronger agent (the next tier up, among those that work in the worktree) takes over in a new lane, `r1-1b` for the first task of run `r1`, and is told what failed; the lane that gave way is kept in the repository. An agent that cannot start or dies, signed out or out of its plan, is replaced by another, another service first, in a new lane. A check that cannot run at all (exit 126 or 127) brings no stronger agent, and a turn that changed nothing, such as an answer to a question, is not checked. A critic that asks for changes gives the writers one more round. A run stops after three rounds: a gate that is still red then fails the run, a critic that still has objections leaves them for you to judge.

The planner and the critic run in read-only lanes: every permission request they make is refused, and the lane is deleted once they have answered. A writer that asks for permission or puts a question waits for you, as any lane does, except for the edits that `autoAcceptEdits` accepts. A run never merges: when it ends in `review` its lanes have passed the gate and merging them is yours. **Abort run** discards the lanes that are working; lanes that are idle stay.

### What a run costs

Every lane shows what its agent's turns spent, and a run adds up its lanes, the planner's and the critic's included, with how long it has taken. The cockpit counts the tokens the agent reports at the end of each turn and multiplies them by your `price` for that agent. It ignores the cost an agent states for itself: Claude's adapter, for one, prices a model on your own machine at API list prices. Cached reads are counted at the `cached` price and cache writes as input. Agents disagree on whether their input count holds the cached reads (Claude's adapter keeps them apart, Gemini CLI counts them inside it); the cockpit reads both.

An agent without a `price` shows its tokens and no money, and the total says it leaves that agent out; so does an agent that does not report its tokens. An agent with `tier: local` costs nothing and needs no price. Two things make a count low: an agent that starts sub-agents of its own may spend more than its turn's count shows, and Gemini CLI reports its thinking tokens apart from its output, which are not counted yet.

Give a run a **budget** in dollars when you start it. Before it starts a round of writers, or the critic, and sees that it has spent the budget, it stops in `awaiting-budget` and asks you for a new budget above what it has spent, or you abort it. The budget is checked between steps and never in the middle of a turn, so a run can end above it by what one round costs. A run with a budget refuses to start when an agent it uses has no price, and fails, saying which agent, when an agent does not report its tokens: the budget could not be kept.

## Gate and merge

Run gate commits the lane's work, rebases it onto the base branch and runs the gate on the result, so the verdict is about what a merge would land. A conflict with the base stops it before the gate runs, and the lane lists the files. Merge fast-forwards the base to exactly the commit the gate passed, so history stays one straight line. If the base moved since (another lane landed, say) or the lane changed, Merge rebases and runs the gate again first, and lands only if that passes. Merges are taken one at a time per repository, also when several cockpits (two windows, two machines) work on it: they meet at a lock in the repository's git directory, which one that died holding it loses after two minutes.

## After a restart

Closing the app stops every agent but keeps the work: worktrees and branches stay in the repository. Open the folder again and each chat is back in review with its agent, the first line of its task and its claims, but without its transcript; a task that took several attempts shows as the last one. Review it, run its gate, merge it or discard it. A follow-up starts its agent again in the same worktree; that agent does not remember the earlier conversation.
