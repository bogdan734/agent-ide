import { createRoot } from 'react-dom/client';
import type { Language } from '../shared/ipc';
import { speak, spokenBy } from '../shared/text';
import { App } from './App';
import './styles.css';

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root');
// the Mac window's own title bar is hidden: the page leaves room for its buttons
if (/^Mac/.test(navigator.platform)) document.documentElement.classList.add('mac');

// the language is known before the first draw; a settings file that cannot be read is reported by the window itself
const chosen = window.cockpit.settings().then(
  (settings) => settings.language,
  (): Language => 'system',
);
void chosen.then((language) => {
  speak(spokenBy(language, navigator.language));
  createRoot(root).render(<App api={window.cockpit} />);
});
