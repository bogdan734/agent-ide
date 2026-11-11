import { once } from 'node:events';

/** The first chunk a stream emits, as text. */
export async function firstOutput(stream: NodeJS.ReadableStream): Promise<string> {
  const [chunk] = (await once(stream, 'data')) as [Buffer];
  return chunk.toString('utf8');
}
