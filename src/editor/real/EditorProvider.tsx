import { useState, type ReactNode } from 'react';
import { EditorStore } from '../store';
import { EditorStoreContext } from './context';

export interface EditorProviderProps {
  readonly children?: ReactNode;
  /** Use this store instead of creating one, e.g. one whose doc is connected to sync. */
  readonly store?: EditorStore;
}

export function EditorProvider({ children, store }: EditorProviderProps) {
  const [ownStore] = useState(() => store ?? new EditorStore());
  return <EditorStoreContext value={store ?? ownStore}>{children}</EditorStoreContext>;
}
