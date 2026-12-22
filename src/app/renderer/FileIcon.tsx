// what a file is, told by its ending, as Rider shows before a name
const KINDS: Record<string, [string, string]> = {
  ts: ['TS', '#3574f0'],
  tsx: ['TS', '#3574f0'],
  js: ['JS', '#c29b2e'],
  jsx: ['JS', '#c29b2e'],
  mjs: ['JS', '#c29b2e'],
  cjs: ['JS', '#c29b2e'],
  json: ['{}', '#c29b2e'],
  md: ['M↓', '#548af7'],
  py: ['Py', '#4584b6'],
  cs: ['C#', '#5fad65'],
  go: ['Go', '#00a3c7'],
  rs: ['Rs', '#c96a3b'],
  java: ['J', '#db5860'],
  kt: ['Kt', '#834df0'],
  swift: ['Sw', '#e56d2e'],
  css: ['#', '#834df0'],
  html: ['<>', '#e56d2e'],
  yml: ['Y', '#db5860'],
  yaml: ['Y', '#db5860'],
  sh: ['$', '#5fad65'],
};

export function FileIcon({ name }: { name: string }) {
  const [label, color] = KINDS[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? ['≡', 'var(--muted)'];
  return (
    <span className="file-icon" style={{ color }} aria-hidden="true">
      {label}
    </span>
  );
}

export function FolderIcon() {
  return (
    <svg className="folder-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 4h4l1.5 1.5H14V12H2z" />
    </svg>
  );
}
