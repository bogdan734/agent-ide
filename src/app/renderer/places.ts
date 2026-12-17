/** The name a workspace goes by: its last folder, as the path or ssh url spells it. */
export function folderName(workspace: string): string {
  return decodeURIComponent(workspace.replace(/\/+$/, '').split('/').pop() ?? workspace);
}

/** Where the build puts the bridge to Claude Code, next to the window's own page; blank when the agents run on a server. */
export function bridgeHere(server: boolean): string {
  return server ? '' : decodeURIComponent(new URL('../claude-cli-acp/main.mjs', window.location.href).pathname);
}
