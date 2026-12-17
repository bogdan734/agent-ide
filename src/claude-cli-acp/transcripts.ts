// The chats Claude Code keeps: under its config folder, one folder per working directory (named for the path, every other
// character a dash), one file per session with one JSON line per entry. The desktop app's Code tab writes there too.
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HEAD_BYTES = 64 * 1024; // enough to reach a chat's first message
const LISTED = 30;
const REPLAYED = 200;
const FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

export type ChatFile = { sessionId: string; cwd: string; title: string; updatedAt: string };
export type Said = { by: 'user' | 'agent'; text: string };
type Entry = { type?: string; isMeta?: boolean; isSidechain?: boolean; message?: { content?: unknown } };

const projects = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-');
const names = (dir: string) => readdir(dir).catch(() => [] as string[]); // no folder, no chats

/** What the person or Claude said in one line of a transcript: nothing for tool traffic, thoughts and commands. */
function saidIn(line: string): Said | undefined {
  let entry: Entry;
  try {
    entry = JSON.parse(line) as Entry;
  } catch {
    return undefined; // a line cut short by the head read
  }
  if ((entry.type !== 'user' && entry.type !== 'assistant') || entry.isMeta === true || entry.isSidechain === true) return undefined;
  const content = entry.message?.content;
  const blocks = Array.isArray(content) ? (content as { type?: string; text?: string }[]) : [];
  const text = typeof content === 'string' ? content : blocks.flatMap((block) => (block.type === 'text' ? [block.text ?? ''] : [])).join('\n');
  if (text.trim() === '' || text.startsWith('<')) return undefined; // the CLI writes its commands and reminders as if typed
  return { by: entry.type === 'user' ? 'user' : 'agent', text };
}

async function headOf(path: string): Promise<string> {
  const file = await open(path);
  try {
    const { bytesRead, buffer } = await file.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
}

/** The chats held in a repository and in its lanes, the newest first, each named by its first message. */
export async function listChats(cwd: string): Promise<ChatFile[]> {
  const root = await realpath(cwd);
  const lanes = `${folderOf(join(root, '.cockpit', 'worktrees'))}-`;
  const folders = (await names(projects())).filter((name) => name === folderOf(root) || name.startsWith(lanes));
  const files = await Promise.all(
    folders.map(async (folder) => (await names(join(projects(), folder))).flatMap((name) => (FILE.test(name) ? [join(projects(), folder, name)] : []))),
  );
  const dated = await Promise.all(files.flat().map(async (path) => ({ path, modified: (await stat(path)).mtime })));
  const newest = dated.sort((a, b) => b.modified.getTime() - a.modified.getTime()).slice(0, LISTED);
  const chats = await Promise.all(
    newest.map(async ({ path, modified }): Promise<ChatFile | undefined> => {
      const first = (await headOf(path)).split('\n').map(saidIn).find((said) => said?.by === 'user');
      const sessionId = FILE.exec(path.slice(path.lastIndexOf('/') + 1))?.[1] as string;
      return first === undefined ? undefined : { sessionId, cwd: root, title: first.text.trim().split('\n')[0]!.slice(0, 80), updatedAt: modified.toISOString() };
    }),
  );
  return chats.filter((chat) => chat !== undefined);
}

/** The transcript file of a chat, wherever it was held; undefined for an unknown id. */
export async function transcriptOf(sessionId: string): Promise<string | undefined> {
  if (!FILE.test(`${sessionId}.jsonl`)) return undefined; // the id becomes a file name
  for (const folder of await names(projects())) {
    const path = join(projects(), folder, `${sessionId}.jsonl`);
    if (await stat(path).then((found) => found.isFile(), () => false)) return path;
  }
  return undefined;
}

/** The end of a conversation, to show before it goes on; what one side said in a row is one message. */
export async function historyOf(path: string): Promise<Said[]> {
  const turns: Said[] = [];
  for (const said of (await readFile(path, 'utf8')).split('\n').map(saidIn)) {
    if (said === undefined) continue;
    const last = turns.at(-1);
    if (last?.by === said.by) last.text += `\n\n${said.text}`;
    else turns.push(said);
  }
  return turns.slice(-REPLAYED);
}
