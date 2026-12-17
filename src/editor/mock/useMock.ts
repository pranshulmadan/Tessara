import { useMemo, useSyncExternalStore } from 'react';
import type {
  BlockController,
  DragController,
  EditorApi,
  SlashMenuState,
} from '../contracts';
import type { BlockId } from '../../model/types';
import { useStore } from './context';
import { filterSlashCommands, slashQuery } from './store';

function useMockState() {
  const store = useStore();
  const state = useSyncExternalStore(store.subscribe, store.getState);
  return { store, state };
}

export function useEditor(): EditorApi {
  const { store, state } = useMockState();
  const blockIds = useMemo(() => state.blocks.map((b) => b.id), [state.blocks]);
  return {
    blockIds,
    syncStatus: { persistence: 'saved', peers: 0 },
    canUndo: false,
    canRedo: false,
    undo: () => undefined,
    redo: () => undefined,
    focusEnd: store.focusEnd,
  };
}

export function useBlock(id: BlockId): BlockController {
  const { store, state } = useMockState();
  const index = state.blocks.findIndex((b) => b.id === id);
  const block = state.blocks[index];
  if (!block) throw new Error(`Unknown block: ${id}`);
  return {
    block,
    index,
    caretRequest: state.caretRequests[id] ?? null,
    onTextChange: (text, caret) => {
      store.setText(id, text, caret);
    },
    onKeyDown: (event) => {
      if (store.handleKey(id, event.key, event.shiftKey)) event.preventDefault();
    },
    onFocus: () => undefined,
    onBlur: () => undefined,
    toggleChecked: () => {
      store.toggleChecked(id);
    },
  };
}

export function useSlashMenu(): SlashMenuState {
  const { store, state } = useMockState();
  const query = slashQuery(state);
  return {
    open: state.slash !== null,
    blockId: state.slash?.blockId ?? null,
    query,
    items: state.slash ? filterSlashCommands(query) : [],
    activeIndex: state.slash?.activeIndex ?? 0,
    setActiveIndex: store.setActiveIndex,
    select: store.selectSlash,
    close: store.closeSlash,
  };
}

export function useBlockDrag(): DragController {
  const { store, state } = useMockState();
  return {
    draggingId: state.drag?.draggingId ?? null,
    dropTarget: state.drag?.target ?? null,
    startDrag: store.startDrag,
    dragOver: store.dragOver,
    drop: store.drop,
    cancel: store.cancelDrag,
  };
}
