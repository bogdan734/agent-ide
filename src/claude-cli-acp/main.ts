// `node main.mjs` speaks ACP on stdio and runs the `claude` on the PATH, signed in by whoever signed it in.
// `node main.mjs permit <socket>` is the MCP server that claude asks before it acts.
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ndJsonStream } from '@agentclientprotocol/sdk';
import { claudeAgent } from './claude-agent';
import { servePermissions } from './permit';

const [mode, socket] = process.argv.slice(2);
if (mode === 'permit' && socket !== undefined) servePermissions(socket);
else {
  // typed as the sdk wants it: Node's ReadableStream and the DOM's differ on BYOB readers (the same cast as in the cockpit's session)
  const input = Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>;
  claudeAgent({ self: fileURLToPath(import.meta.url) }).connect(ndJsonStream(Writable.toWeb(process.stdout), input));
}
