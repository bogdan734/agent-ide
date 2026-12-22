import { useState } from 'react';
import type { CockpitApi } from '../shared/ipc';
import { messageOf } from './message';
import { t } from '../shared/text';

export type Tab = {
  key: string;
  laneId?: string; // absent: a file of the repository itself
  path: string;
  saved?: string; // the content as last read or saved
  text?: string; // the content in the editor
  sha?: string;
  truncated?: boolean;
  binaryBytes?: number;
  problem?: string;
  conflict?: boolean; // the file changed on disk since it was read
};

export const dirty = (tab: Tab): boolean => tab.text !== undefined && tab.text !== tab.saved;

/** The files open in the editor and what happens to them. `active` is the tab on screen; without one the chat is. */
export function useEditorTabs(api: CockpitApi, onSaved: () => void) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string>();
  const patch = (key: string, change: Partial<Tab>) => setTabs((all) => all.map((tab) => (tab.key === key ? { ...tab, ...change } : tab)));
  const find = (key: string | undefined) => tabs.find((tab) => tab.key === key);

  const load = async (key: string, laneId: string | undefined, path: string) => {
    try {
      const read = await api.readFile(laneId, path);
      if ('binary' in read) patch(key, { binaryBytes: read.bytes, saved: undefined, text: undefined, problem: undefined, conflict: false });
      else patch(key, { saved: read.text, text: read.text, sha: read.sha, truncated: read.truncated, binaryBytes: undefined, problem: undefined, conflict: false });
    } catch (error) {
      patch(key, { problem: messageOf(error) });
    }
  };

  const write = async (tab: Tab, sha: string) => {
    const text = tab.text as string;
    try {
      const saved = await api.writeFile(tab.laneId, tab.path, text, sha);
      patch(tab.key, { saved: text, sha: saved.sha, problem: undefined, conflict: false });
      onSaved();
    } catch (error) {
      const message = messageOf(error);
      patch(tab.key, { problem: message, conflict: message.includes('changed on disk') });
    }
  };

  return {
    tabs,
    active,
    select: setActive,
    open(laneId: string | undefined, path: string) {
      const key = `${laneId ?? ''}:${path}`;
      setActive(key);
      if (find(key) !== undefined) return;
      setTabs((all) => [...all, { key, path, ...(laneId === undefined ? {} : { laneId }) }]);
      void load(key, laneId, path);
    },
    change: (key: string, text: string) => patch(key, { text }),
    save(key: string | undefined) {
      const tab = find(key);
      if (tab === undefined || tab.sha === undefined || tab.truncated === true || !dirty(tab)) return;
      void write(tab, tab.sha);
    },
    /** Saves over what is on disk now, after the person has said so. */
    async overwrite(key: string) {
      const tab = find(key);
      if (tab === undefined) return;
      try {
        const read = await api.readFile(tab.laneId, tab.path);
        if ('binary' in read) patch(key, { problem: t('{path} is now a binary file', { path: tab.path }), conflict: false });
        else await write(tab, read.sha);
      } catch (error) {
        patch(key, { problem: messageOf(error), conflict: false });
      }
    },
    reload(key: string) {
      const tab = find(key);
      if (tab !== undefined) void load(key, tab.laneId, tab.path);
    },
    close(key: string) {
      setTabs((all) => all.filter((tab) => tab.key !== key));
      setActive((current) => (current === key ? undefined : current));
    },
    /** Reads again the files of a lane that have no unsaved changes, once its agent has finished a turn. */
    refresh(laneId: string) {
      for (const tab of tabs) if (tab.laneId === laneId && tab.sha !== undefined && !dirty(tab)) void load(tab.key, tab.laneId, tab.path);
    },
  };
}
