import { useState } from 'react';
import { t } from '../shared/text';

const MAX_CHARS = 200_000; // a prompt, not a data set

/** Puts the text of a file into a message. */
export function AddFile(p: { onAdd(text: string): void }) {
  const [problem, setProblem] = useState<string>();
  const read = async (file: File) => {
    const text = await file.text();
    if (text.includes('\0')) return setProblem(t('{name} is not a text file', { name: file.name }));
    if (text.length > MAX_CHARS) return setProblem(t('{name} is too long for a message: put it in the project and name it instead', { name: file.name }));
    setProblem(undefined);
    p.onAdd(`\n\n${t('From the file {name}:', { name: file.name })}\n${text}`);
  };
  return (
    <div className="add-file">
      <label>
        {t('Add a file')}
        <input
          type="file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = ''; // the same file can be added again
            if (file !== undefined) void read(file);
          }}
        />
      </label>
      {problem !== undefined && (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
    </div>
  );
}
