/**
 * Framework-free editor state: the Y.Doc, a cached snapshot per block and the
 * caret request. React binds to it with useSyncExternalStore (src/editor/real).
 *
 * Snapshots keep their identity until their block, its position or its caret
 * request changes, so a block component re-renders only for its own changes.
 * Local and remote edits both arrive through Yjs observers.
 */
import * as Y from 'yjs';
import * as model from '../model';
import type { Block, BlockId, BlocksMap } from '../model';
import type { SyncStatus } from '../sync/types';
import type { CaretInfo, CaretRequest } from './contracts';
import { handleKey } from './keyboard';
import type { CaretTarget, EditorOperation, KeyInput } from './keyboard';

export interface EditorStoreOptions {
  /** The document to edit. A new one is created when omitted. */
  readonly doc?: Y.Doc;
  /**
   * Don't give an empty document its first block until markLoaded() is
   * called, e.g. while local storage is still loading. Defaults to false.
   */
  readonly waitForLoad?: boolean;
  readonly syncStatus?: SyncStatus;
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

function sameIds(a: readonly BlockId[], b: readonly BlockId[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export class EditorStore {
  readonly doc: Y.Doc;
  private readonly blocksMap: BlocksMap;
  private readonly listeners = new Set<() => void>();
  private snapshots = new Map<BlockId, BlockSnapshot>();
  private editor: EditorSnapshot;
  /** Only the latest caret request is kept, so a remounted block never replays an old one. */
  private caret: { readonly id: BlockId; readonly request: CaretRequest } | null = null;
  private caretSeq = 0;
  private focusedId: BlockId | null = null;
  private loaded: boolean;
  private destroyed = false;

  // What changed since the last refresh.
  private readonly dirtyBlocks = new Set<BlockId>();
  private orderDirty = true;
  private readAll = true;
  private caretDirty = false;
  private batchDepth = 0;

  constructor(options: EditorStoreOptions = {}) {
    this.doc = options.doc ?? new Y.Doc();
    this.blocksMap = model.getBlocksMap(this.doc);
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

  /** The block that has focus, or null. */
  getFocusedId(): BlockId | null {
    return this.focusedId;
  }

  // ---- Editing ----

  /** Apply the block's full new text; `caret` is the caret after the edit. */
  setText(id: BlockId, text: string, caret: CaretInfo): void {
    model.setText(this.doc, id, text, caret.offset);
  }

  toggleChecked(id: BlockId): void {
    model.toggleChecked(this.doc, id);
  }

  /**
   * Run the keyboard rules for a key pressed in block `id`. Returns true
   * when the editor handled the key; the caller then prevents its default.
   */
  handleKeyDown(id: BlockId, key: KeyInput, caret: CaretInfo): boolean {
    const result = handleKey({ blocks: this.getBlocks(), blockId: id }, key, caret);
    if (!result) return false;
    switch (result.type) {
      case 'undo':
        this.undo();
        break;
      case 'redo':
        this.redo();
        break;
      case 'apply':
        this.apply(result.operations, result.caret);
        break;
    }
    return true;
  }

  /** Undo the last local step. Not implemented yet: a no-op until the undo module is wired in. */
  undo = (): void => undefined;

  /** Redo the last undone step. A no-op until the undo module is wired in. */
  redo = (): void => undefined;

  /**
   * Put the caret at the end of the document, appending an empty paragraph
   * first unless the last block already is one.
   */
  focusEnd = (): void => {
    if (!this.loaded) return;
    const blocks = this.getBlocks();
    const last = blocks[blocks.length - 1];
    this.batch(() => {
      if (last?.type === 'paragraph' && last.text === '') {
        this.requestCaret(last.id, 0);
      } else {
        this.requestCaret(model.insertBlock(this.doc, last?.id ?? null, { type: 'paragraph' }), 0);
      }
    });
  };

  /** Ask block `id` to take focus with the caret at `offset`. */
  requestCaret(id: BlockId, offset: number): void {
    this.caret = { id, request: { offset, seq: ++this.caretSeq } };
    this.caretDirty = true;
    this.schedule();
  }

  focused(id: BlockId): void {
    this.focusedId = id;
  }

  blurred(id: BlockId): void {
    if (this.focusedId === id) this.focusedId = null;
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
    this.orderDirty = true;
    this.schedule();
  }

  /** Stop observing the document. Does not destroy it. */
  destroy(): void {
    this.destroyed = true;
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

  private apply(operations: readonly EditorOperation[], caret: CaretTarget | null): void {
    this.batch(() => {
      // One transaction per key: one update for sync and one undo step.
      const created =
        operations.length === 0
          ? null
          : this.doc.transact(() => {
              let id: BlockId | null = null;
              for (const operation of operations) id = this.run(operation) ?? id;
              return id;
            }, model.LOCAL_ORIGIN);
      if (caret?.type === 'block') this.requestCaret(caret.id, caret.offset);
      else if (caret?.type === 'created' && created !== null) this.requestCaret(created, caret.offset);
    });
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

  private readonly onBlocksChange = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    for (const event of events) {
      if (event.target === this.blocksMap) {
        // Blocks were added or removed; getBlockIds skips ids without a map.
        this.orderDirty = true;
        for (const id of event.keys.keys()) this.dirtyBlocks.add(id);
      } else {
        const id = event.path[0];
        if (typeof id === 'string') this.dirtyBlocks.add(id);
      }
    }
  };

  private readonly onOrderChange = (): void => {
    this.orderDirty = true;
  };

  private readonly onAfterTransactions = (): void => {
    this.schedule();
  };

  private schedule(): void {
    if (this.batchDepth === 0 && !this.destroyed) this.refresh();
  }

  /** Bring the snapshots up to date with the document and notify on change. */
  private refresh(): void {
    if (!this.readAll && !this.orderDirty && !this.caretDirty && this.dirtyBlocks.size === 0) return;
    const ids = this.orderDirty ? model.getBlockIds(this.doc) : this.editor.blockIds;
    if (ids.length === 0 && this.loaded) {
      // Keep at least one block. Its transaction triggers another refresh.
      model.ensureRootBlock(this.doc);
      return;
    }

    // A single edited block is read on its own; anything bigger is read in one pass.
    const readAll = this.readAll || this.dirtyBlocks.size > 1;
    const all = readAll ? new Map(model.getBlocks(this.doc).map((b) => [b.id, b])) : null;
    if (this.caret && !ids.includes(this.caret.id)) this.caret = null;
    const next = new Map<BlockId, BlockSnapshot>();
    let changed = false;
    ids.forEach((id, index) => {
      const previous = this.snapshots.get(id);
      let block = previous?.block;
      if (!block || all || this.dirtyBlocks.has(id)) {
        const current = all ? all.get(id) : model.getBlock(this.doc, id);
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
    this.dirtyBlocks.clear();
    this.orderDirty = false;
    this.readAll = false;
    this.caretDirty = false;
    if (changed) this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
