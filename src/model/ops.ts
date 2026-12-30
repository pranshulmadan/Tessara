/**
 * Operations on a Tessara Y.Doc. Each one runs as a single transaction with
 * LOCAL_ORIGIN, so it is one step for the undo manager and one update for
 * sync. Operations on a block that is not in the document, or that is joined
 * to another one, do nothing. Operations on a shown block cover its whole
 * chain (see readChains).
 *
 * Positions are indexes into the deduped block order (see getBlockIds).
 * Text offsets are UTF-16 code units.
 */
import * as Y from 'yjs';
import { chainLength, pointAfter, pointBefore, removeText } from './chain';
import {
  FIELD_AFTER,
  FIELD_CHECKED,
  FIELD_LEVEL,
  FIELD_TEXT,
  FIELD_TYPE,
  LOCAL_ORIGIN,
  getBlockMap,
  getBlockText,
  getBlocksMap,
  getOrder,
  initBlockMap,
  readChainText,
  readChains,
  readType,
  removeFromOrder,
} from './schema';
import type { BlockMap, BlockMapValue, Chains } from './schema';
import { diffText, snapOffsetBackward, snapOffsetForward } from './text-diff';
import type { Block, BlockId, BlockKind } from './types';

/** Creates ids for new blocks. Must not return 'root', 'root-2' and so on, or an id already in use. */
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
  // A link to a deleted block must not lead to a new one.
  const linked = new Set([...blocks.keys()].map((id) => getBlockMap(doc, id)?.get(FIELD_AFTER)));
  // A collision is practically impossible with random ids; retry anyway so a
  // bad injected generator can't overwrite an existing block.
  for (let attempt = 0; attempt < 16; attempt++) {
    const id = generate();
    if (!blocks.has(id) && !order.includes(id) && !linked.has(id)) return id;
  }
  throw new Error('Could not generate an unused block id');
}

/** The Y.Text of block `id` itself, created empty if it is missing. Call inside a transaction. */
function ownText(doc: Y.Doc, id: BlockId): Y.Text {
  const existing = getBlockText(doc, id);
  if (existing) return existing;
  const text = new Y.Text();
  getBlockMap(doc, id)?.set(FIELD_TEXT, text);
  return text;
}

/** The map of block `id` when it is shown. It holds the kind of its whole chain. */
function getShownMap(doc: Y.Doc, id: BlockId): BlockMap | undefined {
  return readChains(doc).has(id) ? getBlockMap(doc, id) : undefined;
}

function setIfChanged(map: BlockMap, key: string, value: BlockMapValue): void {
  if (map.get(key) !== value) map.set(key, value);
}

function deleteIfPresent(map: BlockMap, key: string): void {
  if (map.has(key)) map.delete(key);
}

/**
 * Give shown blocks without an order entry one, so blocks can be placed next
 * to them. Readers show them last, which is where the entry goes. Call inside
 * a transaction.
 */
function completeOrder(doc: Y.Doc, chains: Chains): void {
  const entries = new Set(getOrder(doc).toArray());
  const missing = [...chains.keys()].filter((id) => !entries.has(id));
  if (missing.length > 0) getOrder(doc).push(missing);
}

/**
 * The raw order index for a block that comes right after shown block `id`:
 * behind the entries of the `linked` blocks that follow it, so these stay next
 * to it.
 */
function rawIndexAfter(doc: Y.Doc, chains: Chains, id: BlockId, linked: readonly BlockId[]): number {
  const entries = getOrder(doc).toArray();
  const own = new Set(linked);
  let at = entries.indexOf(id) + 1;
  for (let i = at; i < entries.length; i++) {
    const entry = entries[i];
    if (entry === undefined || chains.has(entry)) break;
    if (own.has(entry)) at = i + 1;
  }
  return at;
}

/** Create a block map and put `id` into the order at raw index `at`. Call inside a transaction. */
function createBlock(doc: Y.Doc, id: BlockId, at: number, kind: BlockKind, text: string): void {
  const map: BlockMap = new Y.Map<BlockMapValue>();
  getBlocksMap(doc).set(id, map);
  initBlockMap(map, kind, text);
  getOrder(doc).insert(at, [id]);
}

/** The id of the shown block at `delta` positions from `id`, or null. */
function neighbor(chains: Chains, id: BlockId, delta: -1 | 1): BlockId | null {
  const ids = [...chains.keys()];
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
    let at = 0;
    if (afterId !== null) {
      const chains = readChains(doc);
      completeOrder(doc, chains);
      const chain = chains.get(afterId);
      at = chain ? rawIndexAfter(doc, chains, afterId, chain) : getOrder(doc).length;
    }
    const id = newId(doc, options);
    createBlock(doc, id, at, kind, text);
    return id;
  }, LOCAL_ORIGIN);
}

/**
 * Delete block `id` and the blocks joined to it: their maps and every
 * occurrence in the order. Returns true when it existed.
 */
export function deleteBlock(doc: Y.Doc, id: BlockId): boolean {
  if (!getBlockMap(doc, id) && !getOrder(doc).toArray().includes(id)) return false;
  const chains = readChains(doc);
  // Not when it is joined to another block. An id that is left over without a map or an entry is cleaned up.
  const chain = chains.get(id) ?? [id];
  if (!chains.has(id) && [...chains.values()].some((other) => other.includes(id))) return false;
  doc.transact(() => {
    removeFromOrder(getOrder(doc), ...chain);
    for (const member of chain) getBlocksMap(doc).delete(member);
  }, LOCAL_ORIGIN);
  return true;
}

/**
 * Set block `id`'s text, applied as a minimal diff. `caret` is the caret
 * offset after the edit; it places insertions and deletions exactly next to
 * repeated characters. Returns true when the text changed.
 *
 * In a chain, text typed where two blocks were joined goes to the end of the
 * first one. Text that replaces other text goes where that began.
 */
export function setText(doc: Y.Doc, id: BlockId, text: string, caret?: number): boolean {
  const chain = readChains(doc).get(id);
  if (!chain) return false;
  const change = diffText(readChainText(doc, chain), text, caret);
  if (!change) return false;
  doc.transact(() => {
    const { index, deleteCount, insert } = change;
    const at = deleteCount > 0 ? pointAfter(doc, chain, index) : pointBefore(doc, chain, index);
    removeText(doc, chain, index, deleteCount);
    if (insert.length > 0) ownText(doc, at.id).insert(at.offset, insert);
  }, LOCAL_ORIGIN);
  return true;
}

/**
 * Convert block `id` to `kind`, keeping its text. A block that becomes a
 * to-do starts unchecked, unless it already was a to-do. Fields that don't
 * belong to the new type are removed. Returns true when the block exists.
 */
export function setKind(doc: Y.Doc, id: BlockId, kind: BlockKind): boolean {
  const map = getShownMap(doc, id);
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
  const map = getShownMap(doc, id);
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
 *
 * In a chain, only text from the block that holds `offset` is copied. The
 * blocks behind it are linked to the new block instead, so what another doc
 * types in them meanwhile is kept.
 */
export function splitBlock(
  doc: Y.Doc,
  id: BlockId,
  offset: number,
  selectionLength: number,
  options: OpOptions = {},
): BlockId | null {
  const chains = readChains(doc);
  const chain = chains.get(id);
  const map = getBlockMap(doc, id);
  if (!chain || !map) return null;
  return doc.transact(() => {
    const newBlockId = newId(doc, options);
    const current = readChainText(doc, chain);
    const start = snapOffsetBackward(current, offset);
    const length = Number.isNaN(selectionLength) ? 0 : Math.max(0, selectionLength);
    const end = snapOffsetForward(current, start + length);

    const at = pointBefore(doc, chain, start);
    const own = getBlockText(doc, at.id)?.toJSON() ?? '';
    const tail = own.slice(at.offset + end - start);
    removeText(doc, chain, start, Math.max(end - start, own.length - at.offset));

    const splitAt = chain.indexOf(at.id) + 1;
    completeOrder(doc, chains);
    const index = rawIndexAfter(doc, chains, id, chain.slice(0, splitAt));
    createBlock(doc, newBlockId, index, kindAfterSplit(readType(map)), tail);
    const rest = chain.slice(splitAt);
    const entries = new Set(getOrder(doc).toArray());
    getOrder(doc).insert(
      index + 1,
      rest.filter((linkedId) => !entries.has(linkedId)),
    );
    // An ignored link to one of the blocks that now leave this chain would count again.
    if (rest.some((linkedId) => linkedId === map.get(FIELD_AFTER))) map.delete(FIELD_AFTER);
    let previousId = newBlockId;
    for (const linkedId of rest) {
      const linked = getBlockMap(doc, linkedId);
      if (linked) setIfChanged(linked, FIELD_AFTER, previousId);
      previousId = linkedId;
    }
    return newBlockId;
  }, LOCAL_ORIGIN);
}

/**
 * Merge block `id` into the previous block (Backspace at the start), which
 * keeps its type. Nothing is copied or deleted: block `id` is linked behind
 * the last block of the previous one's chain, so docs that do the same at
 * once agree, and edits to its text meanwhile are kept. Returns the previous
 * block's id and the caret offset at the join, or null when `id` is the first
 * block or not in the document.
 */
export function mergeWithPrevious(doc: Y.Doc, id: BlockId): MergeResult | null {
  const chains = readChains(doc);
  const targetId = neighbor(chains, id, -1);
  const target = targetId === null ? undefined : chains.get(targetId);
  const lastId = target?.at(-1);
  const map = getBlockMap(doc, id);
  if (targetId === null || !target || lastId === undefined || !map) return null;
  const caretOffset = chainLength(doc, target);
  doc.transact(() => {
    map.set(FIELD_AFTER, lastId);
  }, LOCAL_ORIGIN);
  return { targetId, caretOffset };
}

/**
 * Merge the next block into block `id` (Delete at the end). Block `id`
 * keeps its type. Returns `id` and the caret offset at the join, or null
 * when `id` is the last block or not in the document.
 */
export function mergeNext(doc: Y.Doc, id: BlockId): MergeResult | null {
  const nextId = neighbor(readChains(doc), id, 1);
  return nextId === null ? null : mergeWithPrevious(doc, nextId);
}

/**
 * Move block `id` so that it ends up at `toIndex` in the deduped order
 * (clamped to the valid range). Only the order array changes; the block map
 * never moves, so concurrent text edits to the block survive. The entries of
 * the blocks joined to it move along, so one that is shown again appears next
 * to where its text was. Returns true when the order changed.
 */
export function moveBlock(doc: Y.Doc, id: BlockId, toIndex: number): boolean {
  const chains = readChains(doc);
  const chain = chains.get(id);
  if (!chain) return false;
  const ids = [...chains.keys()];
  const from = ids.indexOf(id);
  const requested = Number.isNaN(toIndex) ? from : Math.trunc(toIndex);
  const target = Math.max(0, Math.min(requested, ids.length - 1));
  const order = getOrder(doc);
  const members = new Set(chain);
  const entries = order.toArray().filter((x) => members.has(x));
  const complete = entries.length === chain.length && new Set(entries).size === chain.length;
  if (target === from && complete) return false;
  doc.transact(() => {
    completeOrder(doc, chains);
    removeFromOrder(order, ...chain);
    const rest = ids.filter((x) => x !== id);
    const before = rest[target];
    const at = before === undefined ? order.length : order.toArray().indexOf(before);
    order.insert(at, [...chain]);
  }, LOCAL_ORIGIN);
  return true;
}
