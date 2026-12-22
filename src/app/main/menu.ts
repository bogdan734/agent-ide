import type { MenuItemConstructorOptions } from 'electron';
import type { MenuAction, MenuCommand } from '../shared/ipc';
import { msg, t } from '../shared/text';

/** The app's menu bar. Each entry that is ours tells the page what was chosen; the page does it. */
export function menuTemplate(o: { recents: string[]; send(command: MenuCommand): void }): MenuItemConstructorOptions[] {
  const item = (label: string, action: MenuAction, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    ...(accelerator === undefined ? {} : { accelerator }),
    click: () => o.send({ action }),
  });
  const recent: MenuItemConstructorOptions[] = o.recents.map((workspace) => ({ label: workspace, click: () => o.send({ action: 'openRecent', workspace }) }));
  // Electron words its own entries in English only, so each is worded here
  const own = (role: NonNullable<MenuItemConstructorOptions['role']>, label: string): MenuItemConstructorOptions => ({ role, label: t(label) });
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  return [
    {
      label: 'agent-ide',
      submenu: [
        own('about', msg('About agent-ide')),
        separator,
        own('services', msg('Services')),
        separator,
        own('hide', msg('Hide agent-ide')),
        own('hideOthers', msg('Hide Others')),
        own('unhide', msg('Show All')),
        separator,
        own('quit', msg('Quit agent-ide')),
      ],
    },
    {
      label: t('File'),
      submenu: [
        item(t('Open Folder…'), 'openFolder', 'CmdOrCtrl+O'),
        { label: t('Open Recent'), enabled: recent.length > 0, submenu: recent },
        item(t('Close Folder'), 'closeFolder'),
        separator,
        item(t('New Chat'), 'newLane', 'CmdOrCtrl+N'),
        item(t('Plan with Several Agents…'), 'newRun', 'CmdOrCtrl+Shift+N'),
        separator,
        item(t('Accounts…'), 'accounts', 'CmdOrCtrl+,'),
        item(t('Add Agent…'), 'addAgent'),
      ],
    },
    {
      label: t('Edit'),
      submenu: [own('undo', msg('Undo')), own('redo', msg('Redo')), separator, own('cut', msg('Cut')), own('copy', msg('Copy')), own('paste', msg('Paste')), own('delete', msg('Delete')), own('selectAll', msg('Select All'))],
    },
    {
      label: t('View'),
      submenu: [
        item(t('Command Palette…'), 'commands', 'CmdOrCtrl+Shift+P'),
        item(t('Go to File…'), 'goToFile', 'CmdOrCtrl+P'),
        separator,
        item(t('Files'), 'showFiles', 'CmdOrCtrl+Shift+E'),
        item(t('Toggle Sidebar'), 'toggleSidebar', 'CmdOrCtrl+B'),
        item(t('Toggle Changes'), 'toggleChanges', 'CmdOrCtrl+Alt+B'),
        item(t('Toggle Terminal'), 'toggleTerminal', 'Ctrl+`'),
        separator,
        own('togglefullscreen', msg('Toggle Full Screen')),
        own('toggleDevTools', msg('Toggle Developer Tools')),
      ],
    },
    { role: 'window', label: t('Window'), submenu: [own('minimize', msg('Minimize')), own('zoom', msg('Zoom')), separator, own('front', msg('Bring All to Front'))] },
  ];
}
