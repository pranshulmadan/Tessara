import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  INIT_ORIGIN,
  LOCAL_ORIGIN,
  ROOT_BLOCK_ID,
  ensureRootBlock,
  getBlock,
  getBlockIds,
  getBlockMap,
  getBlockText,
  getBlocks,
  getBlocksMap,
  getOrder,
  getText,
  initBlockMap,
  readBlock,
} from './schema';
import type { BlockMap, BlockMapValue } from './schema';
import type { BlockKind } from './types';

afterEach(() => {
  vi.restoreAllMocks();
});

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

/** Write a block map directly, bypassing the ops. */
function putBlock(doc: Y.Doc, id: string, kind: BlockKind, text = ''): BlockMap {
  const map: BlockMap = new Y.Map<BlockMapValue>();
  doc.transact(() => {
    getBlocksMap(doc).set(id, map);
    initBlockMap(map, kind, text);
  });
  return map;
}

describe('origins', () => {
  it('are distinct symbols', () => {
    expect(typeof LOCAL_ORIGIN).toBe('symbol');
    expect(typeof INIT_ORIGIN).toBe('symbol');
    expect(LOCAL_ORIGIN).not.toBe(INIT_ORIGIN);
  });
});

describe('getBlocks', () => {
  it('returns an empty list for an empty document', () => {
    const doc = new Y.Doc();
    expect(getBlocks(doc)).toEqual([]);
    expect(getBlockIds(doc)).toEqual([]);
  });

  it('returns snapshots with exactly the fields of each type', () => {
    const doc = new Y.Doc();
    putBlock(doc, 'p', { type: 'paragraph' }, 'para');
    putBlock(doc, 'h', { type: 'heading', level: 2 }, 'head');
    putBlock(doc, 't', { type: 'todo' }, 'task');
    putBlock(doc, 'b', { type: 'bulleted' }, 'item');
    getOrder(doc).push(['p', 'h', 't', 'b']);

    const blocks = getBlocks(doc);
    expect(blocks).toStrictEqual([
      { id: 'p', type: 'paragraph', text: 'para' },
      { id: 'h', type: 'heading', level: 2, text: 'head' },
      { id: 't', type: 'todo', checked: false, text: 'task' },
      { id: 'b', type: 'bulleted', text: 'item' },
    ]);
    expect(Object.keys(blocks[0] ?? {}).sort()).toEqual(['id', 'text', 'type']);
    expect(Object.keys(blocks[1] ?? {}).sort()).toEqual(['id', 'level', 'text', 'type']);
    expect(Object.keys(blocks[2] ?? {}).sort()).toEqual(['checked', 'id', 'text', 'type']);
    expect(Object.keys(blocks[3] ?? {}).sort()).toEqual(['id', 'text', 'type']);
  });

  it('returns frozen snapshots', () => {
    const doc = new Y.Doc();
    putBlock(doc, 'p', { type: 'paragraph' }, 'x');
    getOrder(doc).push(['p']);
    expect(Object.isFrozen(getBlocks(doc)[0])).toBe(true);
  });

  it('does not leak stale fields of another type', () => {
    const doc = new Y.Doc();
    const map = putBlock(doc, 'p', { type: 'paragraph' }, 'x');
    map.set('level', 3);
    map.set('checked', true);
    getOrder(doc).push(['p']);
    expect(getBlocks(doc)).toStrictEqual([{ id: 'p', type: 'paragraph', text: 'x' }]);
  });

  it('keeps only the first occurrence of a duplicated id', () => {
    const doc = new Y.Doc();
    putBlock(doc, 'a', { type: 'paragraph' }, 'A');
    putBlock(doc, 'b', { type: 'paragraph' }, 'B');
    getOrder(doc).push(['a', 'b', 'a', 'b', 'a']);
    expect(getBlockIds(doc)).toEqual(['a', 'b']);
    expect(getBlocks(doc).map((b) => b.text)).toEqual(['A', 'B']);
  });

  it('skips ids that have no block map', () => {
    const doc = new Y.Doc();
    putBlock(doc, 'a', { type: 'paragraph' }, 'A');
    getOrder(doc).push(['ghost', 'a', 'ghost2']);
    expect(getBlockIds(doc)).toEqual(['a']);
  });

  it('ignores block maps that are not in the order', () => {
    const doc = new Y.Doc();
    putBlock(doc, 'a', { type: 'paragraph' }, 'A');
    putBlock(doc, 'orphan', { type: 'paragraph' }, 'O');
    getOrder(doc).push(['a']);
    expect(getBlockIds(doc)).toEqual(['a']);
    expect(getBlock(doc, 'orphan')).toBeNull();
  });

  it('skips entries of the blocks map that are not maps', () => {
    const doc = new Y.Doc();
    (getBlocksMap(doc) as unknown as Y.Map<unknown>).set('bad', 'not a map');
    getOrder(doc).push(['bad']);
    expect(getBlocks(doc)).toEqual([]);
    expect(getBlockMap(doc, 'bad')).toBeUndefined();
  });

  it('falls back to safe values for malformed block maps', () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      const unknownType: BlockMap = new Y.Map<BlockMapValue>();
      getBlocksMap(doc).set('u', unknownType);
      unknownType.set('type', 'table');
      const badHeading: BlockMap = new Y.Map<BlockMapValue>();
      getBlocksMap(doc).set('h', badHeading);
      badHeading.set('type', 'heading');
      badHeading.set('level', 7);
      badHeading.set('text', 'plain string');
      const badTodo: BlockMap = new Y.Map<BlockMapValue>();
      getBlocksMap(doc).set('t', badTodo);
      badTodo.set('type', 'todo');
      badTodo.set('checked', 'yes');
      const numericType: BlockMap = new Y.Map<BlockMapValue>();
      getBlocksMap(doc).set('n', numericType);
      numericType.set('type', 5);
      getOrder(doc).push(['u', 'h', 't', 'n']);
    });
    expect(getBlocks(doc)).toStrictEqual([
      { id: 'u', type: 'paragraph', text: '' },
      { id: 'h', type: 'heading', level: 1, text: '' },
      { id: 't', type: 'todo', checked: false, text: '' },
      { id: 'n', type: 'paragraph', text: '' },
    ]);
  });

  it('reads heading levels 1 to 3 and the checked flag', () => {
    const doc = new Y.Doc();
    for (const level of [1, 2, 3] as const) putBlock(doc, `h${String(level)}`, { type: 'heading', level });
    const done = putBlock(doc, 't', { type: 'todo' });
    done.set('checked', true);
    getOrder(doc).push(['h1', 'h2', 'h3', 't']);
    expect(getBlocks(doc)).toStrictEqual([
      { id: 'h1', type: 'heading', level: 1, text: '' },
      { id: 'h2', type: 'heading', level: 2, text: '' },
      { id: 'h3', type: 'heading', level: 3, text: '' },
      { id: 't', type: 'todo', checked: true, text: '' },
    ]);
  });

  it('preserves newlines and surrogate pairs in text', () => {
    const doc = new Y.Doc();
    putBlock(doc, 'a', { type: 'paragraph' }, 'line 1\nline 2 \u{1F600}');
    getOrder(doc).push(['a']);
    expect(getBlocks(doc)[0]?.text).toBe('line 1\nline 2 \u{1F600}');
  });
});

describe('accessors', () => {
  it('return the block map, its text and a single snapshot', () => {
    const doc = new Y.Doc();
    const map = putBlock(doc, 'a', { type: 'todo' }, 'hi');
    getOrder(doc).push(['a']);
    expect(getBlockMap(doc, 'a')).toBe(map);
    expect(getBlockText(doc, 'a')?.toJSON()).toBe('hi');
    expect(getText(map)).toBe(getBlockText(doc, 'a'));
    expect(getBlock(doc, 'a')).toStrictEqual({ id: 'a', type: 'todo', checked: false, text: 'hi' });
    expect(readBlock('a', map)).toStrictEqual(getBlock(doc, 'a'));
  });

  it('return undefined or null for missing blocks', () => {
    const doc = new Y.Doc();
    getOrder(doc).push(['ghost']);
    expect(getBlockMap(doc, 'ghost')).toBeUndefined();
    expect(getBlockText(doc, 'ghost')).toBeUndefined();
    expect(getBlock(doc, 'ghost')).toBeNull();
  });
});

describe('ensureRootBlock', () => {
  it('creates one empty paragraph with the id root', () => {
    const doc = new Y.Doc();
    expect(ensureRootBlock(doc)).toBe(true);
    expect(getBlocks(doc)).toStrictEqual([{ id: ROOT_BLOCK_ID, type: 'paragraph', text: '' }]);
    expect(ROOT_BLOCK_ID).toBe('root');
  });

  it('does nothing when the document already has blocks', () => {
    const doc = new Y.Doc();
    putBlock(doc, 'a', { type: 'paragraph' }, 'A');
    getOrder(doc).push(['a']);
    expect(ensureRootBlock(doc)).toBe(false);
    expect(getBlockIds(doc)).toEqual(['a']);
  });

  it('is idempotent', () => {
    const doc = new Y.Doc();
    ensureRootBlock(doc);
    expect(ensureRootBlock(doc)).toBe(false);
    expect(getOrder(doc).toArray()).toEqual(['root']);
  });

  it('runs as one transaction with INIT_ORIGIN', () => {
    const doc = new Y.Doc();
    // The first access of a shared type runs its own empty transaction.
    getBlocks(doc);
    const origins: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => origins.push(tr.origin));
    ensureRootBlock(doc);
    expect(origins).toEqual([INIT_ORIGIN]);
  });

  it('treats a document with only orphans as empty', () => {
    const doc = new Y.Doc();
    putBlock(doc, 'orphan', { type: 'paragraph' }, 'O');
    getOrder(doc).push(['ghost']);
    expect(ensureRootBlock(doc)).toBe(true);
    expect(getBlockIds(doc)).toEqual(['root']);
  });

  it('recreates the root map without duplicating its order entry', () => {
    const doc = new Y.Doc();
    getOrder(doc).push(['root']);
    expect(ensureRootBlock(doc)).toBe(true);
    expect(getOrder(doc).toArray()).toEqual(['root']);
    expect(getBlocks(doc)).toStrictEqual([{ id: 'root', type: 'paragraph', text: '' }]);
  });

  it.each([1, 123_456, 2 ** 32 - 1])('writes exactly these bytes, also with client id %i', (clientId) => {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    ensureRootBlock(doc);
    // Never change these: text typed in a document with other bytes could be lost when it syncs.
    expect(toBase64(Y.encodeStateAsUpdate(doc))).toBe('AgGAgICAEAAIAQVvcmRlcgF3BHJvb3QDAAAnAQZibG9ja3MEcm9vdAEoAAAABHR5cGUBdwlwYXJhZ3JhcGgnAAAABHRleHQCAA==');
    // The same for the block that replaces a deleted one.
    getBlocksMap(doc).delete('root');
    const before = Y.encodeStateVector(doc);
    ensureRootBlock(doc);
    expect(toBase64(Y.encodeStateAsUpdate(doc, before))).toBe('AgGAgICAEAGIgICAgBAAAXcGcm9vdC0yAwADJwEGYmxvY2tzBnJvb3QtMgEoAAADBHR5cGUBdwlwYXJhZ3JhcGgnAAADBHRleHQCAoCAgIAQAQABAAEAAw==');
  });

  it('never leaves a document writing with the client id of the first block', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const doc = new Y.Doc();
    doc.clientID = 0;
    ensureRootBlock(doc);
    expect(doc.clientID).not.toBe(0);
  });

  it('replaces a deleted first block with one that has the next id', () => {
    const doc = new Y.Doc();
    for (const id of ['root', 'root-2', 'root-3']) {
      expect(ensureRootBlock(doc)).toBe(true);
      expect(getBlocks(doc)).toStrictEqual([{ id, type: 'paragraph', text: '' }]);
      getBlocksMap(doc).delete(id);
    }
  });
});
