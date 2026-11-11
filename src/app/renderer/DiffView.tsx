import { useState } from 'react';
import type { FileChange } from '../shared/ipc';

type Kind = 'meta' | 'hunk' | 'add' | 'del' | 'ctx';

/** A unified patch by line: everything before the first hunk is header, and `+++ b/x` there is not an added line. */
function classify(patch: string): { text: string; kind: Kind }[] {
  const lines = patch.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let inHunk = false;
  return lines.map((text) => {
    if (text.startsWith('@@')) {
      inHunk = true;
      return { text, kind: 'hunk' };
    }
    if (!inHunk) return { text, kind: 'meta' };
    if (text.startsWith('+')) return { text, kind: 'add' };
    if (text.startsWith('-')) return { text, kind: 'del' };
    return { text, kind: 'ctx' };
  });
}

export function DiffView({ files }: { files: FileChange[] }) {
  const [chosen, setChosen] = useState<string>();
  const current = files.find((file) => file.path === chosen) ?? files[0];
  if (current === undefined) return <p className="empty">No changes.</p>;
  return (
    <div className="diff">
      <ul className="files" aria-label="Changed files">
        {files.map((file) => (
          <li key={file.path}>
            <button type="button" aria-current={file.path === current.path ? 'true' : undefined} onClick={() => setChosen(file.path)}>
              <span className="status" data-status={file.status}>
                {file.status}
              </span>{' '}
              {file.path}
              {file.oldPath !== undefined && <small> ← {file.oldPath}</small>}
            </button>
          </li>
        ))}
      </ul>
      <section aria-label={`Patch of ${current.path}`}>
        <pre className="patch">
          {classify(current.patch).map((line, index) => (
            <span key={index} data-kind={line.kind}>
              {line.text}
              {'\n'}
            </span>
          ))}
        </pre>
      </section>
    </div>
  );
}
