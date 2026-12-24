import { useEffect, useState, type ReactNode } from 'react';
import { EditorStore } from '../store';
import { EditorStoreContext } from './context';

/** Elements that handle undo themselves: the blocks' text, and any other text field. */
const TEXT_FIELDS = '[contenteditable], textarea, select, input:not([type=checkbox], [type=radio], [type=button])';

export interface EditorProviderProps {
  readonly children?: ReactNode;
  /** Use this store instead of creating one, e.g. one whose doc is connected to sync. */
  readonly store?: EditorStore;
}

export function EditorProvider({ children, store }: EditorProviderProps) {
  const [ownStore] = useState(() => store ?? new EditorStore());
  const current = store ?? ownStore;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest(TEXT_FIELDS)) return;
      if (current.handleShortcut(event)) event.preventDefault();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [current]);

  return <EditorStoreContext value={current}>{children}</EditorStoreContext>;
}
