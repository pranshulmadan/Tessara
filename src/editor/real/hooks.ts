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
      onTextChange(text, caret) {
        store.setText(id, text, caret);
      },
      onKeyDown(event, caret) {
        // Keys that end an IME composition belong to the IME.
        if (event.nativeEvent.isComposing) return;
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

const noop = (): void => undefined;

const CLOSED_SLASH_MENU: SlashMenuState = {
  open: false,
  blockId: null,
  query: '',
  items: [],
  activeIndex: 0,
  setActiveIndex: noop,
  select: noop,
  close: noop,
};

/** The slash menu stays closed until slash commands are wired into the store. */
export function useSlashMenu(): SlashMenuState {
  useEditorStore();
  return CLOSED_SLASH_MENU;
}

const IDLE_DRAG: DragController = {
  draggingId: null,
  dropTarget: null,
  startDrag: noop,
  dragOver: noop,
  drop: noop,
  cancel: noop,
};

/** Never dragging until drag-to-reorder is wired into the store. */
export function useBlockDrag(): DragController {
  useEditorStore();
  return IDLE_DRAG;
}
