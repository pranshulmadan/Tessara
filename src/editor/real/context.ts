import { createContext, useContext } from 'react';
import type { EditorStore } from '../store';

export const EditorStoreContext = createContext<EditorStore | null>(null);

export function useEditorStore(): EditorStore {
  const store = useContext(EditorStoreContext);
  if (!store) throw new Error('Editor hooks must be used inside <EditorProvider>');
  return store;
}
