import type { Cockpit, LaneState } from './cockpit';

/** A remark for a lane's agent, pinned to a line of a file by the line's own text. */
export type Note = { id: string; lane: string; file: string; line: number; quote: string; text: string };

export interface NoteStore {
  list(): Note[];
  remove(id: string): void;
}

const IDLE: LaneState[] = ['review', 'gate-ok', 'gate-failed'];

/** Where the noted line is in `text` now: its own line, else the one other line that holds it; undefined when lost. */
export function lineNow(note: Note, text: string): number | undefined {
  const quote = note.quote.trim();
  const lines = text.split('\n').map((line) => line.trim());
  if (lines[note.line - 1] === quote) return note.line;
  const found = lines.flatMap((line, index) => (line === quote ? [index + 1] : []));
  return found.length === 1 ? found[0] : undefined;
}

export function composeNotes(notes: { note: Note; line: number | undefined }[]): string {
  const rows = notes.map(({ note, line }) => `- ${note.file}, ${line === undefined ? 'a line since changed' : `line ${line}`} (\`${note.quote.trim()}\`): ${note.text}`);
  return `My notes on the files. Act on each:\n\n${rows.join('\n')}`;
}

/** Sends a lane's notes to its agent as one follow-up prompt, and drops them. Resolves when the turn ends. */
export async function sendNotes(cockpit: Cockpit, store: NoteStore, laneId: string): Promise<void> {
  const lane = cockpit.lanes().find((candidate) => candidate.id === laneId);
  if (lane === undefined) throw new Error(`no such lane: ${laneId}`);
  if (!IDLE.includes(lane.state)) throw new Error(`lane ${laneId} is ${lane.state}: send the notes when it is done`);
  const notes = store.list().filter((note) => note.lane === laneId);
  if (notes.length === 0) throw new Error(`lane ${laneId} has no notes`);
  const placed = await Promise.all(
    notes.map(async (note) => {
      const read = await cockpit.readFile(laneId, note.file);
      return { note, line: 'text' in read ? lineNow(note, read.text) : undefined };
    }),
  );
  const turn = cockpit.prompt(laneId, composeNotes(placed));
  for (const note of notes) store.remove(note.id);
  await turn;
}
