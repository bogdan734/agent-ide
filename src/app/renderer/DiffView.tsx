import { useState } from 'react';
import type { FileChange } from '../shared/ipc';
import { t } from '../shared/text';

type Kind = 'meta' | 'hunk' | 'add' | 'del' | 'ctx';
type Line = { text: string; kind: Kind; old?: number; new?: number; noise?: true };
// Header lines that say nothing the file list does not; a mode change or "Binary files differ" stays visible.
const NOISE = /^(diff --git |index |--- |\+\+\+ |new file mode |deleted file mode |similarity index |rename from |rename to )/;

/**
 * A unified patch by line, with each line's number on the side it is on. Everything before the first hunk is header, so
 * `+++ b/x` there is not an added line; a `\ No newline at end of file` note is not a line of either side.
 */
function classify(patch: string): Line[] {
  const lines = patch.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let inHunk = false;
  let before = 0;
  let after = 0;
  return lines.map((text) => {
    if (text.startsWith('@@')) {
      inHunk = true;
      const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text);
      if (range !== null) [before, after] = [Number(range[1]), Number(range[2])];
      return { text, kind: 'hunk' };
    }
    if (!inHunk) return { text, kind: 'meta', ...(NOISE.test(text) ? { noise: true as const } : {}) };
    if (text.startsWith('\\')) return { text, kind: 'meta' };
    if (text.startsWith('+')) return { text, kind: 'add', new: after++ };
    if (text.startsWith('-')) return { text, kind: 'del', old: before++ };
    return { text, kind: 'ctx', old: before++, new: after++ };
  });
}

export function DiffView({ files }: { files: FileChange[] }) {
  const [chosen, setChosen] = useState<string>();
  const current = files.find((file) => file.path === chosen) ?? files[0];
  if (current === undefined) return <p className="empty">{t('No changes.')}</p>;
  return (
    <div className="diff">
      <ul className="files" aria-label={t('Changed files')}>
        {files.map((file) => {
          const kinds = classify(file.patch).map((line) => line.kind);
          return (
            <li key={file.path}>
              <button type="button" aria-current={file.path === current.path ? 'true' : undefined} onClick={() => setChosen(file.path)}>
                <span className="status" data-status={file.status}>
                  {file.status}
                </span>{' '}
                <span className="path">
                  {file.path}
                  {file.oldPath !== undefined && <small> ← {file.oldPath}</small>}
                </span>{' '}
                <span className="counts">
                  <span className="add">+{kinds.filter((kind) => kind === 'add').length}</span>{' '}
                  <span className="del">−{kinds.filter((kind) => kind === 'del').length}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <section aria-label={t('Patch of {path}', { path: current.path })}>
        <pre className="patch">
          {classify(current.patch).map((line, index) => (
            <span key={index} data-kind={line.kind} data-old={line.old} data-new={line.new} data-noise={line.noise}>
              {line.text}
              {'\n'}
            </span>
          ))}
        </pre>
      </section>
    </div>
  );
}
