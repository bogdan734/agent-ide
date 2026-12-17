// The chats people hold in ChatGPT and Claude, read from the `conversations.json` of their official data export.

export type ExportedChat = { source: 'ChatGPT' | 'Claude'; title: string; updated: string; turns: { by: 'user' | 'agent'; text: string }[] };

/** What starts the context that follows a task: Auto sizes the task by the words before it. */
export const CONTEXT = '\n\n---\nFor context, ';
const KEPT = 20_000; // characters of a chat put into a task: its end, which is what a next step builds on

type GptNode = { parent?: string | null; message?: { author?: { role?: string }; content?: { parts?: unknown[] } } | null };
type GptChat = { title?: string; update_time?: number; current_node?: string; mapping: Record<string, GptNode> };
type ClaudeMessage = { sender?: string; text?: string; content?: { type?: string; text?: string }[] };
type ClaudeChat = { name?: string; updated_at?: string; chat_messages: ClaudeMessage[] };

const UNKNOWN = 'this is not a ChatGPT or Claude export: pick the conversations.json from the unpacked archive';

/** The branch that ends at `current_node`, oldest first: ChatGPT keeps a tree, with a branch for every edit and retry. */
function gptTurns(chat: GptChat): ExportedChat['turns'] {
  const turns: ExportedChat['turns'] = [];
  const seen = new Set<string>();
  for (let id = chat.current_node; id !== undefined && id !== null && !seen.has(id); id = chat.mapping[id]?.parent ?? undefined) {
    seen.add(id);
    const message = chat.mapping[id]?.message;
    const role = message?.author?.role;
    const text = (message?.content?.parts ?? []).filter((part) => typeof part === 'string').join('\n').trim();
    if ((role === 'user' || role === 'assistant') && text !== '') turns.unshift({ by: role === 'user' ? 'user' : 'agent', text });
  }
  return turns;
}

function claudeTurns(chat: ClaudeChat): ExportedChat['turns'] {
  return chat.chat_messages.flatMap((message) => {
    const blocks = (message.content ?? []).flatMap((block) => (block.type === 'text' && block.text !== undefined ? [block.text] : []));
    const text = (blocks.length > 0 ? blocks.join('\n') : (message.text ?? '')).trim();
    return text === '' ? [] : [{ by: message.sender === 'human' ? ('user' as const) : ('agent' as const), text }];
  });
}

function chatOf(entry: unknown): ExportedChat {
  const chat = entry as Partial<GptChat & ClaudeChat> | null;
  if (typeof chat?.mapping === 'object' && chat.mapping !== null) {
    const updated = new Date((chat.update_time ?? 0) * 1000).toISOString();
    return { source: 'ChatGPT', title: chat.title ?? '', updated, turns: gptTurns(chat as GptChat) };
  }
  if (Array.isArray(chat?.chat_messages)) return { source: 'Claude', title: chat.name ?? '', updated: chat.updated_at ?? '', turns: claudeTurns(chat as ClaudeChat) };
  throw new Error(UNKNOWN);
}

/** The chats of an export that hold anything, newest first. */
export function parseChatExport(json: string): ExportedChat[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error(UNKNOWN);
  }
  if (!Array.isArray(data)) throw new Error(UNKNOWN);
  return data
    .map(chatOf)
    .filter((chat) => chat.turns.length > 0)
    .map((chat) => ({ ...chat, title: chat.title.trim() || chat.turns[0]!.text.slice(0, 60) }))
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

/** A chat to follow a task as its context, for the person to read and trim. */
export function contextOf(chat: ExportedChat): string {
  const all = chat.turns.map((turn) => `${turn.by === 'user' ? 'Me' : 'Assistant'}: ${turn.text}`).join('\n\n');
  const kept = all.length <= KEPT ? all : `(the start is cut)\n…${all.slice(-KEPT)}`;
  return `${CONTEXT}an earlier conversation in ${chat.source} ("${chat.title}"):\n\n${kept}`;
}
