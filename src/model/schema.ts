/**
 * Y.Doc layout for a Tessara document (see docs/ARCHITECTURE.md, "Document
 * model", and docs/DECISIONS.md D-002):
 *
 *   "blocks": Y.Map<Y.Map>     keyed by BlockId; each block map holds
 *                              type, text (Y.Text), level (headings) and
 *                              checked (to-dos)
 *   "order":  Y.Array<string>  BlockIds in document order
 *
 * Readers dedupe `order` (first occurrence wins) and skip ids that have no
 * block map, because concurrent moves and deletes can leave both behind.
 */
import * as Y from 'yjs';
import type { Block, BlockId, BlockKind, BlockType, HeadingLevel } from './types';

/**
 * Transaction origin for edits made in this tab. The undo manager tracks
 * only this origin, so undo never reverts another tab's edits.
 */
export const LOCAL_ORIGIN: unique symbol = Symbol('tessara.local');

/**
 * Transaction origin for creating the initial root block. It is deliberately
 * not LOCAL_ORIGIN, so the first undo can never remove the document's only
 * block.
 */
export const INIT_ORIGIN: unique symbol = Symbol('tessara.init');

/** Fixed id of the first block of a new document. */
export const ROOT_BLOCK_ID: BlockId = 'root';

/**
 * Client ids that write the first block (see firstBlocksUpdate). When a doc
 * already has its own 'root', written by an earlier version, Yjs keeps the
 * map with the highest client id and puts the order entry with the highest
 * one last. So that doc keeps its block, where it was.
 */
const FIRST_BLOCK_CLIENT = 0;
/** Above the 32-bit ids Yjs gives to docs. */
const FIRST_ORDER_CLIENT = 2 ** 32;

export const BLOCKS_KEY = 'blocks';
export const ORDER_KEY = 'order';

/** Keys inside a block map. */
export const FIELD_TYPE = 'type';
export const FIELD_TEXT = 'text';
export const FIELD_LEVEL = 'level';
export const FIELD_CHECKED = 'checked';

/** Values stored in a block map: type (string), text, level and checked. */
export type BlockMapValue = string | number | boolean | Y.Text;
export type BlockMap = Y.Map<BlockMapValue>;
export type BlocksMap = Y.Map<BlockMap>;
export type OrderArray = Y.Array<string>;

const BLOCK_TYPES: ReadonlySet<string> = new Set<BlockType>(['paragraph', 'heading', 'todo', 'bulleted']);

/** The map of all block maps, keyed by id. */
export function getBlocksMap(doc: Y.Doc): BlocksMap {
  return doc.getMap<BlockMap>(BLOCKS_KEY);
}

/** Block ids in document order, as stored (may contain duplicates and orphans). */
export function getOrder(doc: Y.Doc): OrderArray {
  return doc.getArray<string>(ORDER_KEY);
}

/** The block map for `id`, or undefined when there is none. */
export function getBlockMap(doc: Y.Doc, id: BlockId): BlockMap | undefined {
  const value: unknown = getBlocksMap(doc).get(id);
  return value instanceof Y.Map ? (value as BlockMap) : undefined;
}

/** The Y.Text of a block map, or undefined when it is missing. */
export function getText(map: BlockMap): Y.Text | undefined {
  const value = map.get(FIELD_TEXT);
  return value instanceof Y.Text ? value : undefined;
}

/** The Y.Text of block `id`, or undefined when the block or its text is missing. */
export function getBlockText(doc: Y.Doc, id: BlockId): Y.Text | undefined {
  const map = getBlockMap(doc, id);
  return map ? getText(map) : undefined;
}

/** The stored block type, falling back to 'paragraph' for unknown values. */
export function readType(map: BlockMap): BlockType {
  const value = map.get(FIELD_TYPE);
  return typeof value === 'string' && BLOCK_TYPES.has(value) ? (value as BlockType) : 'paragraph';
}

function readLevel(map: BlockMap): HeadingLevel {
  const value = map.get(FIELD_LEVEL);
  return value === 2 || value === 3 ? value : 1;
}

/** A read-only snapshot of a block map. Only the fields of its type are present. */
export function readBlock(id: BlockId, map: BlockMap): Block {
  const text = getText(map)?.toJSON() ?? '';
  let block: Block;
  switch (readType(map)) {
    case 'heading':
      block = { id, type: 'heading', level: readLevel(map), text };
      break;
    case 'todo':
      block = { id, type: 'todo', checked: map.get(FIELD_CHECKED) === true, text };
      break;
    case 'bulleted':
      block = { id, type: 'bulleted', text };
      break;
    case 'paragraph':
      block = { id, type: 'paragraph', text };
      break;
  }
  return Object.freeze(block);
}

/** Each block in document order with its map: deduped (first occurrence wins), orphans skipped. */
function orderedEntries(doc: Y.Doc): [BlockId, BlockMap][] {
  const seen = new Set<BlockId>();
  const entries: [BlockId, BlockMap][] = [];
  for (const id of getOrder(doc).toArray()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const map = getBlockMap(doc, id);
    if (map) entries.push([id, map]);
  }
  return entries;
}

/** Block ids in document order: deduped (first occurrence wins), orphans skipped. */
export function getBlockIds(doc: Y.Doc): BlockId[] {
  return orderedEntries(doc).map(([id]) => id);
}

/** A snapshot of block `id`, or null when it is not in the document. */
export function getBlock(doc: Y.Doc, id: BlockId): Block | null {
  if (!getOrder(doc).toArray().includes(id)) return null;
  const map = getBlockMap(doc, id);
  return map ? readBlock(id, map) : null;
}

/** Snapshots of all blocks in document order (deduped, orphans skipped). */
export function getBlocks(doc: Y.Doc): Block[] {
  return orderedEntries(doc).map(([id, map]) => readBlock(id, map));
}

/**
 * Write the fields of a new block into an empty, integrated block map.
 * Must run inside a transaction.
 */
export function initBlockMap(map: BlockMap, kind: BlockKind, text: string): void {
  map.set(FIELD_TYPE, kind.type);
  map.set(FIELD_TEXT, new Y.Text(text));
  if (kind.type === 'heading') map.set(FIELD_LEVEL, kind.level);
  if (kind.type === 'todo') map.set(FIELD_CHECKED, false);
}

/** Remove every occurrence of `id` from the order array. */
export function removeFromOrder(order: OrderArray, id: BlockId): void {
  const ids = order.toArray();
  for (let i = ids.length - 1; i >= 0; i--) {
    if (ids[i] === id) order.delete(i, 1);
  }
}

/** 'root', then 'root-2', 'root-3' and so on for the blocks that replace it. */
function firstBlockId(n: number): BlockId {
  return n === 1 ? ROOT_BLOCK_ID : `${ROOT_BLOCK_ID}-${String(n)}`;
}

/**
 * A Yjs update with the first `count` first blocks, each an empty paragraph.
 * It is the same in every doc, so docs that create a block before they meet
 * have the same one, and applying it again does nothing.
 *
 * Never change what this writes: docs with a different version of a block
 * would keep only one of them, and lose text typed in the other.
 */
function firstBlocksUpdate(count: number): Uint8Array {
  const doc = new Y.Doc();
  for (let n = 1; n <= count; n++) {
    const id = firstBlockId(n);
    const map: BlockMap = new Y.Map<BlockMapValue>();
    doc.clientID = FIRST_BLOCK_CLIENT;
    getBlocksMap(doc).set(id, map);
    map.set(FIELD_TYPE, 'paragraph');
    map.set(FIELD_TEXT, new Y.Text());
    doc.clientID = FIRST_ORDER_CLIENT;
    getOrder(doc).push([id]);
  }
  return Y.encodeStateAsUpdate(doc);
}

/**
 * Give an empty document its first block: an empty paragraph with the fixed
 * id 'root', or the next id when that one was deleted, as Yjs never brings a
 * deleted block back. Call it only after local storage has loaded. Docs that
 * do this at the same time get the same block, so text typed in each of them
 * is merged. Returns true when a block was created.
 *
 * Runs with INIT_ORIGIN, so it is not part of the local undo history.
 */
export function ensureRootBlock(doc: Y.Doc): boolean {
  if (getBlockIds(doc).length > 0) return false;
  doc.transact(() => {
    for (let n = 1; getBlockIds(doc).length === 0; n++) {
      removeFromOrder(getOrder(doc), firstBlockId(n));
      Y.applyUpdate(doc, firstBlocksUpdate(n));
      // A block deleted from a doc of an earlier version stays deleted, but its order entry is new.
      if (getBlockIds(doc).length === 0) removeFromOrder(getOrder(doc), firstBlockId(n));
    }
  }, INIT_ORIGIN);
  return true;
}
