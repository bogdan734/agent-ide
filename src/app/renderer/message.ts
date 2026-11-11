/** Electron prefixes a failed call with "Error invoking remote method ...": the person wants what the cockpit said. */
export function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
}
