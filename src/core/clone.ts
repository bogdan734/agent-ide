import type { Runner } from './runner-types';

const CLONE_MS = 600_000;
// https and ssh only, or GitHub's owner/name: git's other transports can run programs.
const URL_FORM = /^(?:https:\/\/|ssh:\/\/)[^\s]+$|^[\w.-]+@[\w.-]+:[^\s]+$/;
const SHORT = /^[\w.-]+\/[\w.-]+$/;
const NAME = /^[\w-][\w.-]*$/;

/** The address to clone and the folder name it gets; refuses anything that is not https, ssh or owner/name. */
export function cloneTarget(input: string): { url: string; name: string } {
  const typed = input.trim();
  const url = SHORT.test(typed) && !typed.startsWith('-') ? `https://github.com/${typed}.git` : typed;
  const name = url.replace(/\/+$/, '').split(/[/:]/).pop()?.replace(/\.git$/, '') ?? '';
  if (!URL_FORM.test(url) || !NAME.test(name) || name === '..') throw new Error(`cannot clone "${typed}": give an https or ssh address, or owner/name on GitHub`);
  return { url, name };
}

/** Clones into a new folder under `parent` and gives its path. Private repositories need a sign-in that works without a prompt. */
export async function cloneRepository(runner: Runner, input: string, parent: string): Promise<string> {
  const { url, name } = cloneTarget(input);
  const folder = `${parent.replace(/\/+$/, '')}/${name}`;
  if ((await runner.exec(['test', '-e', folder], { cwd: parent })).code === 0) throw new Error(`${folder} already exists`);
  const answer = await runner.exec(['git', 'clone', '--quiet', '--', url, folder], { cwd: parent, env: { GIT_TERMINAL_PROMPT: '0' }, timeoutMs: CLONE_MS });
  if (answer.code !== 0) throw new Error(`cannot clone ${url}: ${answer.stderr.trim()} (a private repository needs Accounts → GitHub first)`);
  return folder;
}
