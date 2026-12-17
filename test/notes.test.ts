import { describe, expect, it, vi } from 'vitest';
import type { Cockpit, LaneView } from '../src/core/cockpit';
import { composeNotes, lineNow, sendNotes, type Note } from '../src/core/notes';

const note = (id: string, file: string, line: number, quote: string, text: string): Note => ({ id, lane: 'a1', file, line, quote, text });

describe('a note on a line', () => {
  it('stays on its line, follows it when lines move, and is lost when the line is gone or there are two of it', () => {
    const pinned = note('n1', 'a.ts', 2, 'const x = 1;', 'use let');
    expect(lineNow(pinned, 'a\nconst x = 1;\n')).toBe(2);
    expect(lineNow(pinned, 'new\nnew\na\n  const x = 1;\n')).toBe(4); // moved and indented
    expect(lineNow(pinned, 'a\nconst x = 2;\n')).toBeUndefined();
    expect(lineNow(pinned, 'const x = 1;\nb\nconst x = 1;\n')).toBeUndefined();
    expect(lineNow(note('n2', 'a.ts', 3, 'const x = 1;', ''), 'const x = 1;\nb\nconst x = 1;\n')).toBe(3); // its own line still holds it
  });

  it('is composed with its place, or with what was there', () => {
    expect(composeNotes([{ note: note('n1', 'a.ts', 1, 'x', 'use let'), line: 4 }, { note: note('n2', 'b.py', 9, 'foo()', 'gone?'), line: undefined }])).toBe(
      'My notes on the files. Act on each:\n\n- a.ts, line 4 (`x`): use let\n- b.py, a line since changed (`foo()`): gone?',
    );
  });
});

describe('sending the notes of a lane', () => {
  const cockpit = (state: LaneView['state']) =>
    ({
      lanes: () => [{ id: 'a1', agent: 'claude', state } as LaneView],
      readFile: vi.fn(async (_lane: string, path: string) => (path === 'a.ts' ? { text: 'x\n', sha: '', truncated: false } : { binary: true, bytes: 1 })),
      prompt: vi.fn(async () => {}),
    }) as unknown as Cockpit;
  const store = (notes: Note[]) => ({ list: () => notes, remove: vi.fn() });

  it('gives them to the agent as one prompt, where each line is now, and drops them', async () => {
    const engine = cockpit('review');
    const kept = store([note('n1', 'a.ts', 5, 'x', 'rename'), note('n2', 'logo.png', 1, 'png', 'smaller'), { ...note('n3', 'a.ts', 1, 'x', 'other lane'), lane: 'b2' }]);
    await sendNotes(engine, kept, 'a1');
    expect(engine.prompt).toHaveBeenCalledExactlyOnceWith('a1', expect.stringContaining('- a.ts, line 1 (`x`): rename\n- logo.png, a line since changed (`png`): smaller'));
    expect(vi.mocked(engine.prompt).mock.calls[0]![1]).not.toContain('other lane');
    expect(kept.remove.mock.calls).toEqual([['n1'], ['n2']]);
  });

  it('keeps them while the agent is busy', async () => {
    const engine = cockpit('running');
    const kept = store([note('n1', 'a.ts', 1, 'x', 'rename')]);
    await expect(sendNotes(engine, kept, 'a1')).rejects.toThrow('lane a1 is running: send the notes when it is done');
    expect(kept.remove).not.toHaveBeenCalled();
  });
});
