/**
 * Quotes one argument for a POSIX shell. Inside single quotes sh takes everything literally, but fish reads `\\` and
 * `\'` there and csh expands `!`, and the login shell of a server can be any of them. So those three characters are
 * written outside the quotes, as `'\\''`, `'\\\\'` and `'\\!'`, where all of these shells mean the same thing.
 */
export function shQuote(arg: string): string {
  if (arg.includes('\0')) throw new Error('shQuote: argument contains a NUL byte');
  return `'${arg.replace(/['\\!]/g, (char) => `'\\${char}'`)}'`;
}
