// An ACP agent that runs each prompt through `claude -p`, the unmodified Claude Code on the PATH, signed in by the person:
// with their plan or their key, as they set it up. Anthropic lets a plan be used by Claude Code itself and not through the
// Agent SDK, so this runs the program and nothing else.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { agent, PROTOCOL_VERSION, RequestError, type AgentApp, type AgentContext, type PromptResponse, type RequestPermissionResponse, type SessionUpdate, type ToolCallUpdate } from '@agentclientprotocol/sdk';
import { openGate, type Decision, type Request } from './permit';
import { describeTool } from './tools';
import { historyOf, listChats, transcriptOf } from './transcripts';

const KILL_AFTER_MS = 5000;
const STDERR_TAIL = 4096;

/** `resume` is the transcript of an earlier chat that the first turn continues as a copy. */
type Session = { cwd: string; id: string; started: boolean; resume?: string; turn?: AbortController };
type Block = { type: string; text?: string; thinking?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean };
type Usage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
type Event = { type?: string; subtype?: string; session_id?: string; message?: { content?: Block[] | string }; is_error?: boolean; result?: string; usage?: Usage };

/** The flags of one turn. Every change goes to the person, whatever their own settings or the repository's would allow. */
function argsOf(session: Session, self: string, socket: string): string[] {
  const rules = lstatSync(join(session.cwd, 'CLAUDE.md'), { throwIfNoEntry: false }); // a link could point anywhere
  return [
    '-p',
    ...['--output-format', 'stream-json', '--verbose'],
    ...['--permission-mode', 'default'],
    ...['--setting-sources', 'user'], // a repository's settings, hooks and MCP servers do not run in a lane
    ...['--disallowedTools', 'AskUserQuestion'], // nobody can answer its picker here: it asks in words
    ...['--mcp-config', JSON.stringify({ mcpServers: { cockpit: { command: process.execPath, args: [self, 'permit', socket] } } })],
    ...['--permission-prompt-tool', 'mcp__cockpit__permit'],
    ...(rules?.isFile() === true ? ['--append-system-prompt-file', 'CLAUDE.md'] : []),
    ...(session.resume !== undefined ? ['--resume', session.resume, '--fork-session'] : session.started ? ['--resume', session.id] : ['--session-id', session.id]),
  ];
}

/** The same count Claude's adapter gives: cache reads and writes apart from the input, all of them in the total. */
function usageOf(usage: Usage | undefined): object | undefined {
  if (usage === undefined) return undefined;
  const [inputTokens, outputTokens] = [usage.input_tokens ?? 0, usage.output_tokens ?? 0];
  const [cachedReadTokens, cachedWriteTokens] = [usage.cache_read_input_tokens ?? 0, usage.cache_creation_input_tokens ?? 0];
  return { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, totalTokens: inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens };
}

/** The session updates that one line of stream-json turns into. */
function updatesOf(event: Event): SessionUpdate[] {
  const content = event.message?.content;
  if ((event.type !== 'assistant' && event.type !== 'user') || !Array.isArray(content)) return [];
  return content.flatMap((block): SessionUpdate[] => {
    if (event.type === 'assistant' && block.type === 'text' && block.text) return [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: block.text } }];
    if (event.type === 'assistant' && block.type === 'thinking' && block.thinking) return [{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: block.thinking } }];
    if (block.type === 'tool_use' && block.id !== undefined) return [{ sessionUpdate: 'tool_call', toolCallId: block.id, status: 'in_progress', ...describeTool(block.name ?? 'tool', block.input ?? {}) }];
    if (block.type === 'tool_result' && block.tool_use_id !== undefined) return [{ sessionUpdate: 'tool_call_update', toolCallId: block.tool_use_id, status: block.is_error === true ? 'failed' : 'completed' }];
    return [];
  });
}

async function decide(client: AgentContext, sessionId: string, request: Request, signal: AbortSignal): Promise<Decision> {
  const toolCall: ToolCallUpdate = { toolCallId: request.tool_use_id ?? randomUUID(), status: 'pending', rawInput: request.input, ...describeTool(request.tool_name, request.input) };
  const answer: RequestPermissionResponse = await client.request(
    'session/request_permission',
    {
      sessionId,
      toolCall,
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    },
    { cancellationSignal: signal },
  );
  return answer.outcome.outcome === 'selected' && answer.outcome.optionId === 'allow'
    ? { behavior: 'allow', updatedInput: request.input }
    : { behavior: 'deny', message: 'The person did not allow this.' };
}

export function claudeAgent(o: { self: string }): AgentApp {
  const sessions = new Map<string, Session>();

  async function turn(session: Session, sessionId: string, text: string, client: AgentContext, signal: AbortSignal): Promise<PromptResponse> {
    const gate = await openGate((request) => decide(client, sessionId, request, signal));
    try {
      // the person may take as long as they like to answer a permission
      const env = { ...process.env, CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0' };
      const child = spawn('claude', argsOf(session, o.self, gate.socket), { cwd: session.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      const failed = once(child, 'error').then(([error]: unknown[]) => {
        throw new RequestError(-32603, `claude is not on the PATH where the agent runs (${String(error)}): install Claude Code, code.claude.com/docs/en/setup`);
      });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL)));
      child.stdin.on('error', () => undefined); // it may exit before it reads the prompt: its exit tells the story
      child.stdin.end(text);
      const stop = () => {
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS).unref();
      };
      signal.addEventListener('abort', stop, { once: true });

      let result: Event | undefined;
      const read = (async () => {
        for await (const line of createInterface({ input: child.stdout })) {
          let event: Event;
          try {
            event = JSON.parse(line) as Event;
          } catch {
            continue; // not part of the protocol
          }
          if (event.type === 'system' && event.subtype === 'init') Object.assign(session, { started: true, id: event.session_id ?? session.id, resume: undefined });
          if (event.type === 'result') result = event;
          for (const update of updatesOf(event)) await client.notify('session/update', { sessionId, update });
        }
        const [code] = (await once(child, 'close')) as [number | null];
        return code;
      })();
      const code = await Promise.race([read, failed]);
      signal.removeEventListener('abort', stop);

      if (signal.aborted) return { stopReason: 'cancelled' };
      if (result === undefined) throw new RequestError(-32603, `claude ended with ${code} and no result\n${stderr.trim()}`);
      if (result.is_error === true) throw new RequestError(-32603, `claude: ${result.result ?? result.subtype}`);
      return { stopReason: 'end_turn', usage: usageOf(result.usage) } as PromptResponse;
    } finally {
      await gate.close();
    }
  }

  return agent({ name: 'claude-cli-acp' })
    .onRequest('initialize', () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { promptCapabilities: {}, loadSession: true, sessionCapabilities: { list: {} } },
      authMethods: [],
      agentInfo: { name: 'claude-cli-acp', title: 'Claude Code bridge', version: '0.1.0' },
    }))
    .onRequest('session/new', ({ params }) => {
      const sessionId = randomUUID();
      sessions.set(sessionId, { cwd: params.cwd, id: randomUUID(), started: false });
      return { sessionId };
    })
    .onRequest('session/list', async ({ params }) => ({ sessions: params.cwd == null ? [] : await listChats(params.cwd) }))
    .onRequest('session/load', async ({ params, client }) => {
      const path = await transcriptOf(params.sessionId);
      if (path === undefined) throw RequestError.invalidParams(undefined, 'no such chat');
      sessions.set(params.sessionId, { cwd: params.cwd, id: params.sessionId, started: true, resume: path });
      for (const said of await historyOf(path)) {
        const sessionUpdate = said.by === 'user' ? 'user_message_chunk' : 'agent_message_chunk';
        await client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate, content: { type: 'text', text: said.text } } });
      }
      return {};
    })
    .onNotification('session/cancel', ({ params }) => void sessions.get(params.sessionId)?.turn?.abort())
    .onRequest('session/prompt', async ({ params, client, signal }) => {
      const session = sessions.get(params.sessionId);
      if (session === undefined) throw RequestError.invalidParams(undefined, 'unknown session');
      if (session.turn !== undefined) throw new RequestError(-32602, 'claude: this session is still working on the last prompt');
      session.turn = new AbortController();
      const text = params.prompt.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
      try {
        return await turn(session, params.sessionId, text, client, AbortSignal.any([session.turn.signal, signal]));
      } finally {
        session.turn = undefined;
      }
    });
}
