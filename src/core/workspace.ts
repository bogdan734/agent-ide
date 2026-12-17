import type { WorkspaceSpec } from './runner-types';

// Anything else could be read by ssh as an option or as part of a command.
const HOST = /^[A-Za-z0-9._:-]+$/;
const USER = /^[A-Za-z0-9._-]+$/;

/** Accepts `/abs/path` or `ssh://[user@]host[:port]/abs/path`. */
export function parseWorkspace(spec: string): WorkspaceSpec {
  if (spec.startsWith('/')) return { kind: 'local', path: spec };
  if (!spec.startsWith('ssh://')) {
    throw new Error(`workspace must be an absolute path or an ssh:// url: ${spec}`);
  }
  let url: URL;
  try {
    url = new URL(spec);
  } catch {
    throw new Error(`invalid ssh url: ${spec.replace(/\/\/[^/]*@/, '//…@')}`); // never a password back
  }
  if (url.password !== '') throw new Error('an ssh url must not hold a password: ssh uses your keys');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === '') throw new Error(`ssh url has an empty host: ${spec}`);
  if (!HOST.test(host) || host.startsWith('-')) throw new Error(`invalid ssh host: ${host}`);
  const user = decodeURIComponent(url.username);
  if (user !== '' && (!USER.test(user) || user.startsWith('-'))) {
    throw new Error(`invalid ssh user: ${user}`);
  }
  const path = decodeURIComponent(url.pathname);
  if (!path.startsWith('/')) throw new Error(`ssh url needs an absolute path: ${spec}`);
  const port = url.port === '' ? undefined : Number(url.port);
  if (port !== undefined && (port < 1 || port > 65535)) throw new Error(`invalid ssh port: ${url.port}`);
  return {
    kind: 'ssh',
    host,
    ...(user === '' ? {} : { user }),
    ...(port === undefined ? {} : { port }),
    path,
  };
}
