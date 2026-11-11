import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCockpit, type Cockpit } from '../src/core/cockpit';
import { createRunner, type Runner } from '../src/core/runner';
import { startSshd, type Sshd } from './fixtures/sshd';
import { smokeLane } from './helpers/agent-smoke';
import { waitForLaneState } from './helpers/cockpit';

// COCKPIT_LOCAL_AGENTS=1: the real Claude Code harness (its ACP adapter) on a Docker sshd, backed by models of the Ollama
// that runs on this machine. No key, no bill. Needs Docker and Ollama on 127.0.0.1:11434 with the models below pulled
// (`ollama pull <name>`). Two lanes use two different models, so it also shows that several agents run side by side.
// Not part of scripts/check.
const OLLAMA = 'http://host.docker.internal:11434'; // from inside the server container
const AGENTS = { 'claude-small': 'qwen2.5:latest', 'claude-big': 'qwen2.5:14b' } as const;
const PROMPT = 'Create a file named hello.txt that contains the single word hello. Do nothing else.';
const ASK = 'Use your AskUserQuestion tool to ask me whether I prefer red or blue, with the options red and blue. Then create a file named answer.txt that contains only the colour the tool tells you I chose. Do nothing else.';
const REPO = '/home/cockpit/repo';

const MODEL_SLOTS = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'];

/** Claude Code reads its endpoint and model names from these variables; every model slot gets the one local model. */
function agentConfig(name: string, model: string): string[] {
  const env = { ANTHROPIC_BASE_URL: OLLAMA, ANTHROPIC_AUTH_TOKEN: 'ollama', ...Object.fromEntries(MODEL_SLOTS.map((variable) => [variable, model])) };
  return [`  ${name}:`, '    command: claude-agent-acp', '    tier: local', `    env: ${JSON.stringify(env)}`]; // JSON is YAML
}
const CONFIG = ['gate: "true"', 'agents:', ...Object.entries(AGENTS).flatMap(([name, model]) => agentConfig(name, model)), ''].join('\n');
const SETUP = `
set -e
git init -q -b main ${REPO}
cd ${REPO}
git config user.name Cockpit
git config user.email cockpit@example.com
printf 'one\\n' > a.txt
printf %s '${Buffer.from(CONFIG).toString('base64')}' | base64 -d > .cockpit.yml
git add -A
git commit -q -m init
`;
const LIST_MODELS = `fetch('${OLLAMA}/api/tags').then((r) => r.json()).then((d) => console.log(d.models.map((m) => m.name).join('\\n')))`;

describe.skipIf(process.env.COCKPIT_LOCAL_AGENTS !== '1')('real Claude Code on local Ollama models', () => {
  let sshd: Sshd;
  let runner: Runner;
  let cockpit: Cockpit;

  beforeAll(async () => {
    sshd = await startSshd({ realAgents: true });
    runner = createRunner(sshd.ws, { sshOptions: sshd.sshOptions });
    const listed = await runner.exec(['node', '-e', LIST_MODELS]);
    if (listed.code !== 0) throw new Error(`the server cannot reach Ollama at ${OLLAMA}: is it running? ${listed.stderr.trim().slice(-200)}`);
    for (const model of Object.values(AGENTS)) {
      if (!listed.stdout.split('\n').includes(model)) throw new Error(`Ollama has no model ${model}: run \`ollama pull ${model}\``);
    }
    const setup = await runner.exec(['sh', '-c', SETUP]);
    if (setup.code !== 0) throw new Error(`repo setup on the server failed: ${setup.stderr.trim()}`);
    cockpit = await createCockpit({ workspace: { ...sshd.ws, path: REPO }, runner });
  }, 600_000);

  afterAll(async () => {
    await cockpit?.close();
    await runner?.close();
    await sshd?.stop();
  });

  it('two Claudes, each on its own local model, work at the same time and each asks before it writes', { timeout: 900_000 }, async () => {
    const working = new Set<string>();
    let peak = 0;
    const off = cockpit.onChange((view) => {
      if (['starting', 'running', 'awaiting-permission'].includes(view.state)) working.add(view.id);
      else working.delete(view.id);
      peak = Math.max(peak, working.size);
    });
    const results = await Promise.all(Object.keys(AGENTS).map((name) => smokeLane(cockpit, name, PROMPT)));
    off();

    expect(peak, 'the lanes never ran at the same time').toBe(2);
    results.forEach((result, index) => {
      const name = Object.keys(AGENTS)[index];
      process.stderr.write(`[local-agents] ${name}: ${result.permissions} permission request(s), lane ${result.lane.state}\n`); // vitest shows stderr only
      expect(result.lane.state, `${name}: ${result.lane.error}`).toBe('review');
      process.stderr.write(`[local-agents] ${name}: cost ${JSON.stringify(result.lane.cost)}\n`);
      expect(result.lane.cost?.tokens.inputTokens, `${name} reported no tokens: the usage of the real adapter did not come through`).toBeGreaterThan(0);
      expect(result.lane.cost, `${name}: a model on this machine costs nothing`).toMatchObject({ usd: 0, uncounted: [] });
      expect(result.permissions, `${name} wrote without asking`).toBeGreaterThan(0);
      expect(result.hello?.trim().toLowerCase(), `${name} left no hello.txt`).toBe('hello');
    });
  });

  it('a Claude asks the person a question as a form and gets the answer back', { timeout: 900_000 }, async () => {
    const off = cockpit.onChange((view) => {
      const request = view.id === 'asker' ? view.pendingPermission : undefined;
      if (request !== undefined) cockpit.answerPermission('asker', request.requestId, request.options.find((option) => option.kind === 'allow')?.id ?? 'cancel');
    });
    const started = cockpit.startLane({ id: 'asker', agent: 'claude-big', prompt: ASK });
    try {
      const { pendingQuestion: question } = await waitForLaneState(cockpit, 'asker', 'awaiting-answer', 600_000);
      process.stderr.write(`[local-agents] the form: ${JSON.stringify(question)}\n`); // vitest shows stderr only
      const choice = question?.fields.find((field) => field.kind === 'choice');
      if (question === undefined || choice?.kind !== 'choice') throw new Error('the agent asked no question with options');
      const red = choice.options.find((option) => /red/i.test(option.label + option.value));
      if (red === undefined) throw new Error(`no red among ${JSON.stringify(choice.options)}`);
      cockpit.answerQuestion('asker', question.requestId, { [choice.name]: red.value });
      await started;
    } finally {
      off();
    }
    const lane = cockpit.lanes().find((view) => view.id === 'asker');
    process.stderr.write(`[local-agents] transcript: ${JSON.stringify(lane?.log)}\n`);
    expect(lane?.state, lane?.error).toBe('review');
    expect((await cockpit.fileAt('asker', 'answer.txt', 'lane')).toLowerCase(), 'answer.txt does not hold the colour that was answered: the answer was lost on the way, or the local model ignored it').toContain('red');
  });
});
