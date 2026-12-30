import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { runRandomEdits } from '../test/random-edits';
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

/** New documents that have never met, each with its first block. */
function newDocs(count: number): Y.Doc[] {
  return Array.from({ length: count }, () => {
    const doc = new Y.Doc();
    ensureRootBlock(doc);
    return doc;
  });
}

/** Sync the documents pair by pair, in order, until all have everything. */
function syncAll(docs: readonly Y.Doc[]): void {
  for (let round = 0; round < 2; round++) {
    docs.slice(1).forEach((doc, i) => {
      syncDocs(docs[i] ?? doc, doc);
    });
  }
}

/** Every order in which `items` can be arranged. */
function permutations<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, i) => permutations(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]));
}

describe('documents that typed before they met', () => {
  it.each([2, 3])('keep the text of all %i, whatever the order they sync in', (count) => {
    const words = ['one', 'two', 'three'].slice(0, count);
    for (const order of permutations(words.map((_, i) => i))) {
      const docs = newDocs(count);
      docs.forEach((doc, i) => setText(doc, 'root', words[i] ?? ''));
      syncAll(order.flatMap((i) => docs[i] ?? []));
      for (const doc of docs) {
        const blocks = expectConverged(docs[0] ?? doc, doc);
        expect(blocks.map((block) => block.id)).toEqual(['root']);
        expect(getOrder(doc).toArray()).toEqual(['root']);
        for (const word of words) expect(blocks[0]?.text).toContain(word);
        expect(blocks[0]?.text).toHaveLength(words.join('').length);
      }
    }
  });

  it('keep all blocks when each one split, added and moved some', () => {
    const docs = newDocs(3);
    docs.forEach((doc, i) => {
      const n = String(i);
      setText(doc, 'root', `(first${n})(second${n})`);
      splitBlock(doc, 'root', `(first${n})`.length, 0);
      insertBlock(doc, null, { type: 'todo' }, `(above${n})`);
      moveBlock(doc, 'root', i);
    });
    syncAll(docs);
    for (const doc of docs) {
      const blocks = expectConverged(docs[0] ?? doc, doc);
      expect(blocks).toHaveLength(7);
      const all = texts(doc).join('');
      for (const n of ['0', '1', '2']) {
        for (const part of ['first', 'second', 'above']) expect(all.split(`(${part}${n})`)).toHaveLength(2);
      }
    }
  });

  it('keep the text of both when the first block of a synced document was deleted', () => {
    const [a = new Y.Doc()] = newDocs(1);
    const b = replica(a);
    deleteBlock(a, 'root');
    syncDocs(a, b);
    for (const doc of [a, b]) expect(ensureRootBlock(doc)).toBe(true);
    setText(a, 'root-2', 'from a');
    setText(b, 'root-2', 'from b');
    syncDocs(a, b);
    const blocks = expectConverged(a, b);
    expect(blocks.map((block) => block.id)).toEqual(['root-2']);
    expect(['from afrom b', 'from bfrom a']).toContain(blocks[0]?.text);
  });
});

describe('documents stored before all first blocks were the same', () => {
  /** Title, root and to-do, written with the version that gave each document a first block of its own. */
  const STORED =
    'ARLk4JaQCgAnAQZibG9ja3MEcm9vdAEoAOTglpAKAAR0eXBlAXcJcGFyYWdyYXBoJwDk4JaQCgAEdGV4dAIIAQVvcmRlcgF3BHJvb3QEAOTg' +
    'lpAKAg9Xcml0dGVuIGVhcmxpZXInAQZibG9ja3MFdGl0bGUBKADk4JaQChMEdHlwZQF3B2hlYWRpbmcnAOTglpAKEwR0ZXh0AgQA5OCWkAoV' +
    'BVRpdGxlKADk4JaQChMFbGV2ZWwBfQFI5OCWkAoDAXcFdGl0bGUnAQZibG9ja3MEdG9kbwEoAOTglpAKHQR0eXBlAXcEdG9kbycA5OCWkAod' +
    'BHRleHQCBADk4JaQCh8IQnV5IG1pbGshAOTglpAKHQdjaGVja2VkAYjk4JaQCgMBdwR0b2RvqOTglpAKKAF4AeTglpAKASgB';
  const BLOCKS: readonly Block[] = [
    { id: 'title', type: 'heading', level: 1, text: 'Title' },
    { id: 'root', type: 'paragraph', text: 'Written earlier' },
    { id: 'todo', type: 'todo', checked: true, text: 'Buy milk' },
  ];

  function openStored(): Y.Doc {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Uint8Array.from(atob(STORED), (char) => char.charCodeAt(0)));
    return doc;
  }

  it('open unchanged', () => {
    const doc = openStored();
    const before = Y.encodeStateAsUpdate(doc);
    expect(getBlocks(doc)).toStrictEqual(BLOCKS);
    expect(ensureRootBlock(doc)).toBe(false);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it.each(['old first', 'new first'])('keep their blocks and order when they sync with a new document, %s', (order) => {
    const old = openStored();
    const [fresh = new Y.Doc()] = newDocs(1);
    if (order === 'old first') syncDocs(old, fresh);
    else syncDocs(fresh, old);
    expect(expectConverged(old, fresh)).toStrictEqual(BLOCKS);
    setText(fresh, 'root', 'Written later');
    syncDocs(old, fresh);
    expect(texts(old)).toEqual(['Title', 'Written later', 'Buy milk']);
  });

  it('get a new block when all of theirs were deleted', () => {
    const a = openStored();
    for (const id of ['title', 'root', 'todo']) deleteBlock(a, id);
    const b = replica(a);
    for (const doc of [a, b]) expect(ensureRootBlock(doc)).toBe(true);
    expect(getBlocks(a)).toStrictEqual([{ id: 'root-2', type: 'paragraph', text: '' }]);
    expect(getOrder(a).toArray()).toEqual(['root-2']);
    setText(a, 'root-2', 'from a');
    setText(b, 'root-2', 'from b');
    syncDocs(a, b);
    expect(expectConverged(a, b)[0]?.text).toHaveLength('from afrom b'.length);
  });
});

/** Two replicas with the paragraphs "Hello " (a) and "world" (b), each changed in its own way, then synced. */
function helloWorld(first: (doc: Y.Doc) => void, second: (doc: Y.Doc) => void): Block[] {
  const one = new Y.Doc();
  insertBlock(one, null, { type: 'paragraph' }, 'Hello ', { generateId: () => 'a' });
  insertBlock(one, 'a', { type: 'paragraph' }, 'world', { generateId: () => 'b' });
  const two = replica(one);
  first(one);
  second(two);
  syncDocs(one, two);
  return expectConverged(one, two);
}

describe('joins at the same time as another edit', () => {
  const join = (doc: Y.Doc) => mergeWithPrevious(doc, 'b');

  it('keep the text once when both join the same blocks', () => {
    expect(helloWorld(join, join)).toStrictEqual([{ id: 'a', type: 'paragraph', text: 'Hello world' }]);
  });

  it('keep what the other document types in the joined block', () => {
    const blocks = helloWorld(join, (doc) => setText(doc, 'b', 'world, how are you'));
    expect(blocks).toStrictEqual([{ id: 'a', type: 'paragraph', text: 'Hello world, how are you' }]);
  });

  it('keep both texts when the blocks are joined the other way round after a move', () => {
    const blocks = helloWorld((doc) => {
      moveBlock(doc, 'b', 0);
      mergeWithPrevious(doc, 'a');
    }, join);
    expect(blocks).toStrictEqual([{ id: 'a', type: 'paragraph', text: 'Hello world' }]);
  });

  it('keep the joined block when the other document deletes the one before it', () => {
    const blocks = helloWorld(join, (doc) => deleteBlock(doc, 'a'));
    expect(blocks).toStrictEqual([{ id: 'b', type: 'paragraph', text: 'world' }]);
  });
});

describe('joined blocks', () => {
  /** Two replicas with a > b > c joined into "one two three". */
  function joined(): [Y.Doc, Y.Doc] {
    const doc = new Y.Doc();
    let after: string | null = null;
    for (const [id, text] of Object.entries({ a: 'one ', b: 'two ', c: 'three' })) {
      after = insertBlock(doc, after, { type: 'paragraph' }, text, { generateId: () => id });
    }
    mergeWithPrevious(doc, 'b');
    mergeWithPrevious(doc, 'c');
    return [doc, replica(doc)];
  }

  it('keep what two documents type in different parts', () => {
    const [a, b] = joined();
    setText(a, 'a', 'one 1 two three', 6);
    setText(b, 'a', 'one two three 3', 15);
    syncDocs(a, b);
    expectConverged(a, b);
    expect(texts(a)).toEqual(['one 1 two three 3']);
  });

  it('keep what the other document types behind a split, without repeating it', () => {
    const [a, b] = joined();
    const id = splitBlock(a, 'a', 'one tw'.length, 0);
    setText(b, 'a', 'one two three!', 14);
    syncDocs(a, b);
    expect(expectConverged(a, b).map((block) => block.id)).toEqual(['a', id]);
    expect(texts(a)).toEqual(['one tw', 'o three!']);
  });

  it('repeat only the end of the block both documents split', () => {
    const [a, b] = joined();
    for (const doc of [a, b]) splitBlock(doc, 'a', 'one tw'.length, 0);
    syncDocs(a, b);
    expectConverged(a, b);
    expect(texts(a).toSorted()).toEqual(['o ', 'o three', 'one tw']);
  });

  it('agree on one chain when a circle of joins comes in, in any order', () => {
    const start = twoReplicas()[0];
    const update = (change: (doc: Y.Doc) => void) => {
      const doc = replica(start);
      change(doc);
      return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(start));
    };
    const updates = [
      update((doc) => mergeWithPrevious(doc, 'p2')),
      update((doc) => mergeWithPrevious(doc, 'p3')),
      update((doc) => {
        moveBlock(doc, 'p3', 0);
        mergeWithPrevious(doc, 'p1');
      }),
    ];
    for (const order of permutations(updates)) {
      const doc = replica(start);
      for (const next of order) Y.applyUpdate(doc, next);
      expect(getBlocks(doc)).toStrictEqual([
        { id: 'p1', type: 'paragraph', text: 'abc' },
        { id: 'p4', type: 'paragraph', text: 'd' },
      ]);
    }
  });
});

describe('random edits', () => {
  it.each([
    [2, 'while in sync', true],
    [3, 'while in sync', true],
    [2, 'at any time', false],
    [3, 'at any time', false],
  ])('in %i documents that split %s end up equal and lose or repeat no text', (docs, _, splitsInSync) => {
    const total: Record<string, number> = {};
    for (let seed = 0; seed < 200; seed++) {
      for (const [name, count] of Object.entries(runRandomEdits({ seed, docs, steps: 40, splitsInSync }))) {
        total[name] = (total[name] ?? 0) + count;
      }
    }
    // The runs are only worth something when they get to the hard cases.
    for (const name of ['circles', 'links to deleted blocks', 'chains of 3 or more blocks', 'exact undo', 'exact redo']) {
      expect(total[name], name).toBeGreaterThan(0);
    }
    // Many runs. On a busy computer they take longer than the usual 5 seconds.
  }, 30_000);
});
