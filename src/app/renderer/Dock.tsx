import 'dockview-react/dist/styles/dockview.css';
import {
  DockviewDefaultTab,
  DockviewReact,
  type AddPanelOptions,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { messageOf } from './message';
import { t } from '../shared/text';

/** The panels of a workspace, in the order they take their places. The editor is the middle; the rest sit around it. */
const PANELS = ['editor', 'chat', 'chats', 'files', 'terminal'] as const;
export type PanelId = (typeof PANELS)[number];
export type Panel = { title: string; body: ReactNode };
export type Panels = Partial<Record<PanelId, Panel>>;

const LAYOUT_KEY = 'agent-ide.layout';
// The side a panel keeps while others come and go, and its first size. The library takes room for one panel from
// whoever is last, so they are set left to right.
const SIZES: [PanelId, 'width' | 'height', number][] = [['chats', 'width', 260], ['chat', 'width', 440], ['terminal', 'height', 240]];

/** Runs a change of the layout, then gives each side panel the size it had, or its first one. */
function keepingSizes(api: DockviewApi, change: () => void): void {
  const before = new Map(api.panels.map((panel) => [panel.id, { width: panel.api.width, height: panel.api.height }]));
  change();
  for (const [id, side, first] of SIZES) api.getPanel(id)?.api.setSize({ [side]: before.get(id)?.[side] ?? first });
}
// the library's dark theme for its measures, and this page's colours over it, light or dark
const theme = { name: 'agent-ide', className: 'dockview-theme-dark dockview-theme-agent-ide' };
const Bodies = createContext<Panels>({});

function Body({ api }: IDockviewPanelProps) {
  return <>{useContext(Bodies)[api.id as PanelId]?.body}</>;
}

// a panel is put away with the buttons at the side, not closed from its tab
function Tab(props: IDockviewPanelHeaderProps) {
  return <DockviewDefaultTab {...props} hideClose />;
}

/** The chat's own button: over the code as a window, or back in its place. */
function ChatPlace({ activePanel, api, containerApi }: IDockviewHeaderActionsProps) {
  const [floating, setFloating] = useState(api.location.type === 'floating');
  useContext(Bodies); // draws again with the window, so its text follows the language
  useEffect(() => {
    const moved = api.onDidLocationChange((event) => setFloating(event.location.type === 'floating'));
    return () => moved.dispose();
  }, [api]);
  if (activePanel?.id !== 'chat') return null;
  const move = () =>
    keepingSizes(containerApi, () => {
      const editor = containerApi.getPanel('editor');
      if (floating && editor !== undefined) activePanel.api.moveTo({ group: editor.group, position: 'right' });
      else containerApi.addFloatingGroup(activePanel, { width: 440, height: 560, position: { right: 32, bottom: 48 } });
    });
  return (
    <button type="button" className="chat-place" onClick={move}>
      {floating ? t('Dock chat') : t('Float chat')}
    </button>
  );
}

/** Where a panel goes when the layout has no place for it yet. */
function placeOf(api: DockviewApi, id: PanelId): Partial<AddPanelOptions> {
  const beside = (referencePanel: PanelId, direction: 'left' | 'right' | 'below' | 'within') => ({ position: { referencePanel, direction } });
  switch (id) {
    case 'chat':
      return beside('editor', 'right');
    case 'chats':
      return beside('editor', 'left');
    case 'files':
      return api.getPanel('chats') === undefined ? beside('editor', 'left') : { ...beside('chats', 'within'), inactive: true };
    case 'terminal':
      return beside('editor', 'below');
    case 'editor':
      return {};
  }
}

/** Makes the layout hold the panels that are wanted, and no others. */
function arrange(api: DockviewApi, panels: Panels): void {
  if (PANELS.some((id) => (panels[id] === undefined) !== (api.getPanel(id) === undefined))) {
    keepingSizes(api, () => {
      for (const id of PANELS) {
        const wanted = panels[id];
        const open = api.getPanel(id);
        if (wanted === undefined && open !== undefined) api.removePanel(open);
        else if (wanted !== undefined && open === undefined) api.addPanel({ id, component: 'body', title: wanted.title, ...placeOf(api, id) } as AddPanelOptions);
      }
    });
  }
  for (const id of PANELS) {
    const title = panels[id]?.title;
    const open = api.getPanel(id);
    if (title !== undefined && open !== undefined && open.title !== title) open.api.setTitle(title);
  }
  const editor = api.getPanel('editor');
  if (editor === undefined) return;
  // the editor has tabs of its own, and a panel dropped on top of it would hide the code
  editor.group.header.hidden = true;
  editor.group.locked = true;
}

/**
 * The workspace's panels: dragged by their tabs, sized by their edges, floated over one another. The layout is kept
 * for the next time. `reveal` brings a panel's tab to the front; a new object asks again.
 */
export function Dock(p: { panels: Panels; reveal?: { id: PanelId }; onProblem(message: string): void }) {
  const [api, setApi] = useState<DockviewApi>();
  const host = useRef<HTMLDivElement>(null);

  const ready = ({ api }: DockviewReadyEvent) => {
    // the panels' first sizes are in pixels, so the library has to know its own before they are placed
    const { clientWidth, clientHeight } = host.current as HTMLDivElement;
    api.layout(clientWidth, clientHeight);
    const kept = localStorage.getItem(LAYOUT_KEY);
    if (kept !== null) {
      try {
        api.fromJSON(JSON.parse(kept));
      } catch (error) {
        api.clear();
        p.onProblem(t('The window layout from last time could not be read, so the panels are in their usual places: {reason}', { reason: messageOf(error) }));
      }
    }
    api.onDidLayoutChange(() => localStorage.setItem(LAYOUT_KEY, JSON.stringify(api.toJSON())));
    setApi(api);
  };

  useEffect(() => {
    if (api !== undefined) arrange(api, p.panels);
  });
  useEffect(() => {
    if (p.reveal !== undefined) api?.getPanel(p.reveal.id)?.api.setActive();
  }, [api, p.reveal]);

  return (
    <div className="dock" ref={host}>
      <Bodies.Provider value={p.panels}>
        <DockviewReact components={{ body: Body }} defaultTabComponent={Tab} rightHeaderActionsComponent={ChatPlace} theme={theme} floatingGroupBounds="boundedWithinViewport" onReady={ready} />
      </Bodies.Provider>
    </div>
  );
}
