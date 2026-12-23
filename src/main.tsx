import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { createEditorSession } from './editor/session';
import './styles/index.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element not found');
}

// One session per page, created outside React so StrictMode's double mount can't open a second connection.
const session = createEditorSession();

// A page that is being discarded (not kept in the back/forward cache) disconnects right away.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) session.destroy();
});

createRoot(root).render(
  <StrictMode>
    <App store={session.store} />
  </StrictMode>,
);
