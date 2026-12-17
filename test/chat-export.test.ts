import { describe, expect, it } from 'vitest';
import { contextOf, parseChatExport } from '../src/core/chat-export';

const node = (id: string, parent: string | null, role?: string, parts?: unknown[]) => ({
  id,
  parent,
  message: role === undefined ? null : { author: { role }, content: { content_type: 'text', parts } },
});

/** ChatGPT keeps a conversation as a tree; `current_node` ends the branch that is on screen. */
const CHATGPT = JSON.stringify([
  {
    title: 'Parser bug',
    update_time: 1_765_000_000,
    current_node: 'd',
    mapping: {
      a: node('a', null, 'system', ['']),
      b: node('b', 'a', 'user', ['why does it fail?']),
      c: node('c', 'b', 'assistant', ['an old answer']),
      c2: node('c2', 'b', 'tool', ['noise']),
      d: node('d', 'b', 'assistant', ['the lexer drops a quote', { image: 1 }]),
    },
  },
]);

const CLAUDE = JSON.stringify([
  { uuid: '1', name: 'Docs', updated_at: '2026-12-02T10:00:00Z', chat_messages: [{ sender: 'human', content: [{ type: 'text', text: 'write docs' }] }, { sender: 'assistant', text: 'done' }] },
  { uuid: '2', name: '', updated_at: '2026-12-03T10:00:00Z', chat_messages: [{ sender: 'human', text: 'hi' }] },
  { uuid: '3', name: 'Empty', updated_at: '2026-12-04T10:00:00Z', chat_messages: [] },
]);

describe('chat exports', () => {
  it('reads the branch on screen of a ChatGPT export, user and assistant only', () => {
    expect(parseChatExport(CHATGPT)).toEqual([
      {
        source: 'ChatGPT',
        title: 'Parser bug',
        updated: '2025-12-06T05:46:40.000Z',
        turns: [
          { by: 'user', text: 'why does it fail?' },
          { by: 'agent', text: 'the lexer drops a quote' },
        ],
      },
    ]);
  });

  it('reads a Claude export, newest first, without empty chats, naming an unnamed one by its first words', () => {
    expect(parseChatExport(CLAUDE).map((chat) => [chat.source, chat.title, chat.turns.length])).toEqual([
      ['Claude', 'hi', 1],
      ['Claude', 'Docs', 2],
    ]);
  });

  it('refuses any other file with a reason', () => {
    for (const other of ['not json', '{}', '[{"a":1}]']) expect(() => parseChatExport(other), other).toThrow('conversations.json');
  });

  it('gives a chat as context to follow a task, keeping its end when it is too long', () => {
    const chat = parseChatExport(CLAUDE)[1]!;
    expect(contextOf(chat)).toBe('\n\n---\nFor context, an earlier conversation in Claude ("Docs"):\n\nMe: write docs\n\nAssistant: done');

    const long = contextOf({ ...chat, turns: [{ by: 'user', text: 'a'.repeat(30_000) }, { by: 'agent', text: 'the end' }] });
    expect(long.length).toBeLessThan(21_000);
    expect(long).toContain('Assistant: the end');
    expect(long).toContain('(the start is cut)');
  });
});
