import { useMemo, useSyncExternalStore } from 'react';
import type { BlockController, DragController, EditorApi, SlashMenuState } from '../contracts';
import type { BlockId } from '../../model/types';
import { useEditorStore } from './context';

export function useEditor(): EditorApi {
  const store = useEditorStore();
  const snapshot = useSyncExternalStore(store.subscribe, store.getEditorSnapshot);
  return useMemo(
    () => ({ ...snapshot, undo: store.undo, redo: store.redo, focusEnd: store.focusEnd }),
    [snapshot, store],
  );
}

/** Re-renders only when this block, its position or its caret request changes. */
export function useBlock(id: BlockId): BlockController {
  const store = useEditorStore();
  const snapshot = useSyncExternalStore(store.subscribe, () => store.getBlockSnapshot(id));
  const handlers = useMemo(
    (): Omit<BlockController, 'block' | 'index' | 'caretRequest'> => ({
      onTextChange(text, caret, source) {
        store.setText(id, text, caret, source);
      },
      onKeyDown(event, caret) {
        // Keys that end an IME composition belong to the IME. Safari reports
        // the composition-ending keydown with keyCode 229 instead of isComposing.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (store.handleKeyDown(id, event, caret)) event.preventDefault();
      },
      onFocus() {
        store.focused(id);
      },
      onBlur() {
        store.blurred(id);
      },
      toggleChecked() {
        store.toggleChecked(id);
      },
    }),
    [store, id],
  );
  const controller = useMemo(() => (snapshot ? { ...snapshot, ...handlers } : null), [snapshot, handlers]);
  if (!controller) throw new Error(`Unknown block: ${id}`);
  return controller;
}

/** Re-renders only when the menu opens, closes, filters or moves its highlight. */
export function useSlashMenu(): SlashMenuState {
  const store = useEditorStore();
  const view = useSyncExternalStore(store.subscribe, store.getSlashMenuSnapshot);
  return useMemo(
    () => ({ ...view, setActiveIndex: store.setSlashActiveIndex, select: store.selectSlash, close: store.closeSlash }),
    [view, store],
  );
}

/** Re-renders only when a drag starts, ends or changes its drop target. */
export function useBlockDrag(): DragController {
  const store = useEditorStore();
  const view = useSyncExternalStore(store.subscribe, store.getDragSnapshot);
  return useMemo(
    () => ({
      ...view,
      startDrag: store.startDrag,
      dragOver: store.dragOver,
      drop: store.drop,
      cancel: store.cancelDrag,
    }),
    [view, store],
  );
}
