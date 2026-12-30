/**
 * Y.Doc layout for a Tessara document (see docs/ARCHITECTURE.md, "Document
 * model", and docs/DECISIONS.md D-002 and D-011):
 *
 *   "blocks": Y.Map<Y.Map>     keyed by BlockId; each block map holds
 *                              type, text (Y.Text), level (headings),
 *                              checked (to-dos) and after (the id of the
 *                              block it is joined to)
 *   "order":  Y.Array<string>  BlockIds in document order
 *
 * Readers dedupe `order` (first occurrence wins) and skip ids that have no
 * block map, because concurrent moves and deletes can leave both behind.
 * They show a block and all blocks joined to it as one (see readChains).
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
/** Set when a block is joined to another: the id of the block whose text it continues. */
export const FIELD_AFTER = 'after';

/** Values stored in a block map: type and after (strings), text, level and checked. */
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
  return asBlockMap(getBlocksMap(doc).get(id));
}

function asBlockMap(value: unknown): BlockMap | undefined {
  return value instanceof Y.Map ? (value as BlockMap) : undefined;
}

/** The Y.Text of a block map, or undefined when it is missing. */
export function getText(map: BlockMap): Y.Text | undefined {
  const value = map.get(FIELD_TEXT);
  return value instanceof Y.Text ? value : undefined;
}

/** The Y.Text of block `id` itself, without the blocks joined to it. Undefined when the block or its text is missing. */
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

/** A read-only snapshot of a block map. Only the fields of its type are present. `text` defaults to its own text. */
export function readBlock(id: BlockId, map: BlockMap, text = getText(map)?.toJSON() ?? ''): Block {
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

/** The id a block map is linked to, or undefined. */
function readAfter(map: BlockMap): BlockId | undefined {
  const value = map.get(FIELD_AFTER);
  return typeof value === 'string' ? value : undefined;
}

/**
 * The blocks to read, each with the id it is linked to: those in the order,
 * deduped (first occurrence wins), then linked ones without an order entry, by
 * id, so their text always shows.
 */
function readStored(doc: Y.Doc): Map<BlockId, BlockId | undefined> {
  const blocks = getBlocksMap(doc);
  const stored = new Map<BlockId, BlockId | undefined>();
  for (const id of getOrder(doc).toArray()) {
    const map = stored.has(id) ? undefined : asBlockMap(blocks.get(id));
    if (map) stored.set(id, readAfter(map));
  }
  const rest: [BlockId, BlockId][] = [];
  blocks.forEach((value, id) => {
    const map = stored.has(id) ? undefined : asBlockMap(value);
    const target = map && readAfter(map);
    if (target !== undefined) rest.push([id, target]);
  });
  rest.sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [id, target] of rest) stored.set(id, target);
  return stored;
}

/** Ignore one link of every circle, that of the lowest id: every doc picks the same one. */
function breakCircles(links: Map<BlockId, BlockId>): void {
  /** The block from which each block was first reached. */
  const reachedFrom = new Map<BlockId, BlockId>();
  for (const start of [...links.keys()]) {
    let id: BlockId | undefined = start;
    while (id !== undefined && !reachedFrom.has(id)) {
      reachedFrom.set(id, start);
      id = links.get(id);
    }
    if (id === undefined || reachedFrom.get(id) !== start) continue;
    let lowest = id;
    for (let next = links.get(id); next !== undefined && next !== id; next = links.get(next)) {
      if (next < lowest) lowest = next;
    }
    links.delete(lowest);
  }
}

/** Block `head` and all blocks linked behind it, depth first. */
function collectChain(head: BlockId, followers: ReadonlyMap<BlockId, readonly BlockId[]>): BlockId[] {
  const chain: BlockId[] = [];
  const stack = [head];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    chain.push(id);
    stack.push(...(followers.get(id) ?? []).toReversed());
  }
  return chain;
}

/** Each shown block's id with its chain (see readChains). */
export type Chains = ReadonlyMap<BlockId, readonly BlockId[]>;

/**
 * The shown blocks in document order, each with its chain: the block itself
 * and the blocks joined to it, in reading order. Every stored block is in
 * exactly one chain, whatever links concurrent edits leave behind:
 *
 * - A link to a missing block or to itself is ignored, so the block shows.
 * - In a circle, one link is ignored (see breakCircles).
 * - Blocks linked to the same block follow it in document order.
 */
export function readChains(doc: Y.Doc): Chains {
  const stored = readStored(doc);
  const links = new Map<BlockId, BlockId>();
  for (const [id, target] of stored) {
    if (target !== undefined && target !== id && stored.has(target)) links.set(id, target);
  }
  breakCircles(links);

  const followers = new Map<BlockId, BlockId[]>();
  for (const id of stored.keys()) {
    const target = links.get(id);
    if (target === undefined) continue;
    const siblings = followers.get(target);
    if (siblings) siblings.push(id);
    else followers.set(target, [id]);
  }
  const chains = new Map<BlockId, readonly BlockId[]>();
  for (const id of stored.keys()) {
    if (!links.has(id)) chains.set(id, followers.has(id) ? collectChain(id, followers) : [id]);
  }
  return chains;
}

/** The text of a chain. */
export function readChainText(doc: Y.Doc, chain: readonly BlockId[]): string {
  return chain.map((id) => getBlockText(doc, id)?.toJSON() ?? '').join('');
}

function readShownBlock(doc: Y.Doc, id: BlockId, chain: readonly BlockId[] | undefined): Block | null {
  const map = getBlockMap(doc, id);
  return map && chain ? readBlock(id, map, readChainText(doc, chain)) : null;
}

/** Ids of the shown blocks in document order. */
export function getBlockIds(doc: Y.Doc): BlockId[] {
  return [...readChains(doc).keys()];
}

/** A snapshot of block `id`, or null when it is not in the document or joined to another block. */
export function getBlock(doc: Y.Doc, id: BlockId): Block | null {
  return readShownBlock(doc, id, readChains(doc).get(id));
}

/** A snapshot of the shown block that block `id` is part of: itself, or the one it is joined to. */
export function getShownBlock(doc: Y.Doc, id: BlockId): Block | null {
  for (const [head, chain] of readChains(doc)) {
    if (chain.includes(id)) return readShownBlock(doc, head, chain);
  }
  return null;
}

/** Snapshots of all shown blocks in document order. */
export function getBlocks(doc: Y.Doc): Block[] {
  return [...readChains(doc)].flatMap(([id, chain]) => readShownBlock(doc, id, chain) ?? []);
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

/** Remove every occurrence of the given ids from the order array. */
export function removeFromOrder(order: OrderArray, ...ids: readonly BlockId[]): void {
  const removed = new Set(ids);
  const entries = order.toArray();
  for (let i = entries.length - 1; i >= 0; i--) {
    const id = entries[i];
    if (id !== undefined && removed.has(id)) order.delete(i, 1);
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
