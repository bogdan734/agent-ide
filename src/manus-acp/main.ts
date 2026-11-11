// The Manus bridge as a program: `node main.mjs` speaks ACP on stdio. stdout carries protocol frames only; anything to say goes to stderr.
//   MANUS_API_KEY        the key (list it under envPass in .cockpit.yml, never under env)
//   MANUS_AGENT_PROFILE  optional: standard, lite, max, ... or a version such as 1.6-lite
//   MANUS_API_URL        optional: another address for the API, https or http on this machine (the tests use it)
import { Readable, Writable } from 'node:stream';
import { ndJsonStream } from '@agentclientprotocol/sdk';
import { profileOf } from '../core/manus-profile';
import { manusAgent } from './manus-agent';
import { manusApi } from './manus-api';

function start() {
  const key = process.env.MANUS_API_KEY;
  if (key === undefined || key === '') throw new Error('manus: MANUS_API_KEY is not set');
  const baseUrl = process.env.MANUS_API_URL;
  const profile = profileOf(process.env.MANUS_AGENT_PROFILE);
  const { app, stopRunning } = manusAgent({
    api: manusApi({ key, ...(baseUrl === undefined || baseUrl === '' ? {} : { baseUrl }) }),
    ...(profile === undefined ? {} : { profile }),
  });
  // typed as the sdk wants it: Node's ReadableStream and the DOM's differ on BYOB readers (the same cast as in the cockpit's session)
  const input = Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>;
  const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), input));
  // A task left running in Manus goes on spending credits with nobody watching it: stop it before this process goes.
  const shutdown = () => void stopRunning().finally(() => process.exit(0));
  connection.closed.then(shutdown, shutdown);
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

try {
  start();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
