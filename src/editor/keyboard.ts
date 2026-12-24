/**
 * Keyboard rules from docs/ARCHITECTURE.md ("Editor behavior") as a pure
 * function. handleKey looks at the blocks, the focused block, the key and the
 * caret, and returns the document operations to run and where the caret goes
 * next. It returns null for keys the browser should handle.
 */
import { enterConvertsToParagraph, kindAfterSplit } from '../model';
import type { Block, BlockId, BlockKind } from '../model';
import type { CaretInfo } from './contracts';

/** The parts of a keyboard event the rules look at. A React KeyboardEvent fits. */
export interface KeyInput {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

export interface KeyState {
  /** All blocks in document order. */
  readonly blocks: readonly Block[];
  /** The block that received the key. */
  readonly blockId: BlockId;
}

/** A change to the document. Each one maps to an operation in src/model. */
export type EditorOperation =
  | { readonly type: 'setText'; readonly id: BlockId; readonly text: string; readonly caret: number }
  | { readonly type: 'split'; readonly id: BlockId; readonly offset: number; readonly selectionLength: number }
  | { readonly type: 'insert'; readonly afterId: BlockId | null; readonly kind: BlockKind }
  | { readonly type: 'setKind'; readonly id: BlockId; readonly kind: BlockKind }
  | { readonly type: 'mergeWithPrevious'; readonly id: BlockId }
  | { readonly type: 'mergeNext'; readonly id: BlockId }
  | { readonly type: 'move'; readonly id: BlockId; readonly toIndex: number };

/** Where the caret goes once the operations have run. */
export type CaretTarget =
  | { readonly type: 'block'; readonly id: BlockId; readonly offset: number }
  /** In the block created by a split or insert operation. */
  | { readonly type: 'created'; readonly offset: number };

export type KeyResult =
  | {
      readonly type: 'apply';
      readonly operations: readonly EditorOperation[];
      readonly caret: CaretTarget | null;
    }
  | { readonly type: 'undo' }
  | { readonly type: 'redo' };

interface Context {
  readonly block: Block;
  readonly index: number;
  readonly previous: Block | null;
  readonly next: Block | null;
  /** Selection start and end, clamped to the block text. */
  readonly start: number;
  readonly end: number;
}

function apply(operations: readonly EditorOperation[], caret: CaretTarget | null = null): KeyResult {
  return { type: 'apply', operations, caret };
}

function caretAt(id: BlockId, offset: number): CaretTarget {
  return { type: 'block', id, offset };
}

function clamp(value: number, min: number, max: number): number {
  return Number.isNaN(value) ? min : Math.max(min, Math.min(value, max));
}

function hasModifier(key: KeyInput): boolean {
  return key.shiftKey || key.altKey || key.ctrlKey || key.metaKey;
}

/** Ctrl/Cmd+Z undoes; Ctrl/Cmd+Shift+Z and Ctrl+Y redo. */
export function historyAction(key: KeyInput): 'undo' | 'redo' | null {
  if (key.altKey) return null;
  const letter = key.key.toLowerCase();
  if (letter === 'z' && (key.ctrlKey || key.metaKey)) return key.shiftKey ? 'redo' : 'undo';
  if (letter === 'y' && key.ctrlKey && !key.metaKey && !key.shiftKey) return 'redo';
  return null;
}

function enter(ctx: Context): KeyResult {
  const { block, start, end } = ctx;
  if (enterConvertsToParagraph(block)) {
    return apply([{ type: 'setKind', id: block.id, kind: { type: 'paragraph' } }], caretAt(block.id, 0));
  }
  // At offset 0, splitting would move all the text into a block of
  // kindAfterSplit (a heading's text would become a paragraph), so insert
  // an empty block before this one instead and leave the caret here.
  const rest = block.text.slice(0, start) + block.text.slice(end);
  if (start === 0 && rest.length > 0) {
    const operations: EditorOperation[] = [];
    if (end > start) operations.push({ type: 'setText', id: block.id, text: rest, caret: 0 });
    operations.push({ type: 'insert', afterId: ctx.previous?.id ?? null, kind: kindAfterSplit(block.type) });
    return apply(operations, caretAt(block.id, 0));
  }
  return apply(
    [{ type: 'split', id: block.id, offset: start, selectionLength: end - start }],
    { type: 'created', offset: 0 },
  );
}

function lineBreak(ctx: Context): KeyResult {
  const { block, start, end } = ctx;
  const text = `${block.text.slice(0, start)}\n${block.text.slice(end)}`;
  return apply([{ type: 'setText', id: block.id, text, caret: start + 1 }], caretAt(block.id, start + 1));
}

function backspace(ctx: Context): KeyResult | null {
  const { block, previous } = ctx;
  if (ctx.end > 0) return null;
  if (block.type !== 'paragraph') {
    return apply([{ type: 'setKind', id: block.id, kind: { type: 'paragraph' } }], caretAt(block.id, 0));
  }
  if (!previous) return null;
  return apply([{ type: 'mergeWithPrevious', id: block.id }], caretAt(previous.id, previous.text.length));
}

function forwardDelete(ctx: Context): KeyResult | null {
  const { block, next } = ctx;
  if (ctx.start !== ctx.end || ctx.start < block.text.length || !next) return null;
  return apply([{ type: 'mergeNext', id: block.id }], caretAt(block.id, block.text.length));
}

function moveBlock(ctx: Context, blockCount: number, delta: -1 | 1): KeyResult {
  const toIndex = ctx.index + delta;
  // At the edges the shortcut is still the editor's, so it is handled as a no-op.
  if (toIndex < 0 || toIndex >= blockCount) return apply([]);
  return apply([{ type: 'move', id: ctx.block.id, toIndex }], caretAt(ctx.block.id, ctx.start));
}

function toPrevious(ctx: Context): KeyResult | null {
  return ctx.previous ? apply([], caretAt(ctx.previous.id, ctx.previous.text.length)) : null;
}

function toNext(ctx: Context): KeyResult | null {
  return ctx.next ? apply([], caretAt(ctx.next.id, 0)) : null;
}

/**
 * Decide what a key does. Returns null when the editor leaves the key to the
 * browser; the caller must not prevent its default action then.
 */
export function handleKey(state: KeyState, key: KeyInput, caret: CaretInfo): KeyResult | null {
  const history = historyAction(key);
  if (history) return { type: history };

  const index = state.blocks.findIndex((b) => b.id === state.blockId);
  const block = state.blocks[index];
  if (!block) return null;
  const start = clamp(caret.offset, 0, block.text.length);
  const ctx: Context = {
    block,
    index,
    previous: state.blocks[index - 1] ?? null,
    next: state.blocks[index + 1] ?? null,
    start,
    end: clamp(start + caret.selectionLength, start, block.text.length),
  };
  const collapsed = ctx.start === ctx.end;
  const plain = !hasModifier(key);
  const blockMove = key.altKey && key.shiftKey && !key.ctrlKey && !key.metaKey;

  switch (key.key) {
    case 'Enter':
      if (key.altKey || key.ctrlKey || key.metaKey) return null;
      return key.shiftKey ? lineBreak(ctx) : enter(ctx);
    case 'Backspace':
      return backspace(ctx);
    case 'Delete':
      return forwardDelete(ctx);
    case 'ArrowUp':
      if (blockMove) return moveBlock(ctx, state.blocks.length, -1);
      return plain && collapsed && caret.onFirstLine ? toPrevious(ctx) : null;
    case 'ArrowDown':
      if (blockMove) return moveBlock(ctx, state.blocks.length, 1);
      return plain && collapsed && caret.onLastLine ? toNext(ctx) : null;
    case 'ArrowLeft':
      return plain && collapsed && ctx.start === 0 ? toPrevious(ctx) : null;
    case 'ArrowRight':
      return plain && collapsed && ctx.start === block.text.length ? toNext(ctx) : null;
    default:
      return null;
  }
}
