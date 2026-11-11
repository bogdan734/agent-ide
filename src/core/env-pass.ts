const PASS_ENTRY = /^([A-Za-z_][A-Za-z0-9_]*)(?:=\$([A-Za-z_][A-Za-z0-9_]*))?$/;

/**
 * An `envPass` entry: `NAME` hands the agent the shell variable of that name; `NAME=$SOURCE` hands it SOURCE's value under
 * the name NAME, so one shell can hold the keys of several providers while each agent finds its own under the name it reads.
 * What follows the `=` is always a variable name, never a value: a secret does not belong in the file.
 * Its own file because the page needs it too, and must not load the agent session to get it.
 */
export function passedVariable(entry: string): { name: string; from: string } | undefined {
  const match = PASS_ENTRY.exec(entry);
  const name = match?.[1];
  return name === undefined ? undefined : { name, from: match?.[2] ?? name };
}
