import { useEffect, useState, type ReactNode } from 'react';
import { EditorStore } from '../store';
import { EditorStoreContext } from './context';

/** Elements that handle undo themselves: the blocks' text, and any other text field. */
const TEXT_FIELDS = '[contenteditable], textarea, select, input:not([type=checkbox], [type=radio], [type=button])';

const NATIVE_HISTORY: Partial<Record<string, 'undo' | 'redo'>> = { historyUndo: 'undo', historyRedo: 'redo' };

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
    // Undo and redo from the browser's own menus would change the DOM behind the editor's history.
    const onBeforeInput = (event: InputEvent) => {
      const action = NATIVE_HISTORY[event.inputType];
      if (!action || event.isComposing) return;
      if (!(event.target instanceof Element && event.target.closest('[data-block-id]'))) return;
      event.preventDefault();
      current.runHistory(action);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('beforeinput', onBeforeInput);
    return () => {
      document.removeEventListener('beforeinput', onBeforeInput);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [current]);

  return <EditorStoreContext value={current}>{children}</EditorStoreContext>;
}
