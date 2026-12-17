// The permission prompt of a headless claude: a socket only this user can reach, and the MCP server claude talks to.
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export type Request = { tool_name: string; input: Record<string, unknown>; tool_use_id?: string };
/** What `--permission-prompt-tool` expects back. */
export type Decision = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string };

const UNANSWERED: Decision = { behavior: 'deny', message: 'agent-ide did not answer.' };
const TOOL = {
  name: 'permit',
  description: 'Asks the person in agent-ide whether a tool may run.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
};

/** Listens in a directory only this user can enter; each connection carries one request and gets one decision. */
export async function openGate(decide: (request: Request) => Promise<Decision>): Promise<{ socket: string; close(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-'));
  const socket = join(dir, 'permit.sock');
  const server = createServer((connection) => {
    connection.on('error', () => undefined); // claude may be stopped while the person is still deciding
    createInterface({ input: connection }).once('line', (line) => {
      void decide(JSON.parse(line) as Request)
        .catch((): Decision => UNANSWERED)
        .then((decision) => connection.end(`${JSON.stringify(decision)}\n`));
    });
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(socket, () => resolve()));
  return {
    socket,
    async close() {
      server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

function ask(socket: string, request: unknown): Promise<string> {
  return new Promise((resolve) => {
    let answer = '';
    const connection = createConnection(socket, () => connection.write(`${JSON.stringify(request)}\n`));
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => (answer += chunk));
    connection.on('end', () => resolve(answer.trim() === '' ? JSON.stringify(UNANSWERED) : answer.trim()));
    connection.on('error', () => resolve(JSON.stringify(UNANSWERED)));
  });
}

type Message = { id?: number | string; method?: string; params?: { protocolVersion?: string; arguments?: unknown } };

/** An MCP server on stdio with one tool, whose calls go through the socket to the bridge. */
export function servePermissions(socket: string): void {
  const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const answer = async ({ id, method, params }: Message) => {
    if (id === undefined) return; // a notification
    if (method === 'initialize') return send({ id, result: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'cockpit', version: '0.0.0' } } });
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') return send({ id, result: { tools: [TOOL] } });
    if (method === 'tools/call') return send({ id, result: { content: [{ type: 'text', text: await ask(socket, params?.arguments) }] } });
    return send({ id, error: { code: -32601, message: `no method ${method}` } });
  };
  createInterface({ input: process.stdin }).on('line', (line) => void answer(JSON.parse(line) as Message));
}
