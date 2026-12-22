import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { AddFile } from './AddFile';
import { ImportChat } from './ImportChat';
import { folderName } from './places';
import { MOD } from './shortcuts';
import { t } from '../shared/text';

const ICONS = {
  open: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  clone: 'M12 4v11m0 0-4-4m4 4 4-4M5 20h14',
  server: 'M4 5h16v6H4zm0 8h16v6H4zm3-5h.01M7 16h.01',
};

const Icon = (p: { path: string }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={p.path} />
  </svg>
);

/**
 * The first screen: a chat line, as in GPT or Claude, for a new project or a recent one. Below it: open a folder, clone
 * a repository or go to a server; or go back to where one was.
 */
export function Welcome(p: {
  message: string;
  onMessage(change: string | ((message: string) => string)): void;
  /** Sends the message to a recent workspace, or to a project made for it. */
  onSend(message: string, workspace: string | undefined): void;
  recent: string[];
  sshHosts: string[];
  busy: boolean;
  onOpenFolder(): void;
  onClone(repository: string): void;
  onOpen(workspace: string): void;
}) {
  const [form, setForm] = useState<'clone' | 'ssh'>();
  const [repository, setRepository] = useState('');
  const [server, setServer] = useState('');
  const [folder, setFolder] = useState('');
  const [picked, setPicked] = useState<string>();
  const workspace = picked ?? p.recent[0] ?? '';
  const send = () => {
    if (p.busy || p.message.trim() === '') return;
    p.onSend(p.message.trim(), workspace === '' ? undefined : workspace);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };
  const add = (text: string) => p.onMessage((written) => written + text);
  const clone = (event: FormEvent) => {
    event.preventDefault();
    p.onClone(repository.trim());
  };
  const connect = (event: FormEvent) => {
    event.preventDefault();
    p.onOpen(`ssh://${server.trim()}${encodeURI(folder.trim())}`);
  };

  return (
    <div className="start">
      <header className="brand">
        <h1>agent-ide</h1>
        <p className="muted">{t('Coding agents on your repositories, here or on a server')}</p>
      </header>
      <form className="start-lane" onSubmit={submit}>
        <div className="prompt-box">
          <textarea autoFocus rows={3} aria-label={t('What should we build?')} placeholder={t('What should we build?')} value={p.message} onChange={(event) => p.onMessage(event.target.value)} onKeyDown={onKey} />
          <div className="prompt-bar">
            <select aria-label={t('Project')} value={workspace} onChange={(event) => setPicked(event.target.value)}>
              {p.recent.map((recent) => (
                <option key={recent} value={recent}>
                  {folderName(recent)}
                </option>
              ))}
              <option value="">{t('New project')}</option>
            </select>
            <button type="submit" className="send" aria-label={t('Send')} disabled={p.busy || p.message.trim() === ''}>
              ↑
            </button>
          </div>
        </div>
        <details className="more">
          <summary>{t('Import')}</summary>
          <AddFile onAdd={add} />
          <ImportChat onAdd={add} />
          <p className="muted">{t('From git: Clone repository below; the message goes with you.')}</p>
        </details>
      </form>
      <div className="tiles">
        <button type="button" className="tile" disabled={p.busy} onClick={p.onOpenFolder}>
          <Icon path={ICONS.open} />
          {t('Open folder')}
          <kbd aria-hidden="true">{MOD}O</kbd>
        </button>
        <button type="button" className="tile" aria-pressed={form === 'clone'} onClick={() => setForm('clone')}>
          <Icon path={ICONS.clone} />
          {t('Clone repository')}
        </button>
        <button type="button" className="tile" aria-pressed={form === 'ssh'} onClick={() => setForm('ssh')}>
          <Icon path={ICONS.server} />
          {t('Connect via SSH')}
        </button>
      </div>
      {form === 'clone' && (
        <form className="start-form" onSubmit={clone}>
          <label>
            {t('Repository')}
            <input autoFocus value={repository} placeholder={t('owner/name or https://…')} onChange={(event) => setRepository(event.target.value)} />
          </label>
          <button type="submit" className="primary" disabled={p.busy || repository.trim() === ''}>
            {t('Clone')}
          </button>
        </form>
      )}
      {form === 'ssh' && (
        <form className="start-form" onSubmit={connect}>
          <label>
            {t('Server')}
            <input autoFocus list="ssh-hosts" value={server} placeholder="user@host" onChange={(event) => setServer(event.target.value)} />
          </label>
          <datalist id="ssh-hosts">
            {p.sshHosts.map((host) => (
              <option key={host} value={host} />
            ))}
          </datalist>
          <label>
            {t('Folder on the server')}
            <input value={folder} placeholder="/home/me/project" onChange={(event) => setFolder(event.target.value)} />
          </label>
          <button type="submit" className="primary" disabled={p.busy || server.trim() === '' || !folder.trim().startsWith('/')}>
            {t('Connect')}
          </button>
        </form>
      )}
      {p.recent.length > 0 && (
        <section className="recent" aria-label={t('Recent')}>
          <h2>{t('Recent')}</h2>
          <ul>
            {p.recent.map((workspace) => (
              <li key={workspace}>
                <button type="button" disabled={p.busy} onClick={() => p.onOpen(workspace)}>
                  <strong>{folderName(workspace)}</strong>
                  <span className="muted">{workspace}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
