/** The host names an ssh config gives, for offering them; patterns such as `*.internal` name no one host. */
export function sshHostNames(config: string): string[] {
  const names = config.split('\n').flatMap((line) => {
    const [keyword = '', ...values] = line.trim().split(/\s+/);
    return keyword.toLowerCase() === 'host' ? values.filter((value) => !/[*?!]/.test(value)) : [];
  });
  return [...new Set(names)];
}
