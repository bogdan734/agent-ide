import { useMemo, useState } from 'react';
import type { TreeEntry } from '../shared/ipc';
import { FileIcon, FolderIcon } from './FileIcon';
import { t } from '../shared/text';

type Node = { name: string; path: string; changed: boolean; change?: TreeEntry['change']; children?: Node[] };

/** The flat list of paths as folders and files, folders first, each by name. A folder is `changed` when something in it is. */
function nest(entries: TreeEntry[]): Node[] {
  const top: Node[] = [];
  const folders = new Map<string, Node>();
  for (const entry of entries) {
    const parts = entry.path.split('/');
    let siblings = top;
    for (let depth = 1; depth < parts.length; depth++) {
      const path = parts.slice(0, depth).join('/');
      let folder = folders.get(path);
      if (folder === undefined) {
        folder = { name: parts[depth - 1] as string, path, changed: false, children: [] };
        folders.set(path, folder);
        siblings.push(folder);
      }
      folder.changed ||= entry.change !== undefined;
      siblings = folder.children as Node[];
    }
    siblings.push({ name: parts.at(-1) as string, path: entry.path, changed: entry.change !== undefined, change: entry.change });
  }
  const sorted = (nodes: Node[]): Node[] =>
    nodes
      .map((node) => (node.children === undefined ? node : { ...node, children: sorted(node.children) }))
      .sort((a, b) => Number(b.children !== undefined) - Number(a.children !== undefined) || a.name.localeCompare(b.name));
  return sorted(top);
}

const claimedBy = (claims: string[], path: string): boolean => claims.some((claim) => path === claim || path.startsWith(`${claim.replace(/\/+$/, '')}/`));

export function FileTree(p: { entries: TreeEntry[]; claims: string[]; active?: string; onOpen(path: string): void }) {
  const nodes = useMemo(() => nest(p.entries), [p.entries]);
  // A folder with a change starts open and the others closed; a click flips the folder from where it started.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const flip = (path: string) =>
    setFlipped((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const rows = (list: Node[]) =>
    list.map((node) => {
      if (node.children !== undefined) {
        const open = flipped.has(node.path) ? !node.changed : node.changed;
        return (
          <li key={node.path}>
            <button type="button" className="tree-row" aria-expanded={open} onClick={() => flip(node.path)}>
              <span aria-hidden="true">{open ? '▾' : '▸'}</span>
              <FolderIcon />
              {node.name}
            </button>
            {open && <ul>{rows(node.children)}</ul>}
          </li>
        );
      }
      return (
        <li key={node.path}>
          <button
            type="button"
            className="tree-row"
            aria-current={node.path === p.active ? 'true' : undefined}
            data-change={node.change}
            onClick={() => p.onOpen(node.path)}
          >
            <FileIcon name={node.name} />
            <span className="tree-name">{node.name}</span>
            {claimedBy(p.claims, node.path) && (
              <span className="claimed" title={t('Claimed by this lane')}>
                ◆
              </span>
            )}
            {node.change !== undefined && <span className="tree-change">{node.change}</span>}
          </button>
        </li>
      );
    });

  return (
    <ul className="tree" aria-label={t('Files')}>
      {rows(nodes)}
    </ul>
  );
}
