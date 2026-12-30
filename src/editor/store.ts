/**
 * Framework-free editor state: the Y.Doc, a cached snapshot per block, the
 * caret request and the undo history (src/editor/undo.ts). React binds to it
 * with useSyncExternalStore (src/editor/real).
 *
 * Snapshots keep their identity until their block, its position or its caret
 * request changes, so a block component re-renders only for its own changes.
 * The editor, slash menu and drag snapshots keep their identity the same way.
 * Local and remote edits both arrive through Yjs observers.
 */
import * as Y from 'yjs';
import * as model from '../model';
import type { Block, BlockId, BlocksMap } from '../model';
import type { SyncStatus } from '../sync/types';
import type { CaretInfo, CaretRequest, DropPosition, TextSource } from './contracts';
import { IDLE_DRAG, computeDropTarget, dropIndex, reconcileDrag, sameDrag } from './drag';
import type { DragView } from './drag';
import { handleKey, historyAction } from './keyboard';
import type { CaretTarget, EditorOperation, KeyInput } from './keyboard';
import {
  CLOSED_SLASH_MENU,
  applySlashCommand,
  sameSlashMenuView,
  slashAfterInput,
  slashKeyAction,
  slashMenuView,
} from './slash';
import type { SlashMenuView, SlashSession } from './slash';
import { UndoHistory } from './undo';
import type { CaretPosition, UndoHistoryOptions } from './undo';

export interface EditorStoreOptions {
  /** The document to edit. A new one is created when omitted. */
  readonly doc?: Y.Doc;
  /**
   * Don't give an empty document its first block until markLoaded() is
   * called, e.g. while local storage is still loading. Defaults to false.
   */
  readonly waitForLoad?: boolean;
  readonly syncStatus?: SyncStatus;
  /** Options for the undo history, e.g. its capture timeout. */
  readonly undo?: UndoHistoryOptions;
}

/** What useBlock reads for one block. */
export interface BlockSnapshot {
  readonly block: Block;
  readonly index: number;
  readonly caretRequest: CaretRequest | null;
}

/** What useEditor reads. */
export interface EditorSnapshot {
  readonly blockIds: readonly BlockId[];
  readonly syncStatus: SyncStatus;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

const DEFAULT_SYNC_STATUS: SyncStatus = { persistence: 'saved', peers: 0 };

function sameBlock(a: Block, b: Block): boolean {
  if (a.type !== b.type || a.text !== b.text) return false;
  if (a.type === 'heading') return b.type === 'heading' && a.level === b.level;
  if (a.type === 'todo') return b.type === 'todo' && a.checked === b.checked;
  return true;
}

function clamp(value: number, min: number, max: number): number {
  return Number.isNaN(value) ? min : Math.max(min, Math.min(value, max));
}

/** Where a CaretTarget ends up, given the block the operations created. */
function caretPosition(target: CaretTarget | null, created: BlockId | null): CaretPosition | null {
  if (target?.type === 'block') return { id: target.id, offset: target.offset };
  if (target?.type === 'created' && created !== null) return { id: created, offset: target.offset };
  return null;
}

function sameIds(a: readonly BlockId[], b: readonly BlockId[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export class EditorStore {
  readonly doc: Y.Doc;
  private readonly blocksMap: BlocksMap;
  private readonly history: UndoHistory;
  private readonly listeners = new Set<() => void>();
  private snapshots = new Map<BlockId, BlockSnapshot>();
  private editor: EditorSnapshot;
  /** Only the latest caret request is kept. It stays after it was applied; components apply each one once. */
  private caret: { readonly id: BlockId; readonly request: CaretRequest } | null = null;
  private caretSeq = 0;
  private focusedId: BlockId | null = null;
  private slash: SlashSession | null = null;
  private slashMenu: SlashMenuView = CLOSED_SLASH_MENU;
  private drag: DragView = IDLE_DRAG;
  private loaded: boolean;
  private destroyed = false;

  // What changed since the last refresh.
  private readonly dirtyBlocks = new Set<BlockId>();
  /** Which blocks are shown, their order or their joins may have changed: read everything. */
  private structureDirty = true;
  private caretDirty = false;
  private slashDirty = false;
  private dragDirty = false;
  private batchDepth = 0;

  constructor(options: EditorStoreOptions = {}) {
    this.doc = options.doc ?? new Y.Doc();
    this.blocksMap = model.getBlocksMap(this.doc);
    this.history = new UndoHistory(this.doc, options.undo);
    this.loaded = options.waitForLoad !== true;
    this.editor = {
      blockIds: [],
      syncStatus: options.syncStatus ?? DEFAULT_SYNC_STATUS,
      canUndo: false,
      canRedo: false,
    };
    this.blocksMap.observeDeep(this.onBlocksChange);
    model.getOrder(this.doc).observe(this.onOrderChange);
    this.doc.on('afterAllTransactions', this.onAfterTransactions);
    this.refresh();
  }

  // ---- Reading ----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getEditorSnapshot = (): EditorSnapshot => this.editor;

  /** The snapshot of block `id`, or null when it is not in the document. */
  getBlockSnapshot = (id: BlockId): BlockSnapshot | null => this.snapshots.get(id) ?? null;

  /** All blocks in document order. */
  getBlocks(): readonly Block[] {
    const blocks: Block[] = [];
    for (const id of this.editor.blockIds) {
      const snapshot = this.snapshots.get(id);
      if (snapshot) blocks.push(snapshot.block);
    }
    return blocks;
  }

  /** What useSlashMenu reads. Keeps its identity until the menu changes. */
  getSlashMenuSnapshot = (): SlashMenuView => this.slashMenu;

  /** What useBlockDrag reads. Keeps its identity until the drag changes. */
  getDragSnapshot = (): DragView => this.drag;

  /** The block that has focus, or null. */
  getFocusedId(): BlockId | null {
    return this.focusedId;
  }

  // ---- Editing ----

  /** Apply the block's full new text; `caret` is the caret after the edit. */
  setText(id: BlockId, text: string, caret: CaretInfo, source: TextSource = 'typing'): void {
    const previous = this.snapshots.get(id)?.block.text ?? '';
    // An input method can leave what it inserted selected: the edit ended where the selection does.
    const end = caret.offset + caret.selectionLength;
    // The caret before the input. Except for a forward delete, the edit ended at the caret.
    const moved = source === 'deleteForward' ? 0 : previous.length - text.length;
    const before = { id, offset: clamp(end + moved, 0, previous.length) };
    this.batch(() => {
      // Update the menu first, so the refresh after the edit checks it against the new text.
      // Not during a drag: the menu's keys would change the block under the pointer.
      const dragging = this.drag.draggingId !== null;
      this.setSlash(dragging ? null : slashAfterInput(this.slash, id, previous, text, caret, source));
      const after = { id, offset: end };
      const edit = () => {
        model.setText(this.doc, id, text, end);
      };
      if (source === 'paste') this.history.step(before, edit, () => after);
      else this.history.type(id, before, after, edit);
    });
  }

  toggleChecked(id: BlockId): void {
    if (this.drag.draggingId !== null) return;
    this.history.step(null, () => model.toggleChecked(this.doc, id), () => null);
  }

  /**
   * Run the keyboard rules for a key pressed in block `id`. Returns true
   * when the editor handled the key; the caller then prevents its default.
   */
  handleKeyDown(id: BlockId, key: KeyInput, caret: CaretInfo): boolean {
    return this.batch(() => this.slashKeyDown(id, key, caret) || this.editorKeyDown(id, key, caret));
  }

  /**
   * Undo and redo keys pressed outside the blocks, e.g. on a to-do's checkbox.
   * Returns true when the editor handled the key.
   */
  handleShortcut = (key: KeyInput): boolean => {
    const action = historyAction(key);
    if (!action) return false;
    this.runHistory(action);
    return true;
  };

  /** Undo or redo for the user. Does nothing during a drag: it would pull blocks out from under the pointer. */
  runHistory = (action: 'undo' | 'redo'): void => {
    if (this.drag.draggingId === null) this[action]();
  };

  /** Keys the open slash menu takes before the keyboard rules. */
  private slashKeyDown(id: BlockId, key: KeyInput, caret: CaretInfo): boolean {
    if (this.slash?.blockId !== id || !this.slashMenu.open) return false;
    const action = slashKeyAction(this.slash, this.slashMenu, key, caret);
    switch (action?.type) {
      case undefined:
        return false;
      case 'highlight':
        this.setSlashActiveIndex(action.index);
        return true;
      case 'select':
        this.selectSlash(action.index);
        return true;
      case 'close':
        this.closeSlash();
        return action.handled;
    }
  }

  private editorKeyDown(id: BlockId, key: KeyInput, caret: CaretInfo): boolean {
    const result = handleKey({ blocks: this.getBlocks(), blockId: id }, key, caret);
    if (!result) return false;
    // During a drag, take the key but do nothing: it would change blocks under the pointer.
    if (this.drag.draggingId !== null) return true;
    switch (result.type) {
      case 'undo':
      case 'redo':
        this.runHistory(result.type);
        break;
      case 'apply':
        this.apply(result.operations, result.caret, { id, offset: caret.offset });
        break;
    }
    return true;
  }

  /** Undo this tab's last step and put the caret back where it was before it. */
  undo = (): void => {
    this.batch(() => {
      this.setSlash(null);
      this.restoreCaret(this.history.undo());
    });
  };

  /** Redo the last undone step and put the caret where it was after it. */
  redo = (): void => {
    this.batch(() => {
      this.setSlash(null);
      this.restoreCaret(this.history.redo());
    });
  };

  /**
   * Put the caret at the end of the document, appending an empty paragraph
   * first unless the last block already is one.
   */
  focusEnd = (): void => {
    // A second finger can tap the empty space during a drag.
    if (!this.loaded || this.drag.draggingId !== null) return;
    const blocks = this.getBlocks();
    const last = blocks[blocks.length - 1];
    this.batch(() => {
      if (last?.type === 'paragraph' && last.text === '') {
        this.requestCaret(last.id, 0);
        return;
      }
      const before = last ? { id: last.id, offset: last.text.length } : null;
      const id = this.history.step(
        before,
        () => model.insertBlock(this.doc, last?.id ?? null, { type: 'paragraph' }),
        (created) => ({ id: created, offset: 0 }),
      );
      this.requestCaret(id, 0);
    });
  };

  /** Ask block `id` to take focus with the caret at `offset`. */
  requestCaret(id: BlockId, offset: number): void {
    this.caret = { id, request: { offset, seq: ++this.caretSeq } };
    this.caretDirty = true;
    this.schedule();
  }

  // ---- Slash menu ----

  /** Highlight menu item `index`. Ignored when it is out of range. */
  setSlashActiveIndex = (index: number): void => {
    if (!this.slash || !Number.isInteger(index) || index < 0 || index >= this.slashMenu.items.length) return;
    this.setSlash({ ...this.slash, activeIndex: index });
    this.schedule();
  };

  /** Apply menu item `index` to its block and close the menu. Ignored when it is out of range. */
  selectSlash = (index: number): void => {
    const { slash } = this;
    const command = this.slashMenu.items[index];
    const block = slash ? this.snapshots.get(slash.blockId)?.block : undefined;
    if (!slash || !command || !block) return;
    const { operations, caret } = applySlashCommand(slash, block, command);
    this.batch(() => {
      this.setSlash(null);
      this.apply(operations, caret, { id: slash.blockId, offset: slash.end });
    });
  };

  closeSlash = (): void => {
    this.setSlash(null);
    this.schedule();
  };

  focused(id: BlockId): void {
    this.focusedId = id;
  }

  blurred(id: BlockId): void {
    if (this.focusedId === id) this.focusedId = null;
    if (this.slash?.blockId === id) this.closeSlash();
  }

  // ---- Drag to reorder ----

  /** Start dragging block `id`. Closes the slash menu. Ignored for an unknown block. */
  startDrag = (id: BlockId): void => {
    if (!this.snapshots.has(id)) return;
    this.batch(() => {
      this.setSlash(null);
      this.setDrag({ draggingId: id, dropTarget: null });
    });
  };

  /** The pointer is over `position` of block `overId`. */
  dragOver = (overId: BlockId, position: DropPosition): void => {
    const { draggingId } = this.drag;
    if (draggingId === null) return;
    this.setDrag({ draggingId, dropTarget: computeDropTarget(this.editor.blockIds, draggingId, overId, position) });
    this.schedule();
  };

  /**
   * Move the dragged block to the drop target as one undo step and end the
   * drag. The step has no caret: the focused block keeps its caret and
   * selection on screen, and a click can move them without the store knowing.
   */
  drop = (): void => {
    const { draggingId, dropTarget } = this.drag;
    if (draggingId === null) return;
    this.batch(() => {
      this.setDrag(IDLE_DRAG);
      const toIndex = dropTarget ? dropIndex(model.getBlockIds(this.doc), draggingId, dropTarget) : null;
      if (toIndex === null) return;
      this.history.step(null, () => model.moveBlock(this.doc, draggingId, toIndex), () => null);
    });
  };

  /** End the drag without moving anything. */
  cancelDrag = (): void => {
    this.setDrag(IDLE_DRAG);
    this.schedule();
  };

  private setDrag(drag: DragView): void {
    if (sameDrag(drag, this.drag)) return;
    this.drag = drag;
    this.dragDirty = true;
  }

  // ---- Lifecycle ----

  setSyncStatus(syncStatus: SyncStatus): void {
    const current = this.editor.syncStatus;
    if (current.persistence === syncStatus.persistence && current.peers === syncStatus.peers) return;
    this.editor = { ...this.editor, syncStatus };
    this.emit();
  }

  /** Local storage has loaded: give an empty document its first block. */
  markLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.structureDirty = true;
    this.schedule();
  }

  /** Stop observing the document and drop the undo history. Does not destroy the document. */
  destroy(): void {
    this.destroyed = true;
    this.history.destroy();
    this.blocksMap.unobserveDeep(this.onBlocksChange);
    model.getOrder(this.doc).unobserve(this.onOrderChange);
    this.doc.off('afterAllTransactions', this.onAfterTransactions);
    this.listeners.clear();
  }

  /** Run `fn` and notify subscribers once at the end, not per change. */
  batch<T>(fn: () => T): T {
    this.batchDepth++;
    try {
      return fn();
    } finally {
      this.batchDepth--;
      this.schedule();
    }
  }

  // ---- Internals ----

  /** Run a key's operations; `before` is the caret when the key was pressed. */
  private apply(operations: readonly EditorOperation[], caret: CaretTarget | null, before: CaretPosition): void {
    this.batch(() => {
      // The next block's text would become part of the query.
      if (operations.some((operation) => operation.type === 'mergeNext')) this.setSlash(null);
      // One transaction per key: one update for sync and one undo step.
      const created =
        operations.length === 0
          ? null
          : this.history.step(
              before,
              () =>
                this.doc.transact(() => {
                  let id: BlockId | null = null;
                  for (const operation of operations) id = this.run(operation) ?? id;
                  return id;
                }, model.LOCAL_ORIGIN),
              (id) => caretPosition(caret, id),
            );
      const target = caretPosition(caret, created);
      // A focused block that only moves keeps its selection on screen; a request would collapse it.
      const keepsSelection = this.focusedId === target?.id && operations.at(0)?.type === 'move';
      if (target && !keepsSelection) this.requestCaret(target.id, target.offset);
    });
  }

  /**
   * Request the caret a step recorded, clamped to the block's current text.
   * Skipped when its block is gone (another tab deleted it): the caret stays put.
   */
  private restoreCaret(caret: CaretPosition | null): void {
    const block = caret ? model.getBlock(this.doc, caret.id) : null;
    if (caret && block) this.requestCaret(block.id, clamp(caret.offset, 0, block.text.length));
  }

  /** Run one operation. Returns the id of a block it created, if any. */
  private run(operation: EditorOperation): BlockId | null {
    const { doc } = this;
    switch (operation.type) {
      case 'setText':
        model.setText(doc, operation.id, operation.text, operation.caret);
        return null;
      case 'split':
        return model.splitBlock(doc, operation.id, operation.offset, operation.selectionLength);
      case 'insert':
        return model.insertBlock(doc, operation.afterId, operation.kind);
      case 'setKind':
        model.setKind(doc, operation.id, operation.kind);
        return null;
      case 'mergeWithPrevious':
        model.mergeWithPrevious(doc, operation.id);
        return null;
      case 'mergeNext':
        model.mergeNext(doc, operation.id);
        return null;
      case 'move':
        model.moveBlock(doc, operation.id, operation.toIndex);
        return null;
    }
  }

  private setSlash(slash: SlashSession | null): void {
    if (slash === this.slash) return;
    this.slash = slash;
    this.slashDirty = true;
  }

  /** Re-derive the menu from the session and its block. Returns true when the menu changed. */
  private refreshSlash(): boolean {
    const { slash } = this;
    const text = slash ? (this.snapshots.get(slash.blockId)?.block.text ?? null) : null;
    let view = slash ? slashMenuView(slash, text) : null;
    // Another tab changed the query: the session's end may now be past it, so a command would delete other text.
    if (!this.slashDirty && this.slashMenu.open && view?.query !== this.slashMenu.query) view = null;
    // The block, its "/" or its query is gone: close.
    if (!view) this.slash = null;
    const next = view ?? CLOSED_SLASH_MENU;
    this.slashDirty = false;
    if (sameSlashMenuView(next, this.slashMenu)) return false;
    this.slashMenu = next;
    return true;
  }

  private readonly onBlocksChange = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    for (const event of events) {
      if (event.target === this.blocksMap) {
        // Blocks were added or removed.
        this.structureDirty = true;
      } else {
        const id = event.path[0];
        if (typeof id === 'string') this.dirtyBlocks.add(id);
        if (event.path.length === 1 && event.keys.has(model.FIELD_AFTER)) this.structureDirty = true;
      }
    }
  };

  private readonly onOrderChange = (): void => {
    this.structureDirty = true;
  };

  private readonly onAfterTransactions = (): void => {
    this.schedule();
  };

  private schedule(): void {
    if (this.batchDepth === 0 && !this.destroyed) this.refresh();
  }

  /** Bring the snapshots up to date with the document and notify on change. */
  private refresh(): void {
    const { canUndo, canRedo } = this.history;
    const historyChanged = canUndo !== this.editor.canUndo || canRedo !== this.editor.canRedo;
    if (
      !historyChanged &&
      !this.structureDirty &&
      !this.caretDirty &&
      !this.slashDirty &&
      !this.dragDirty &&
      this.dirtyBlocks.size === 0
    ) {
      return;
    }
    // A single edited block is read on its own; anything bigger is read in one pass.
    const readAll = this.structureDirty || this.dirtyBlocks.size > 1;
    const all = readAll ? new Map(model.getBlocks(this.doc).map((b) => [b.id, b])) : null;
    const ids = all ? [...all.keys()] : this.editor.blockIds;
    if (ids.length === 0 && this.loaded) {
      // Keep at least one block. Its transaction triggers another refresh.
      model.ensureRootBlock(this.doc);
      return;
    }

    // An edit in a joined block shows in the block it is joined to.
    const [editedId] = this.dirtyBlocks;
    const edited = all || editedId === undefined ? null : model.getShownBlock(this.doc, editedId);
    if (this.caret && !ids.includes(this.caret.id)) this.caret = null;
    // Removing a focused element fires no blur event.
    if (this.focusedId !== null && !ids.includes(this.focusedId)) this.focusedId = null;
    const next = new Map<BlockId, BlockSnapshot>();
    let changed = false;
    ids.forEach((id, index) => {
      const previous = this.snapshots.get(id);
      let block = previous?.block;
      if (!block || all || id === edited?.id) {
        const current = all ? all.get(id) : edited;
        if (!current) return;
        block = previous && sameBlock(previous.block, current) ? previous.block : current;
      }
      const caretRequest = this.caret?.id === id ? this.caret.request : null;
      const unchanged =
        previous?.block === block && previous.index === index && previous.caretRequest === caretRequest;
      next.set(id, unchanged ? previous : { block, index, caretRequest });
      if (!unchanged) changed = true;
    });
    if (next.size !== this.snapshots.size) changed = true;
    this.snapshots = next;

    if (!sameIds(ids, this.editor.blockIds)) {
      this.editor = { ...this.editor, blockIds: ids };
      changed = true;
    }
    if (historyChanged) {
      this.editor = { ...this.editor, canUndo, canRedo };
      changed = true;
    }
    if (this.refreshSlash()) changed = true;
    // The dragged or target block may be gone (another tab, undo): end the drag.
    const drag = reconcileDrag(ids, this.drag);
    if (this.dragDirty || drag !== this.drag) {
      this.drag = drag;
      changed = true;
    }
    this.dragDirty = false;
    this.dirtyBlocks.clear();
    this.structureDirty = false;
    this.caretDirty = false;
    if (changed) this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
