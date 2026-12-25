import AppShell from './components/app/AppShell';
import DocumentView from './components/document/DocumentView';
import SyncStatusBadge from './components/sync/SyncStatusBadge';
import { EditorProvider } from './editor/hooks';
import type { EditorStore } from './editor/store';

export interface AppProps {
  /** The editor state for the page's document, from createEditorSession(). */
  readonly store: EditorStore;
}

export default function App({ store }: AppProps) {
  return (
    <EditorProvider store={store}>
      <AppShell syncBadge={<SyncStatusBadge />}>
        <DocumentView />
      </AppShell>
    </EditorProvider>
  );
}
