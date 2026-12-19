import AppShell from './components/app/AppShell';
import DocumentView from './components/document/DocumentView';
import { EditorProvider } from './editor/hooks';

export default function App() {
  return (
    <EditorProvider>
      <AppShell>
        <DocumentView />
      </AppShell>
    </EditorProvider>
  );
}
