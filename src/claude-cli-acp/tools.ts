import type { ToolKind } from '@agentclientprotocol/sdk';

/** What a tool call of Claude Code is called in the cockpit, its kind, and the file it names (auto-accept checks that). */
export function describeTool(name: string, input: Record<string, unknown>): { title: string; kind: ToolKind; locations?: { path: string }[] } {
  const path = [input.file_path, input.notebook_path].find((value): value is string => typeof value === 'string');
  const locations = path === undefined ? undefined : [{ path }];
  switch (name) {
    case 'Read':
      return { title: `Read ${path}`, kind: 'read', locations };
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
      return { title: `${name} ${path}`, kind: 'edit', locations };
    case 'Bash':
      return { title: `Run${input.dangerouslyDisableSandbox === true ? ' outside the sandbox' : ''}: ${String(input.command)}`, kind: 'execute' };
    case 'Glob':
    case 'Grep':
      return { title: `${name} ${String(input.pattern)}`, kind: 'search' };
    case 'WebFetch':
    case 'WebSearch':
      return { title: `${name} ${String(input.url ?? input.query)}`, kind: 'fetch' };
    default:
      return { title: `${name} ${JSON.stringify(input)}`, kind: 'other' }; // whole, so the person sees what they allow
  }
}
