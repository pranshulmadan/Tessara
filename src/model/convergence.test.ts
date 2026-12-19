import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  deleteBlock,
  insertBlock,
  mergeWithPrevious,
  moveBlock,
  setKind,
  setText,
  splitBlock,
  toggleChecked,
} from './ops';
import { ensureRootBlock, getBlockIds, getBlocks, getOrder } from './schema';
import type { Block } from './types';

const GRIN = '\u{1F600}';
const BEAM = '\u{1F601}';

/** Exchange missing updates in both directions, like two tabs reconnecting. */
function syncDocs(a: Y.Doc, b: Y.Doc): void {
  const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, toB);
  Y.applyUpdate(a, toA);
}

/** A second replica of `a`, fully synced. */
function replica(a: Y.Doc): Y.Doc {
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  return b;
}

/** A document with paragraphs a, b, c, d (ids p1..p4) and a synced replica. */
function twoReplicas(): [Y.Doc, Y.Doc] {
  const a = new Y.Doc();
  let after: string | null = null;
  let n = 0;
  for (const text of ['a', 'b', 'c', 'd']) {
    after = insertBlock(a, after, { type: 'paragraph' }, text, { generateId: () => `p${String(++n)}` });
  }
  return [a, replica(a)];
}

function texts(doc: Y.Doc): string[] {
  return getBlocks(doc).map((block) => block.text);
}

function expectConverged(a: Y.Doc, b: Y.Doc): Block[] {
  const blocks = getBlocks(a);
  expect(getBlocks(b)).toStrictEqual(blocks);
  expect(Y.encodeStateVector(a)).toEqual(Y.encodeStateVector(b));
  const ids = blocks.map((block) => block.id);
  expect(new Set(ids).size).toBe(ids.length);
  return blocks;
}

describe('convergence', () => {
  it('keeps concurrent typing at different places in one block', () => {
    const [a, b] = twoReplicas();
    setText(a, 'p1', 'Xa');
    setText(b, 'p1', 'aY');
    syncDocs(a, b);
    expectConverged(a, b);
    expect(texts(a)[0]).toBe('XaY');
  });

  it('keeps concurrent typing at the same place in one block', () => {
    const [a, b] = twoReplicas();
    setText(a, 'p2', 'b one', 5);
    setText(b, 'p2', 'b two', 5);
    syncDocs(a, b);
    expectConverged(a, b);
    const text = texts(a)[1] ?? '';
    expect(text.startsWith('b ')).toBe(true);
    expect(text).toContain('one');
    expect(text).toContain('two');
    expect(text).toHaveLength('b one two'.length);
  });

  it('keeps concurrent edits around a newline and emoji intact', () => {
    const [a, b] = twoReplicas();
    setText(a, 'p1', `line\n${GRIN}`);
    syncDocs(a, b);
    setText(a, 'p1', `${BEAM}line\n${GRIN}`);
    setText(b, 'p1', `line\n${GRIN}${GRIN}`);
    syncDocs(a, b);
    expectConverged(a, b);
    expect(texts(a)[0]).toBe(`${BEAM}line\n${GRIN}${GRIN}`);
    expect(texts(a)[0]).not.toContain('\uFFFD');
  });

  it('replaces emoji concurrently without corrupting them', () => {
    const [a, b] = twoReplicas();
    setText(a, 'p1', `${GRIN}${GRIN}`);
    syncDocs(a, b);
    setText(a, 'p1', `${BEAM}${GRIN}`);
    setText(b, 'p1', `${GRIN}${BEAM}`);
    syncDocs(a, b);
    expectConverged(a, b);
    expect(texts(a)[0]).toBe(`${BEAM}${BEAM}`);
  });

  it('reads concurrent moves of the same block without duplicates', () => {
    const [a, b] = twoReplicas();
    moveBlock(a, 'p1', 3);
    moveBlock(b, 'p1', 1);
    syncDocs(a, b);
    const blocks = expectConverged(a, b);
    expect(blocks).toHaveLength(4);
    expect(getBlockIds(a).filter((id) => id === 'p1')).toHaveLength(1);
    // Both moves inserted a copy; readers keep the first one.
    expect(getOrder(a).toArray().filter((id) => id === 'p1')).toHaveLength(2);
    expect(['b,a,c,d', 'b,c,d,a']).toContain(texts(a).join(','));
  });

  it('cleans up the duplicate on the next move', () => {
    const [a, b] = twoReplicas();
    moveBlock(a, 'p1', 3);
    moveBlock(b, 'p1', 1);
    syncDocs(a, b);
    moveBlock(a, 'p1', 0);
    syncDocs(a, b);
    expectConverged(a, b);
    expect(getOrder(b).toArray()).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('keeps text edits to a block that is moved concurrently', () => {
    const [a, b] = twoReplicas();
    moveBlock(a, 'p2', 3);
    setText(b, 'p2', 'b edited');
    syncDocs(a, b);
    expectConverged(a, b);
    expect(texts(a)).toEqual(['a', 'c', 'd', 'b edited']);
  });

  it('creates exactly one root block when two empty replicas create it concurrently', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    expect(ensureRootBlock(a)).toBe(true);
    expect(ensureRootBlock(b)).toBe(true);
    syncDocs(a, b);
    const blocks = expectConverged(a, b);
    expect(blocks).toStrictEqual([{ id: 'root', type: 'paragraph', text: '' }]);
    expect(ensureRootBlock(a)).toBe(false);
    expect(ensureRootBlock(b)).toBe(false);
  });

  it('does not create a root block once a synced document has blocks', () => {
    const [a] = twoReplicas();
    const b = new Y.Doc();
    syncDocs(a, b);
    expect(ensureRootBlock(b)).toBe(false);
    expect(texts(b)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('converges when a block is deleted while it is edited', () => {
    const [a, b] = twoReplicas();
    deleteBlock(a, 'p2');
    setText(b, 'p2', 'b edited');
    setKind(b, 'p2', { type: 'todo' });
    toggleChecked(b, 'p2');
    syncDocs(a, b);
    expectConverged(a, b);
    expect(texts(a)).toEqual(['a', 'c', 'd']);
  });

  it('converges when a block is deleted while it is moved', () => {
    const [a, b] = twoReplicas();
    deleteBlock(a, 'p2');
    moveBlock(b, 'p2', 0);
    syncDocs(a, b);
    expectConverged(a, b);
    // The moved copy is left in the order as an orphan, which readers skip.
    expect(getOrder(a).toArray()).toContain('p2');
    expect(texts(a)).toEqual(['a', 'c', 'd']);
  });

  it('keeps the new block when a block is deleted while it is split', () => {
    const [a, b] = twoReplicas();
    setText(a, 'p2', 'hello world');
    syncDocs(a, b);
    deleteBlock(a, 'p2');
    const id = splitBlock(b, 'p2', 5, 0);
    syncDocs(a, b);
    const blocks = expectConverged(a, b);
    expect(blocks.map((block) => block.id)).toEqual(['p1', id, 'p3', 'p4']);
    expect(texts(a)).toEqual(['a', ' world', 'c', 'd']);
  });

  it('keeps both blocks inserted concurrently after the same block', () => {
    const [a, b] = twoReplicas();
    const x = insertBlock(a, 'p1', { type: 'paragraph' }, 'from a');
    const y = insertBlock(b, 'p1', { type: 'bulleted' }, 'from b');
    syncDocs(a, b);
    const ids = expectConverged(a, b).map((block) => block.id);
    expect(ids).toHaveLength(6);
    expect(ids.slice(1, 3).sort()).toEqual([x, y].sort());
  });

  it('converges on concurrent conversions to different kinds', () => {
    const [a, b] = twoReplicas();
    setKind(a, 'p1', { type: 'heading', level: 2 });
    setKind(b, 'p1', { type: 'todo' });
    toggleChecked(b, 'p1');
    syncDocs(a, b);
    const first = expectConverged(a, b)[0];
    // Whichever type wins, the snapshot carries only that type's fields.
    expect([
      { id: 'p1', type: 'heading', level: 2, text: 'a' },
      { id: 'p1', type: 'todo', checked: true, text: 'a' },
    ]).toContainEqual(first);
  });

  it('converges when a block is merged away while it is edited', () => {
    const [a, b] = twoReplicas();
    mergeWithPrevious(a, 'p2');
    setText(b, 'p1', '!a');
    syncDocs(a, b);
    expectConverged(a, b);
    expect(texts(a)).toEqual(['!ab', 'c', 'd']);
  });

  it('converges when updates are relayed live between replicas', () => {
    const [a, b] = twoReplicas();
    a.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'relay') Y.applyUpdate(b, update, 'relay');
    });
    b.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'relay') Y.applyUpdate(a, update, 'relay');
    });
    const id = splitBlock(a, 'p1', 1, 0);
    setText(b, id ?? '', 'typed in b');
    moveBlock(b, 'p4', 0);
    mergeWithPrevious(a, 'p3');
    expectConverged(a, b);
    expect(texts(b)).toEqual(['d', 'a', 'typed in b', 'bc']);
  });
});
