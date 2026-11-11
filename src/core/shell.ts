/** Quotes one argument for a POSIX shell. */
export function shQuote(arg: string): string {
  if (arg.includes('\0')) throw new Error('shQuote: argument contains a NUL byte');
  return `'${arg.replaceAll("'", "'\\''")}'`;
}
