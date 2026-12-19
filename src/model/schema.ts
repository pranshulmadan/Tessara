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

/**
 * Give an empty document its first block: an empty paragraph with the fixed
 * id 'root'. Call it only after local storage has loaded. Because the id is
 * fixed, two tabs creating it at the same time end up with one block once
 * readers dedupe the order. Returns true when the block was created.
 *
 * Runs with INIT_ORIGIN, so it is not part of the local undo history.
 */
export function ensureRootBlock(doc: Y.Doc): boolean {
  if (getBlockIds(doc).length > 0) return false;
  doc.transact(() => {
    const map: BlockMap = new Y.Map<BlockMapValue>();
    getBlocksMap(doc).set(ROOT_BLOCK_ID, map);
    initBlockMap(map, { type: 'paragraph' }, '');
    const order = getOrder(doc);
    if (!order.toArray().includes(ROOT_BLOCK_ID)) order.push([ROOT_BLOCK_ID]);
  }, INIT_ORIGIN);
  return true;
}
