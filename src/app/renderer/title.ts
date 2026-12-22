/** What a chat or a run is called in the window: the first line of its task, or its id when it has none. */
export const titleOf = (prompt: string, id: string): string => prompt.split('\n').find((line) => line.trim() !== '')?.trim() ?? id;
