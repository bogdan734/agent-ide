import type { MenuItemConstructorOptions } from 'electron';
import type { MenuAction, MenuCommand } from '../shared/ipc';

/** The app's menu bar. Each entry that is ours tells the page what was chosen; the page does it. */
export function menuTemplate(o: { recents: string[]; send(command: MenuCommand): void }): MenuItemConstructorOptions[] {
  const item = (label: string, action: MenuAction, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    ...(accelerator === undefined ? {} : { accelerator }),
    click: () => o.send({ action }),
  });
  const recent: MenuItemConstructorOptions[] = o.recents.map((workspace) => ({ label: workspace, click: () => o.send({ action: 'openRecent', workspace }) }));
  return [
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        item('Open Folder…', 'openFolder', 'CmdOrCtrl+O'),
        { label: 'Open Recent', enabled: recent.length > 0, submenu: recent },
        item('Close Folder', 'closeFolder'),
        { type: 'separator' },
        item('New Chat', 'newLane', 'CmdOrCtrl+N'),
        item('Plan with Several Agents…', 'newRun', 'CmdOrCtrl+Shift+N'),
        { type: 'separator' },
        item('Accounts…', 'accounts', 'CmdOrCtrl+,'),
        item('Add Agent…', 'addAgent'),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        item('Command Palette…', 'commands', 'CmdOrCtrl+Shift+P'),
        item('Go to File…', 'goToFile', 'CmdOrCtrl+P'),
        { type: 'separator' },
        item('Files', 'showFiles', 'CmdOrCtrl+Shift+E'),
        item('Toggle Sidebar', 'toggleSidebar', 'CmdOrCtrl+B'),
        item('Toggle Changes', 'toggleChanges', 'CmdOrCtrl+Alt+B'),
        item('Toggle Terminal', 'toggleTerminal', 'Ctrl+`'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
  ];
}
