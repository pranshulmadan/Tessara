/**
 * Operations on a Tessara Y.Doc. Each one runs as a single transaction with
 * LOCAL_ORIGIN, so it is one step for the undo manager and one update for
 * sync. Operations on a block that is not in the document do nothing.
 *
 * Positions are indexes into the deduped block order (see getBlockIds).
 * Text offsets are UTF-16 code units.
 */
import * as Y from 'yjs';
import {
  FIELD_CHECKED,
  FIELD_LEVEL,
  FIELD_TEXT,
  FIELD_TYPE,
  LOCAL_ORIGIN,
  getBlockIds,
  getBlockMap,
  getBlocksMap,
  getOrder,
  getText,
  initBlockMap,
  readType,
} from './schema';
import type { BlockMap, BlockMapValue } from './schema';
import { applyTextDiff, snapOffsetBackward, snapOffsetForward } from './text-diff';
import type { Block, BlockId, BlockKind } from './types';

/** Creates ids for new blocks. Must not return 'root' or an id already in use. */
export type IdGenerator = () => BlockId;

export interface OpOptions {
  /** Id generator for new blocks; defaults to randomBlockId. */
  readonly generateId?: IdGenerator;
}

/** Where the caret goes after a merge: `caretOffset` in block `targetId`. */
export interface MergeResult {
  readonly targetId: BlockId;
  readonly caretOffset: number;
}

/** A random 96-bit id as 24 hex characters. Works outside secure contexts too. */
export function randomBlockId(): BlockId {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let id = '';
  for (const byte of bytes) id += byte.toString(16).padStart(2, '0');
  return id;
}

function newId(doc: Y.Doc, options: OpOptions): BlockId {
  const generate = options.generateId ?? randomBlockId;
  const blocks = getBlocksMap(doc);
  const order = getOrder(doc).toArray();
  // A collision is practically impossible with random ids; retry anyway so a
  // bad injected generator can't overwrite an existing block.
  for (let attempt = 0; attempt < 16; attempt++) {
    const id = generate();
    if (!blocks.has(id) && !order.includes(id)) return id;
  }
  throw new Error('Could not generate an unused block id');
}

/** The Y.Text of a block map, created empty if it is missing. Call inside a transaction. */
function textOf(map: BlockMap): Y.Text {
  const existing = getText(map);
  if (existing) return existing;
  const text = new Y.Text();
  map.set(FIELD_TEXT, text);
  return text;
}

function setIfChanged(map: BlockMap, key: string, value: BlockMapValue): void {
  if (map.get(key) !== value) map.set(key, value);
}

function deleteIfPresent(map: BlockMap, key: string): void {
  if (map.has(key)) map.delete(key);
}

/** Index in the raw order array of the first occurrence of `id`, or -1. */
function rawIndexOf(order: Y.Array<string>, id: BlockId): number {
  return order.toArray().indexOf(id);
}

/** Remove every occurrence of `id` from the order array. */
function removeFromOrder(order: Y.Array<string>, id: BlockId): void {
  const ids = order.toArray();
  for (let i = ids.length - 1; i >= 0; i--) {
    if (ids[i] === id) order.delete(i, 1);
  }
}

/** Create a block map and put `id` into the order at raw index `at`. Call inside a transaction. */
function createBlock(doc: Y.Doc, id: BlockId, at: number, kind: BlockKind, text: string): void {
  const map: BlockMap = new Y.Map<BlockMapValue>();
  getBlocksMap(doc).set(id, map);
  initBlockMap(map, kind, text);
  getOrder(doc).insert(at, [id]);
}

/** The id of a live block at `delta` positions from `id` in the deduped order, or null. */
function neighbor(doc: Y.Doc, id: BlockId, delta: -1 | 1): BlockId | null {
  const ids = getBlockIds(doc);
  const index = ids.indexOf(id);
  if (index < 0) return null;
  return ids[index + delta] ?? null;
}

/**
 * The kind of the block created when a block of `type` is split (Enter):
 * to-do and bulleted continue the list (a new to-do starts unchecked);
 * headings and paragraphs continue with a paragraph.
 */
export function kindAfterSplit(type: Block['type']): BlockKind {
  if (type === 'todo') return { type: 'todo' };
  if (type === 'bulleted') return { type: 'bulleted' };
  return { type: 'paragraph' };
}

/**
 * True when Enter should turn the block into a paragraph instead of
 * splitting it: an empty to-do or bulleted block. This is the editor's
 * decision (splitBlock never converts); the editor calls setKind with
 * { type: 'paragraph' } when this returns true.
 */
export function enterConvertsToParagraph(block: Block): boolean {
  return block.text.length === 0 && (block.type === 'todo' || block.type === 'bulleted');
}

/**
 * Insert a new block of `kind` after block `afterId`, or at the start of the
 * document when `afterId` is null. If `afterId` is not in the document the
 * block is appended at the end. Returns the new block's id.
 */
export function insertBlock(
  doc: Y.Doc,
  afterId: BlockId | null,
  kind: BlockKind,
  text = '',
  options: OpOptions = {},
): BlockId {
  return doc.transact(() => {
    const order = getOrder(doc);
    let at = 0;
    if (afterId !== null) {
      const index = getBlockIds(doc).includes(afterId) ? rawIndexOf(order, afterId) : -1;
      at = index < 0 ? order.length : index + 1;
    }
    const id = newId(doc, options);
    createBlock(doc, id, at, kind, text);
    return id;
  }, LOCAL_ORIGIN);
}

/** Delete block `id`: its map and every occurrence in the order. Returns true when it existed. */
export function deleteBlock(doc: Y.Doc, id: BlockId): boolean {
  if (!getBlockMap(doc, id) && !getOrder(doc).toArray().includes(id)) return false;
  doc.transact(() => {
    removeFromOrder(getOrder(doc), id);
    getBlocksMap(doc).delete(id);
  }, LOCAL_ORIGIN);
  return true;
}

/**
 * Set block `id`'s text, applied as a minimal diff. `caret` is the caret
 * offset after the edit; it places insertions and deletions exactly next to
 * repeated characters. Returns true when the text changed.
 */
export function setText(doc: Y.Doc, id: BlockId, text: string, caret?: number): boolean {
  const map = getBlockMap(doc, id);
  if (!map) return false;
  return doc.transact(() => applyTextDiff(textOf(map), text, caret), LOCAL_ORIGIN);
}

/**
 * Convert block `id` to `kind`, keeping its text. A block that becomes a
 * to-do starts unchecked, unless it already was a to-do. Fields that don't
 * belong to the new type are removed. Returns true when the block exists.
 */
export function setKind(doc: Y.Doc, id: BlockId, kind: BlockKind): boolean {
  const map = getBlockMap(doc, id);
  if (!map) return false;
  doc.transact(() => {
    const wasTodo = readType(map) === 'todo';
    setIfChanged(map, FIELD_TYPE, kind.type);
    if (kind.type === 'heading') setIfChanged(map, FIELD_LEVEL, kind.level);
    else deleteIfPresent(map, FIELD_LEVEL);
    if (kind.type === 'todo') {
      if (!wasTodo || typeof map.get(FIELD_CHECKED) !== 'boolean') map.set(FIELD_CHECKED, false);
    } else {
      deleteIfPresent(map, FIELD_CHECKED);
    }
  }, LOCAL_ORIGIN);
  return true;
}

/** Toggle a to-do's checkbox. Does nothing for other types. Returns true when it toggled. */
export function toggleChecked(doc: Y.Doc, id: BlockId): boolean {
  const map = getBlockMap(doc, id);
  if (!map || readType(map) !== 'todo') return false;
  doc.transact(() => {
    map.set(FIELD_CHECKED, map.get(FIELD_CHECKED) !== true);
  }, LOCAL_ORIGIN);
  return true;
}

/**
 * Split block `id` at `offset` (Enter). The selection
 * [offset, offset + selectionLength) is deleted first, then the text after
 * `offset` moves into a new block inserted right after this one. The new
 * block's kind follows kindAfterSplit. Returns the new block's id, or null
 * when the block is not in the document.
 *
 * splitBlock never converts the block itself: turning an empty to-do or
 * bulleted block into a paragraph on Enter is the editor's call (see
 * enterConvertsToParagraph).
 */
export function splitBlock(
  doc: Y.Doc,
  id: BlockId,
  offset: number,
  selectionLength: number,
  options: OpOptions = {},
): BlockId | null {
  const map = getBlockMap(doc, id);
  if (!map || !getBlockIds(doc).includes(id)) return null;
  return doc.transact(() => {
    const newBlockId = newId(doc, options);
    const ytext = textOf(map);
    const current = ytext.toJSON();
    const start = snapOffsetBackward(current, offset);
    const length = Number.isNaN(selectionLength) ? 0 : Math.max(0, selectionLength);
    const end = snapOffsetForward(current, start + length);
    const tail = current.slice(end);
    if (current.length > start) ytext.delete(start, current.length - start);

    const order = getOrder(doc);
    createBlock(doc, newBlockId, rawIndexOf(order, id) + 1, kindAfterSplit(readType(map)), tail);
    return newBlockId;
  }, LOCAL_ORIGIN);
}

/**
 * Merge block `id` into the previous block (Backspace at the start): its
 * text is appended to the previous block, which keeps its type, and block
 * `id` is deleted. Returns the previous block's id and the caret offset at
 * the join, or null when `id` is the first block or not in the document.
 */
export function mergeWithPrevious(doc: Y.Doc, id: BlockId): MergeResult | null {
  const previousId = neighbor(doc, id, -1);
  if (previousId === null) return null;
  const map = getBlockMap(doc, id);
  const previous = getBlockMap(doc, previousId);
  if (!map || !previous) return null;
  return doc.transact(() => {
    const target = textOf(previous);
    const caretOffset = target.length;
    const text = getText(map)?.toJSON() ?? '';
    if (text.length > 0) target.insert(caretOffset, text);
    removeFromOrder(getOrder(doc), id);
    getBlocksMap(doc).delete(id);
    return { targetId: previousId, caretOffset };
  }, LOCAL_ORIGIN);
}

/**
 * Merge the next block into block `id` (Delete at the end). Block `id`
 * keeps its type. Returns `id` and the caret offset at the join, or null
 * when `id` is the last block or not in the document.
 */
export function mergeNext(doc: Y.Doc, id: BlockId): MergeResult | null {
  const nextId = neighbor(doc, id, 1);
  return nextId === null ? null : mergeWithPrevious(doc, nextId);
}

/**
 * Move block `id` so that it ends up at `toIndex` in the deduped order
 * (clamped to the valid range). Only the order array changes; the block map
 * never moves, so concurrent text edits to the block survive. Returns true
 * when the order changed.
 */
export function moveBlock(doc: Y.Doc, id: BlockId, toIndex: number): boolean {
  const ids = getBlockIds(doc);
  const from = ids.indexOf(id);
  if (from < 0) return false;
  const requested = Number.isNaN(toIndex) ? from : Math.trunc(toIndex);
  const target = Math.max(0, Math.min(requested, ids.length - 1));
  const order = getOrder(doc);
  const copies = order.toArray().filter((x) => x === id).length;
  if (target === from && copies === 1) return false;
  doc.transact(() => {
    removeFromOrder(order, id);
    const rest = ids.filter((x) => x !== id);
    const before = rest[target];
    const at = before === undefined ? order.length : rawIndexOf(order, before);
    order.insert(at, [id]);
  }, LOCAL_ORIGIN);
  return true;
}
