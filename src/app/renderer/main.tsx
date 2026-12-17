import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root');
// the Mac window's own title bar is hidden: the page leaves room for its buttons
if (/^Mac/.test(navigator.platform)) document.documentElement.classList.add('mac');
createRoot(root).render(<App api={window.cockpit} />);
