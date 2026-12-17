import { createContext, useContext } from 'react';
import type { MockStore } from './store';

export const StoreContext = createContext<MockStore | null>(null);

export function useStore(): MockStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('Editor hooks must be used inside <EditorProvider>');
  return store;
}
