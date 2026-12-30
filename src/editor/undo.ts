/**
 * Undo history for one tab: a Y.UndoManager over the block map and the
 * order that tracks only LOCAL_ORIGIN, so edits from other tabs, storage
 * loads and the root block (INIT_ORIGIN) are never undone.
 *
 * Grouping is decided here rather than by the manager's clock: typing in
 * one block joins the current step while keystrokes are less than
 * `captureTimeout` apart and the caret isn't moved in between; every other
 * edit is a step of its own.
 *
 * Each step stores the caret before and after it in its stack item's
 * metadata, and the inverse step created by undo or redo inherits it. Carets
 * are kept as Yjs relative positions, so text another tab inserted earlier
 * in the block meanwhile doesn't shift them. The position is in the text of the
 * stored block, so it also stays right when that block is joined to another one
 * or shown again.
 */
import * as Y from 'yjs';
import {
  LOCAL_ORIGIN,
  chainLength,
  getBlockText,
  getBlocksMap,
  getOrder,
  pointAfter,
  pointBefore,
  readChains,
  shownPoint,
} from '../model';
import type { BlockId, Chains } from '../model';

/** A caret position in a block. */
export interface CaretPosition {
  readonly id: BlockId;
  readonly offset: number;
}

/** A caret as stored with a step: the block and offset at the time, and where that is in the stored text. */
interface StoredCaret extends CaretPosition {
  readonly position: Y.RelativePosition | null;
}

interface StepCarets {
  readonly before: StoredCaret | null;
  readonly after: StoredCaret | null;
}

export interface UndoHistoryOptions {
  /** Keystrokes closer together than this (ms) join one step. Defaults to 500. */
  readonly captureTimeout?: number;
  /** The clock for captureTimeout. Defaults to Date.now. */
  readonly now?: () => number;
}

export const DEFAULT_CAPTURE_TIMEOUT = 500;

type StackItem = Y.UndoManager['undoStack'][number];

interface StackItemEvent {
  readonly stackItem: StackItem;
}

const CARETS = Symbol('carets');

function caretsOf(item: StackItem): StepCarets | undefined {
  return item.meta.get(CARETS) as StepCarets | undefined;
}

/** True when `text` is `old` with something inserted at `offset`, and nothing else changed. */
function isInsertion(old: string, text: string, offset: number): boolean {
  return (
    text.length > old.length &&
    text.startsWith(old.slice(0, offset)) &&
    text.endsWith(old.slice(offset))
  );
}

function clampOffset(offset: number, length: number): number {
  return Number.isNaN(offset) ? 0 : Math.max(0, Math.min(offset, length));
}

export class UndoHistory {
  private readonly doc: Y.Doc;
  private readonly manager: Y.UndoManager;
  private readonly captureTimeout: number;
  private readonly now: () => number;
  /** The typing step the next keystroke may join. */
  private typing: {
    readonly id: BlockId;
    readonly time: number;
    readonly item: StackItem;
    /** Where it left the caret. */
    readonly caret: StoredCaret | null;
  } | null = null;
  /** While an edit runs: the stack item its transactions went into. */
  private recording: { item: StackItem | null; added: boolean } | null = null;

  constructor(doc: Y.Doc, options: UndoHistoryOptions = {}) {
    this.doc = doc;
    this.captureTimeout = options.captureTimeout ?? DEFAULT_CAPTURE_TIMEOUT;
    this.now = options.now ?? (() => Date.now());
    this.manager = new Y.UndoManager([getBlocksMap(doc), getOrder(doc)], {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
      // With an infinite timeout the manager merges a transaction into the
      // last step exactly when lastChange is set, which record() controls.
      captureTimeout: Number.POSITIVE_INFINITY,
    });
    this.manager.on('stack-item-added', this.onAdded);
    this.manager.on('stack-item-updated', this.onUpdated);
  }

  get canUndo(): boolean {
    return this.manager.canUndo();
  }

  get canRedo(): boolean {
    return this.manager.canRedo();
  }

  /**
   * Run a text edit in block `id`. It joins the previous step when that was
   * typing in the same block less than captureTimeout ago, and the caret is
   * still where that left it.
   */
  type(id: BlockId, before: CaretPosition, after: CaretPosition, fn: () => void): void {
    const now = this.now();
    const { typing } = this;
    const chains = readChains(this.doc);
    const left = this.resolve(typing?.caret ?? null, chains);
    const join =
      typing?.id === id &&
      now - typing.time < this.captureTimeout &&
      this.manager.undoStack.at(-1) === typing.item &&
      left?.id === id &&
      left.offset === before.offset;
    const { item } = this.record(join, before, fn, () => after, chains);
    // Like the browser's caret, it stays before text another tab adds there, also at the start.
    // Text edits don't change the chains.
    if (item) this.typing = { id, time: now, item, caret: this.store(after, chains, -1) };
  }

  /** Run `fn` as one step of its own. `after` gets fn's result and returns the caret after the step. */
  step<T>(before: CaretPosition | null, fn: () => T, after: (result: T) => CaretPosition | null): T {
    this.typing = null;
    return this.record(false, before, fn, after, readChains(this.doc)).result;
  }

  /**
   * Undo the last step. Returns the caret from before it, or null when
   * nothing was undone or the step has no caret.
   */
  undo(): CaretPosition | null {
    return this.resolve(this.pop('undo')?.before ?? null, readChains(this.doc));
  }

  /** Redo the last undone step. Returns the caret from after it, or null. */
  redo(): CaretPosition | null {
    return this.resolve(this.pop('redo')?.after ?? null, readChains(this.doc));
  }

  /** Stop recording and drop all steps. */
  destroy(): void {
    this.manager.off('stack-item-added', this.onAdded);
    this.manager.off('stack-item-updated', this.onUpdated);
    // Clearing lets Yjs garbage-collect the content the steps kept alive.
    this.manager.clear();
    this.manager.destroy();
  }

  /** `chains` are those before the step. */
  private record<T>(
    join: boolean,
    before: CaretPosition | null,
    fn: () => T,
    after: (result: T) => CaretPosition | null,
    chains: Chains,
  ): { readonly result: T; readonly item: StackItem | null } {
    // Any lastChange > 0 makes the manager merge (see the constructor).
    if (join) this.manager.lastChange = 1;
    else this.manager.stopCapturing();
    let start = this.store(before, chains);
    const beforeNext = this.store(before, chains, 0);
    const typedAt = this.insertionPoint(before, chains);
    const oldText = typedAt?.text.toJSON() ?? '';
    const recording: { item: StackItem | null; added: boolean } = { item: null, added: false };
    this.recording = recording;
    let result: T;
    try {
      result = fn();
    } finally {
      this.recording = null;
      // Edits outside record() never join a step.
      this.manager.stopCapturing();
    }
    const { item } = recording;
    if (item) {
      // Tie the caret to the text this step changed right after it: exact, whatever other tabs add next to it.
      const next = beforeNext?.position?.item;
      if (next && Y.getItem(this.doc.store, next).deleted) {
        start = beforeNext;
      } else if (start && typedAt && isInsertion(oldText, typedAt.text.toJSON(), typedAt.offset)) {
        const position = Y.createRelativePositionFromTypeIndex(typedAt.text, typedAt.offset, 0);
        start = { ...start, position };
      }
      const joined = recording.added ? undefined : caretsOf(item);
      const end = this.store(after(result), readChains(this.doc));
      const carets: StepCarets = { before: joined ? joined.before : start, after: end };
      item.meta.set(CARETS, carets);
    }
    return { result, item };
  }

  private pop(direction: 'undo' | 'redo'): StepCarets | undefined {
    this.typing = null;
    const item = direction === 'undo' ? this.manager.undo() : this.manager.redo();
    this.manager.stopCapturing();
    return item ? caretsOf(item) : undefined;
  }

  /** `assoc` 0 ties the caret to the character after it, -1 to the one before it (see Y.RelativePosition). */
  private store(caret: CaretPosition | null, chains: Chains, assoc?: 0 | -1): StoredCaret | null {
    if (!caret) return null;
    const { doc } = this;
    const chain = chains.get(caret.id);
    if (!chain) return { ...caret, position: null };
    const length = chainLength(doc, chain);
    const offset = clampOffset(caret.offset, length);
    // Tied to the character before the caret, so text another tab adds behind it doesn't push it.
    // At the start of a text there is only the one after it.
    const side = assoc ?? (offset === 0 && length > 0 ? 0 : -1);
    const point = side === 0 ? pointAfter(doc, chain, offset) : pointBefore(doc, chain, offset);
    const text = getBlockText(doc, point.id);
    const position = text ? Y.createRelativePositionFromTypeIndex(text, point.offset, side) : null;
    return { id: caret.id, offset, position };
  }

  /** The Y.Text, and the offset in it, that text typed at `caret` goes to. */
  private insertionPoint(
    caret: CaretPosition | null,
    chains: Chains,
  ): { readonly text: Y.Text; readonly offset: number } | null {
    const chain = caret ? chains.get(caret.id) : undefined;
    if (!caret || !chain) return null;
    const { id, offset } = pointBefore(this.doc, chain, clampOffset(caret.offset, Number.POSITIVE_INFINITY));
    const text = getBlockText(this.doc, id);
    return text ? { text, offset } : null;
  }

  /**
   * Where a stored caret is now, in the block that shows its text. Its old
   * block and offset when that text is gone.
   */
  private resolve(caret: StoredCaret | null, chains: Chains): CaretPosition | null {
    if (!caret) return null;
    const absolute = caret.position && Y.createAbsolutePositionFromRelativePosition(caret.position, this.doc);
    const shown = absolute && shownPoint(this.doc, chains, absolute.type, absolute.index);
    return shown ?? { id: caret.id, offset: caret.offset };
  }

  private readonly onAdded = ({ stackItem }: StackItemEvent): void => {
    const { manager } = this;
    if (manager.undoing || manager.redoing) {
      // The inverse of the step being undone or redone keeps its carets.
      const carets = manager.currStackItem ? caretsOf(manager.currStackItem) : undefined;
      if (carets) stackItem.meta.set(CARETS, carets);
      return;
    }
    this.track(stackItem, true);
  };

  private readonly onUpdated = ({ stackItem }: StackItemEvent): void => {
    this.track(stackItem, false);
  };

  private track(item: StackItem, added: boolean): void {
    const { recording } = this;
    if (recording) {
      recording.added = added || (recording.added && recording.item === item);
      recording.item = item;
    } else {
      // A local edit made outside record() (e.g. straight on the doc) is a step of its own.
      this.typing = null;
      this.manager.stopCapturing();
    }
  }
}
