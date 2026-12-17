// A stand-in for the `claude` binary in the bridge's tests: it prints stream-json as `claude -p` does, and asks for
// permission through the MCP server that --mcp-config names, as --permission-prompt-tool tells the real one to.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(args)}\n`);
const prompt = readFileSync(0, 'utf8').trim();
// a forked resume gets a new id, as the real one does
const session = args.includes('--fork-session') ? 'forked' : args.includes('--resume') ? flag('--resume') : flag('--session-id');
const emit = (event) => process.stdout.write(`${JSON.stringify({ ...event, session_id: session })}\n`);
const blocks = (type, content) => emit({ type, message: { role: type, content } });
const say = (text) => blocks('assistant', [{ type: 'text', text }]);
const done = (more = {}) =>
  emit({ type: 'result', subtype: 'success', is_error: false, result: '', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }, ...more });

/** Calls the permission tool the way an MCP client does, and gives back the decision in its answer. */
async function permit(request) {
  const [server, tool] = flag('--permission-prompt-tool').split('__').slice(1);
  const { command, args: serverArgs } = JSON.parse(flag('--mcp-config')).mcpServers[server];
  const child = spawn(command, serverArgs, { stdio: ['pipe', 'pipe', 'inherit'] });
  const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const call = async (id, method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return JSON.parse((await answers.next()).value).result;
  };
  await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '0' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const { tools } = await call(2, 'tools/list', {});
  if (tools[0].name !== tool) throw new Error(`no tool ${tool}`);
  const result = await call(3, 'tools/call', { name: tool, arguments: request });
  child.kill();
  return JSON.parse(result.content[0].text);
}

emit({ type: 'system', subtype: 'init' });
const [command, ...rest] = prompt.split(' ');
if (command === 'say') {
  say(`you said ${rest.join(' ')}`);
  done();
} else if (command === 'write') {
  const input = { file_path: `${process.cwd()}/${rest[0]}`, content: 'hi\n' };
  blocks('assistant', [{ type: 'tool_use', id: 'tool-1', name: 'Write', input }]);
  const decision = await permit({ tool_name: 'Write', input, tool_use_id: 'tool-1' });
  const allowed = decision.behavior === 'allow';
  if (allowed) writeFileSync(input.file_path, decision.updatedInput.content);
  blocks('user', [{ type: 'tool_result', tool_use_id: 'tool-1', is_error: !allowed, content: '' }]);
  say(allowed ? 'written' : decision.message);
  done();
} else if (command === 'signedout') {
  say('Not logged in · Please run /login');
  done({ is_error: true, result: 'Not logged in · Please run /login' });
} else if (command === 'crash') {
  process.stderr.write('boom\n');
  process.exit(1);
} else if (command === 'hang') {
  say('hanging');
  setInterval(() => {}, 1000);
}
