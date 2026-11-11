// Placeholder until the app mounts here: shows whether the preload bridge reached the page.
const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root');
root.textContent = `agent-ide · bridge ${typeof window.cockpit === 'object' ? 'ok' : 'missing'}`;
