import type { CaretInfo, CaretRequest, DropPosition, SlashCommandItem } from '../contracts';
import type { Block, BlockId, BlockKind } from '../../model/types';

export interface SlashState {
  readonly blockId: BlockId;
  /** Offset of the "/" in the block text. */
  readonly start: number;
  /** Caret offset when the text last changed; the query ends here. */
  readonly end: number;
  readonly activeIndex: number;
}

export interface DragState {
  readonly draggingId: BlockId;
  readonly target: { readonly blockId: BlockId; readonly position: DropPosition } | null;
}

export interface MockState {
  readonly blocks: readonly Block[];
  readonly slash: SlashState | null;
  readonly drag: DragState | null;
  readonly caretRequests: Readonly<Record<BlockId, CaretRequest>>;
  readonly caretSeq: number;
}

export interface SlashCommand extends SlashCommandItem {
  readonly kind: BlockKind;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: 'paragraph', label: 'Text', description: 'Plain paragraph', kind: { type: 'paragraph' } },
  {
    id: 'heading1',
    label: 'Heading 1',
    description: 'Big section heading',
    kind: { type: 'heading', level: 1 },
  },
  {
    id: 'heading2',
    label: 'Heading 2',
    description: 'Medium section heading',
    kind: { type: 'heading', level: 2 },
  },
  {
    id: 'heading3',
    label: 'Heading 3',
    description: 'Small section heading',
    kind: { type: 'heading', level: 3 },
  },
  { id: 'todo', label: 'To-do', description: 'Track a task with a checkbox', kind: { type: 'todo' } },
  {
    id: 'bulleted',
    label: 'Bulleted list',
    description: 'A simple bulleted item',
    kind: { type: 'bulleted' },
  },
];

function seedBlocks(): readonly Block[] {
  return [
    { id: 'b1', type: 'heading', level: 1, text: 'Welcome to Tessara' },
    { id: 'b2', type: 'paragraph', text: 'Every block is a tile in the document.' },
    { id: 'b3', type: 'todo', checked: false, text: 'Try the slash menu' },
    { id: 'b4', type: 'todo', checked: true, text: 'Open the editor' },
    { id: 'b5', type: 'bulleted', text: 'Drag blocks to reorder them' },
  ];
}

export function filterSlashCommands(query: string): readonly SlashCommand[] {
  const q = query.toLowerCase();
  return SLASH_COMMANDS.filter((c) => c.label.toLowerCase().includes(q));
}

/** The slash query currently typed after "/", or '' when the menu is closed. */
export function slashQuery(state: MockState): string {
  const { slash } = state;
  if (!slash) return '';
  const block = state.blocks.find((b) => b.id === slash.blockId);
  return block ? block.text.slice(slash.start + 1, slash.end) : '';
}

export function convertBlock(block: Block, kind: BlockKind): Block {
  const base = { id: block.id, text: block.text };
  switch (kind.type) {
    case 'paragraph':
      return { ...base, type: 'paragraph' };
    case 'heading':
      return { ...base, type: 'heading', level: kind.level };
    case 'todo':
      return { ...base, type: 'todo', checked: false };
    case 'bulleted':
      return { ...base, type: 'bulleted' };
  }
}

/** Where a dragged block would land, or null when that is a no-op. */
export function computeDropTarget(
  blocks: readonly Block[],
  draggingId: BlockId,
  overId: BlockId,
  position: DropPosition,
): DragState['target'] {
  const from = blocks.findIndex((b) => b.id === draggingId);
  const over = blocks.findIndex((b) => b.id === overId);
  if (from < 0 || over < 0 || from === over) return null;
  if (position === 'before' && over === from + 1) return null;
  if (position === 'after' && over === from - 1) return null;
  return { blockId: overId, position };
}

function moveBlock(
  blocks: readonly Block[],
  id: BlockId,
  target: { readonly blockId: BlockId; readonly position: DropPosition },
): readonly Block[] {
  const moving = blocks.find((b) => b.id === id);
  if (!moving) return blocks;
  const rest = blocks.filter((b) => b.id !== id);
  const at = rest.findIndex((b) => b.id === target.blockId);
  if (at < 0) return blocks;
  const next = [...rest];
  next.splice(target.position === 'before' ? at : at + 1, 0, moving);
  return next;
}

let idCounter = 0;

export interface MockStore {
  getState: () => MockState;
  subscribe: (listener: () => void) => () => void;
  setText: (id: BlockId, text: string, caret: CaretInfo) => void;
  /** Returns true when the key was handled (the caller should preventDefault). */
  handleKey: (id: BlockId, key: string, shiftKey: boolean) => boolean;
  toggleChecked: (id: BlockId) => void;
  setActiveIndex: (index: number) => void;
  selectSlash: (index: number) => void;
  closeSlash: () => void;
  startDrag: (id: BlockId) => void;
  dragOver: (overId: BlockId, position: DropPosition) => void;
  drop: () => void;
  cancelDrag: () => void;
  focusEnd: () => void;
}

export function createMockStore(): MockStore {
  let state: MockState = { blocks: seedBlocks(), slash: null, drag: null, caretRequests: {}, caretSeq: 0 };
  const listeners = new Set<() => void>();

  const set = (next: MockState) => {
    state = next;
    listeners.forEach((l) => {
      l();
    });
  };

  const withCaret = (s: MockState, id: BlockId, offset: number): MockState => {
    const seq = s.caretSeq + 1;
    return { ...s, caretSeq: seq, caretRequests: { ...s.caretRequests, [id]: { offset, seq } } };
  };

  const newParagraphId = () => `n${String(++idCounter)}`;

  const appendParagraphAfter = (afterIndex: number): BlockId => {
    const id = newParagraphId();
    const blocks = [...state.blocks];
    blocks.splice(afterIndex + 1, 0, { id, type: 'paragraph', text: '' });
    set(withCaret({ ...state, blocks, slash: null }, id, 0));
    return id;
  };

  const selectSlash = (index: number) => {
    const { slash } = state;
    if (!slash) return;
    const command = filterSlashCommands(slashQuery(state))[index];
    if (!command) return;
    const block = state.blocks.find((b) => b.id === slash.blockId);
    if (!block) return;
    const text = block.text.slice(0, slash.start) + block.text.slice(slash.end);
    const converted = convertBlock({ ...block, text }, command.kind);
    const blocks = state.blocks.map((b) => (b.id === block.id ? converted : b));
    set(withCaret({ ...state, blocks, slash: null }, block.id, slash.start));
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setText(id, text, caret) {
      const blocks = state.blocks.map((b) => (b.id === id ? { ...b, text } : b));
      let slash = state.slash;
      if (slash?.blockId === id) {
        const query = text.slice(slash.start + 1, caret.offset);
        const spaceWithNoMatch = /\s/.test(query) && filterSlashCommands(query).length === 0;
        if (text[slash.start] !== '/' || caret.offset <= slash.start || spaceWithNoMatch) {
          slash = null;
        } else {
          const count = filterSlashCommands(query).length;
          slash = { ...slash, end: caret.offset, activeIndex: Math.min(slash.activeIndex, Math.max(count - 1, 0)) };
        }
      } else if (
        caret.offset >= 1 &&
        caret.selectionLength === 0 &&
        text[caret.offset - 1] === '/' &&
        (caret.offset === 1 || /\s/.test(text[caret.offset - 2] ?? ''))
      ) {
        slash = { blockId: id, start: caret.offset - 1, end: caret.offset, activeIndex: 0 };
      }
      set({ ...state, blocks, slash });
    },
    handleKey(id, key, shiftKey) {
      const { slash } = state;
      if (slash?.blockId === id) {
        const count = filterSlashCommands(slashQuery(state)).length;
        if (key === 'ArrowDown' || key === 'ArrowUp') {
          if (count > 0) {
            const delta = key === 'ArrowDown' ? 1 : -1;
            set({ ...state, slash: { ...slash, activeIndex: (slash.activeIndex + delta + count) % count } });
          }
          return true;
        }
        if (key === 'Enter') {
          selectSlash(slash.activeIndex);
          if (state.slash) set({ ...state, slash: null });
          return true;
        }
        if (key === 'Escape') {
          set({ ...state, slash: null });
          return true;
        }
      }
      if (key === 'Enter' && !shiftKey) {
        const index = state.blocks.findIndex((b) => b.id === id);
        if (index < 0) return false;
        appendParagraphAfter(index);
        return true;
      }
      return false;
    },
    toggleChecked(id) {
      const blocks = state.blocks.map((b) => (b.id === id && b.type === 'todo' ? { ...b, checked: !b.checked } : b));
      set({ ...state, blocks });
    },
    setActiveIndex(index) {
      if (state.slash) set({ ...state, slash: { ...state.slash, activeIndex: index } });
    },
    selectSlash,
    closeSlash() {
      if (state.slash) set({ ...state, slash: null });
    },
    startDrag(id) {
      set({ ...state, drag: { draggingId: id, target: null } });
    },
    dragOver(overId, position) {
      if (!state.drag) return;
      const target = computeDropTarget(state.blocks, state.drag.draggingId, overId, position);
      set({ ...state, drag: { ...state.drag, target } });
    },
    drop() {
      const { drag } = state;
      if (!drag) return;
      const blocks = drag.target ? moveBlock(state.blocks, drag.draggingId, drag.target) : state.blocks;
      set({ ...state, blocks, drag: null });
    },
    cancelDrag() {
      if (state.drag) set({ ...state, drag: null });
    },
    focusEnd() {
      const last = state.blocks[state.blocks.length - 1];
      if (last?.type === 'paragraph' && last.text === '') {
        set(withCaret(state, last.id, 0));
        return;
      }
      appendParagraphAfter(state.blocks.length - 1);
    },
  };
}
