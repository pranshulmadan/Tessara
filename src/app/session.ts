import { createEditorSession } from '../editor/session';

/** One session per page, created outside React so StrictMode's double mount can't open a second connection. */
export const session = createEditorSession();

// A page that is being discarded (not kept in the back/forward cache) disconnects right away.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) session.destroy();
});

// Hot reload would run this file again and open a second session, so reload the page instead.
import.meta.turbopackHot?.decline();
