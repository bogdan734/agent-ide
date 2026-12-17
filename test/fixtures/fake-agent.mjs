// A scripted ACP agent over stdio for the tests. The prompt text picks the behaviour:
//   edit <path> <text>   write <text> to <path> under the session cwd, with tool call updates
//   ask <title>          raise a permission request and act on the answer
//   ask-tool <json>      raise a permission request for a tool call: {"kind":"edit","paths":["/abs/a.txt"],"title":"edit a.txt","options":["allow_once","reject_once"]};
//                        every field is optional, an option's id is its kind, and the agent says "chose <id>"
//   slow               stream a tick every 200 ms for 2 s, stopping early when cancelled
//   chatter <n>          stream n twelve-character chunks as fast as the pipe takes them, like a model writing a long answer
//   crash                exit 1 in the middle of the turn
//   env <NAME>           say the value of an environment variable
//   argv                 say the process arguments
//   mode                 say "<current mode>/<times it was switched>"
//   caps                 say the client capabilities it got in initialize, as JSON
//   ask-form <title>     ask a form (a choice, a multi-select, text, an integer, a yes/no) and say the response it got
//   ask-url <title>      ask in url mode, which the cockpit has to decline
//   ask-weird <title>    ask a form with a field of a type nobody knows
//   plan <json>          say the json in a fenced block, as a planner would (only when the prompt starts with "Role: planner")
//   verdict <kind>       say a critic's answer (only after "Role: critic"): pass, changes, or changes-first (changes in round 1 only)
//   usage <in> <out> <cached-read> <cached-write>   say "counted" and report those token counts in the answer to the prompt, the
//                        cache kept apart from the input and added to the total, as Claude's adapter does; the last two are
//                        optional, and `usage none` reports null, as an agent that does not count does
//   usage-included <in> <out> <cached-read>   the same, with the cache reads counted inside the input and left out of the total, as Gemini CLI does
//   usage-bare <in> <out> <cached-read>       the same as `usage`, with no total at all
//   anything else        say "hello " and "world"
// The verb is on the first line of the prompt that starts with one, so an engine's own wording before it is ignored; a prompt
// that starts with "Role: planner" or "Role: critic" answers only to plan or verdict.
// Started with `--modes a,b --mode a` it offers the session modes a and b and starts in a, as the real adapters do.
// `--edit-text <text>` makes every edit write that text, whatever the prompt asks: an agent that writes what the gate wants.
// `--usage <in>,<out>` makes every turn that does not report its own usage report those token counts: an agent that counts.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { agent, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

const sessions = new Map();
let created = 0;
let clientCapabilities;

const flag = (name) => process.argv[process.argv.indexOf(name) + 1];
const modeIds = process.argv.includes('--modes') ? flag('--modes').split(',') : undefined;
const editText = process.argv.includes('--edit-text') ? flag('--edit-text') : undefined;
const turnTokens = process.argv.includes('--usage') ? flag('--usage').split(',').map(Number) : undefined;

const ROLE_VERBS = { planner: ['plan'], critic: ['verdict'] };
const OTHER_VERBS = ['edit', 'ask', 'ask-tool', 'slow', 'chatter', 'crash', 'env', 'argv', 'mode', 'caps', 'ask-form', 'ask-url', 'ask-weird', 'usage', 'usage-included', 'usage-bare'];
/** What the prompt asks for: from its first line that starts with a verb to the end (a planner or critic reads that line only), or the whole prompt when no line does. */
function directive(text) {
  const verbs = ROLE_VERBS[/^Role: (\w+)/.exec(text)?.[1]] ?? OTHER_VERBS;
  const lines = text.split('\n');
  const at = lines.findIndex((line) => verbs.includes(line.split(' ')[0]));
  if (at === -1) return text;
  return verbs === OTHER_VERBS ? lines.slice(at).join('\n') : lines[at];
}

const COLORS = [
  { const: 'red', title: 'Red' },
  { const: 'blue', title: 'Blue' },
];
const ELICITATIONS = {
  'ask-form': (message) => ({
    mode: 'form',
    message,
    requestedSchema: {
      type: 'object',
      properties: {
        color: { type: 'string', title: 'Color', oneOf: COLORS },
        toppings: { type: 'array', title: 'Toppings', items: { anyOf: [{ const: 'nuts', title: 'Nuts' }, { const: 'jam', title: 'Jam' }] } },
        note: { type: 'string', title: 'Note', description: 'anything else' },
        count: { type: 'integer', title: 'How many' },
        ok: { type: 'boolean', title: 'Sure' },
      },
      required: ['color'],
    },
  }),
  'ask-url': (message) => ({ mode: 'url', message, elicitationId: 'e-1', url: 'https://example.com/login' }),
  'ask-weird': (message) => ({ mode: 'form', message, requestedSchema: { type: 'object', properties: { when: { type: 'date-picker', title: 'When' } } } }),
};

const app = agent({ name: 'fake-agent' })
  .onRequest('initialize', ({ params }) => {
    clientCapabilities = params.clientCapabilities;
    return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {}, authMethods: [] };
  })
  .onRequest('session/new', ({ params }) => {
    const sessionId = `session-${++created}`;
    sessions.set(sessionId, { cwd: params.cwd, cancelled: false, mode: flag('--mode'), switches: 0 });
    if (modeIds === undefined) return { sessionId };
    return { sessionId, modes: { currentModeId: flag('--mode'), availableModes: modeIds.map((id) => ({ id, name: id })) } };
  })
  .onRequest('session/set_mode', ({ params }) => {
    const session = sessions.get(params.sessionId);
    session.mode = params.modeId;
    session.switches++;
    return {};
  })
  .onNotification('session/cancel', ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (session) session.cancelled = true;
  })
  .onRequest('session/prompt', async (call) => {
    const answer = await answerPrompt(call);
    if (turnTokens === undefined || answer.usage !== undefined) return answer;
    const [inputTokens, outputTokens] = turnTokens;
    return { ...answer, usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } };
  });

async function answerPrompt({ params, client }) {
  const { sessionId } = params;
  const session = sessions.get(sessionId);
  session.cancelled = false;
  const text = params.prompt.map((block) => (block.type === 'text' ? block.text : '')).join('');
  const [verb, ...rest] = directive(text).split(' ');
  const update = (body) => client.notify('session/update', { sessionId, update: body });
  const say = (words) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words } });

  switch (verb) {
    case 'edit': {
      const [path, ...words] = rest;
      const toolCallId = 'edit-1';
      await update({ sessionUpdate: 'tool_call', toolCallId, title: `edit ${path}`, kind: 'edit', status: 'pending', locations: [{ path: join(session.cwd, path) }] });
      await update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });
      const file = join(session.cwd, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, editText ?? words.join(' '));
      await update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
      await say(`edited ${path}`);
      return { stopReason: 'end_turn' };
    }
    case 'ask': {
      const answer = await client.request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 'ask-1', title: rest.join(' '), status: 'pending' },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      });
      if (answer.outcome.outcome === 'cancelled') return { stopReason: 'cancelled' };
      await say(answer.outcome.optionId === 'allow' ? 'allowed' : 'rejected');
      return { stopReason: 'end_turn' };
    }
    case 'ask-tool': {
      const { kind, paths = [], title = 'a tool call', options = ['allow_once', 'reject_once'] } = JSON.parse(rest.join(' '));
      const answer = await client.request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 'tool-1', title, kind, status: 'pending', locations: paths.map((path) => ({ path })) },
        options: options.map((optionKind) => ({ optionId: optionKind, name: optionKind, kind: optionKind })),
      });
      if (answer.outcome.outcome === 'cancelled') return { stopReason: 'cancelled' };
      await say(`chose ${answer.outcome.optionId}`);
      return { stopReason: 'end_turn' };
    }
    case 'slow': {
      for (let tick = 0; tick < 10; tick++) {
        if (session.cancelled) return { stopReason: 'cancelled' };
        await say(`tick ${tick} `);
        await sleep(200);
      }
      return { stopReason: 'end_turn' };
    }
    case 'chatter': {
      for (let chunk = 0; chunk < Number(rest[0]); chunk++) await say(`chunk ${String(chunk).padStart(5, '0')} `);
      return { stopReason: 'end_turn' };
    }
    case 'crash':
      process.exit(1);
      break;
    case 'env':
      await say(process.env[rest[0]] ?? '(unset)');
      return { stopReason: 'end_turn' };
    case 'argv':
      await say(process.argv.join(' '));
      return { stopReason: 'end_turn' };
    case 'mode':
      await say(`${session.mode}/${session.switches}`);
      return { stopReason: 'end_turn' };
    case 'plan':
      await say(`Here is the plan:\n\`\`\`json\n${rest.join(' ')}\n\`\`\`\n`);
      return { stopReason: 'end_turn' };
    case 'verdict': {
      const changes = rest[0] === 'changes' || (rest[0] === 'changes-first' && /^Round 1 of /m.test(text));
      await say(changes ? 'VERDICT: changes\n- ok.txt: it should say good' : 'VERDICT: pass\nLooks fine.');
      return { stopReason: 'end_turn' };
    }
    case 'usage': {
      await say('counted');
      if (rest[0] === 'none') return { stopReason: 'end_turn', usage: null };
      const [inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens] = rest.map(Number);
      const usage = {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens + (cachedReadTokens ?? 0) + (cachedWriteTokens ?? 0),
        cachedReadTokens: cachedReadTokens ?? null,
        cachedWriteTokens: cachedWriteTokens ?? null,
      };
      return { stopReason: 'end_turn', usage };
    }
    case 'usage-included': {
      await say('counted');
      const [inputTokens, outputTokens, cachedReadTokens] = rest.map(Number);
      return { stopReason: 'end_turn', usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cachedReadTokens } };
    }
    case 'usage-bare': {
      await say('counted');
      const [inputTokens, outputTokens, cachedReadTokens] = rest.map(Number);
      return { stopReason: 'end_turn', usage: { inputTokens, outputTokens, cachedReadTokens } };
    }
    case 'caps':
      await say(JSON.stringify(clientCapabilities));
      return { stopReason: 'end_turn' };
    case 'ask-form':
    case 'ask-url':
    case 'ask-weird': {
      const response = await client.request('elicitation/create', { sessionId, ...ELICITATIONS[verb](rest.join(' ')) });
      if (response.action === 'cancel') return { stopReason: 'cancelled' };
      await say(`response ${JSON.stringify(response)}`);
      return { stopReason: 'end_turn' };
    }
    default:
      await say('hello ');
      await say('world');
      return { stopReason: 'end_turn' };
  }
  return { stopReason: 'end_turn' };
}

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
