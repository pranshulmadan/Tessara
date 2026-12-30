import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { pointAfter, pointBefore, shownPoint } from './chain';
import {
  deleteBlock,
  insertBlock,
  mergeNext,
  mergeWithPrevious,
  moveBlock,
  setKind,
  setText,
  splitBlock,
  toggleChecked,
} from './ops';
import {
  LOCAL_ORIGIN,
  ensureRootBlock,
  getBlock,
  getBlockIds,
  getBlockMap,
  getBlockText,
  getBlocks,
  getBlocksMap,
  getOrder,
  getShownBlock,
  readChains,
} from './schema';
import type { BlockMapValue } from './schema';
import type { BlockKind } from './types';

const GRIN = '\u{1F600}';
const P: BlockKind = { type: 'paragraph' };
const TODO: BlockKind = { type: 'todo' };
const H2: BlockKind = { type: 'heading', level: 2 };

/** A document with one block per letter of `ids`, its text the letter in upper case, linked as in `links`. */
function docWith(ids: string, links: Record<string, BlockMapValue> = {}): Y.Doc {
  const doc = new Y.Doc();
  let after: string | null = null;
  for (const id of ids) after = insertBlock(doc, after, P, id.toUpperCase(), { generateId: () => id });
  for (const [id, target] of Object.entries(links)) getBlockMap(doc, id)?.set('after', target);
  return doc;
}

/** The chains as strings, e.g. ['ab', 'c']. */
function chains(doc: Y.Doc): string[] {
  return [...readChains(doc).values()].map((chain) => chain.join(''));
}

function texts(doc: Y.Doc): string[] {
  return getBlocks(doc).map((block) => block.text);
}

/** The text stored in each of `ids`. */
function own(doc: Y.Doc, ids: string): (string | undefined)[] {
  return [...ids].map((id) => getBlockText(doc, id)?.toJSON());
}

function order(doc: Y.Doc): string {
  return getOrder(doc).toArray().join('');
}

function setOrder(doc: Y.Doc, ids: string): void {
  getOrder(doc).delete(0, getOrder(doc).length);
  getOrder(doc).push([...ids]);
}

/** a, b and c joined into "ABC", followed by d. */
function abcAndD(): Y.Doc {
  return docWith('abcd', { b: 'a', c: 'b' });
}

describe('reading joined blocks', () => {
  it('shows a chain as one block with the id and kind of its first block', () => {
    const doc = abcAndD();
    setKind(doc, 'a', H2);
    expect(getBlocks(doc)).toStrictEqual([
      { id: 'a', type: 'heading', level: 2, text: 'ABC' },
      { id: 'd', type: 'paragraph', text: 'D' },
    ]);
    expect(getBlockIds(doc)).toEqual(['a', 'd']);
    expect(getBlock(doc, 'a')).toStrictEqual(getBlocks(doc)[0]);
    expect(getBlock(doc, 'b')).toBeNull();
    expect(getShownBlock(doc, 'c')).toStrictEqual(getBlock(doc, 'a'));
    expect(getShownBlock(doc, 'x')).toBeNull();
  });

  it.each([
    ['a missing block', 'x'],
    ['itself', 'b'],
    ['a value that is not an id', 5],
  ])('ignores a link to %s', (_, target) => {
    expect(chains(docWith('abc', { b: target }))).toEqual(['a', 'b', 'c']);
  });

  it('ignores a link to a block that is neither in the order nor linked', () => {
    const doc = docWith('abc', { b: 'a' });
    setOrder(doc, 'bc');
    expect(chains(doc)).toEqual(['b', 'c']);
  });

  it.each(['abc', 'cab', 'bca', 'cba'])('ignores the link of the lowest id in a circle, with order %s', (ids) => {
    expect(chains(docWith(ids, { a: 'c', c: 'b', b: 'a' }))).toEqual(['abc']);
  });

  it('keeps blocks linked to a circle, and handles several circles', () => {
    expect(chains(docWith('fedcba', { a: 'b', b: 'a', c: 'b', d: 'e', e: 'd', f: 'f' }))).toEqual(['f', 'de', 'abc']);
  });

  it('reads blocks linked to the same one in document order, depth first', () => {
    const links = { b: 'a', c: 'a', d: 'b', e: 'c' };
    expect(chains(docWith('abcde', links))).toEqual(['abdce']);
    expect(chains(docWith('acbde', links))).toEqual(['acebd']);
  });

  it('reads linked blocks without an order entry last, by id', () => {
    const doc = docWith('abcde', { b: 'a', c: 'a', d: 'a', e: 'x' });
    setOrder(doc, 'da');
    expect(chains(doc)).toEqual(['adbc', 'e']);
    getBlocksMap(doc).delete('a');
    expect(chains(doc)).toEqual(['d', 'b', 'c', 'e']);
    expect(ensureRootBlock(doc)).toBe(false);
  });

  it('uses the first of duplicate order entries', () => {
    const doc = docWith('abc', { b: 'a', c: 'a' });
    setOrder(doc, 'cabacb');
    expect(chains(doc)).toEqual(['acb']);
  });

  it('reads a very long chain', () => {
    const doc = new Y.Doc();
    const ids = Array.from({ length: 5000 }, (_, i) => `b${String(i)}`);
    doc.transact(() => {
      ids.forEach((id, i) => {
        const map = new Y.Map<BlockMapValue>();
        getBlocksMap(doc).set(id, map);
        map.set('text', new Y.Text('x'));
        if (i > 0) map.set('after', ids[i - 1] ?? '');
      });
      getOrder(doc).push(ids);
    });
    expect(texts(doc)).toEqual(['x'.repeat(5000)]);
  });
});

describe('points in a chain', () => {
  it('belong to the block before or after the offset', () => {
    const doc = docWith('abc', { b: 'a', c: 'b' });
    getBlockText(doc, 'b')?.delete(0, 1);
    const chain = ['a', 'b', 'c'];
    expect(pointBefore(doc, chain, 0)).toEqual({ id: 'a', offset: 0 });
    expect(pointAfter(doc, chain, 0)).toEqual({ id: 'a', offset: 0 });
    expect(pointBefore(doc, chain, 1)).toEqual({ id: 'a', offset: 1 });
    expect(pointAfter(doc, chain, 1)).toEqual({ id: 'c', offset: 0 });
    expect(pointBefore(doc, chain, 2)).toEqual({ id: 'c', offset: 1 });
    expect(pointAfter(doc, chain, 2)).toEqual({ id: 'c', offset: 1 });
    expect(pointBefore(doc, chain, 9)).toEqual({ id: 'c', offset: 1 });
  });

  it('are found back from the text they are in', () => {
    const doc = abcAndD();
    const [c, d] = [getBlockText(doc, 'c'), getBlockText(doc, 'd')];
    if (!c || !d) throw new Error('missing text');
    expect(shownPoint(doc, readChains(doc), c, 1)).toEqual({ id: 'a', offset: 3 });
    expect(shownPoint(doc, readChains(doc), d, 0)).toEqual({ id: 'd', offset: 0 });
    deleteBlock(doc, 'd');
    expect(shownPoint(doc, readChains(doc), d, 0)).toBeNull();
  });
});

describe('joining', () => {
  it('links to the last block of the chain, so the text stays in order', () => {
    const doc = docWith('abcd');
    expect(mergeWithPrevious(doc, 'b')).toEqual({ targetId: 'a', caretOffset: 1 });
    expect(mergeNext(doc, 'c')).toEqual({ targetId: 'c', caretOffset: 1 });
    expect(mergeWithPrevious(doc, 'c')).toEqual({ targetId: 'a', caretOffset: 2 });
    expect(texts(doc)).toEqual(['ABCD']);
    expect(['b', 'c', 'd'].map((id) => getBlockMap(doc, id)?.get('after'))).toEqual(['a', 'b', 'c']);
  });

  it('writes only the link', () => {
    const doc = docWith('ab');
    const before = Y.encodeStateVector(doc);
    mergeWithPrevious(doc, 'b');
    const { structs, ds } = Y.decodeUpdate(Y.encodeStateAsUpdate(doc, before));
    expect(structs).toHaveLength(1);
    expect([...ds.clients.values()].flat()).toEqual([]);
  });

  it('does nothing to a block that is already joined', () => {
    const doc = abcAndD();
    const before = Y.encodeStateVector(doc);
    expect(mergeWithPrevious(doc, 'b')).toBeNull();
    expect(mergeNext(doc, 'b')).toBeNull();
    expect(setText(doc, 'b', 'x')).toBe(false);
    expect(setKind(doc, 'b', TODO)).toBe(false);
    expect(toggleChecked(doc, 'b')).toBe(false);
    expect(splitBlock(doc, 'b', 0, 0)).toBeNull();
    expect(moveBlock(doc, 'b', 1)).toBe(false);
    expect(deleteBlock(doc, 'b')).toBe(false);
    expect(Y.encodeStateVector(doc)).toEqual(before);
  });
});

describe('typing in a chain', () => {
  it.each([
    ['in the middle', 'AB1C', ['A', 'B1', 'C']],
    ['at the start', '1ABC', ['1A', 'B', 'C']],
    ['at the end', 'ABC1', ['A', 'B', 'C1']],
    ['where two blocks meet', 'A1BC', ['A1', 'B', 'C']],
  ])('%s changes one block, at a join the one before it', (_, text, expected) => {
    const doc = abcAndD();
    expect(setText(doc, 'a', text, text.indexOf('1') + 1)).toBe(true);
    expect(own(doc, 'abc')).toEqual(expected);
  });

  it('deletes across several blocks and puts replacing text where the deletion began', () => {
    const doc = abcAndD();
    setText(doc, 'a', 'one two three');
    expect(own(doc, 'abc')).toEqual(['one two three', '', '']);
    setText(doc, 'a', '');
    for (const [id, text] of Object.entries({ a: 'one', b: 'two', c: 'three' })) getBlockText(doc, id)?.insert(0, text);
    setText(doc, 'a', 'on-ree', 3);
    expect(own(doc, 'abc')).toEqual(['on-', '', 'ree']);
    // It replaces the "r", so it stays with it.
    setText(doc, 'a', 'on-Ree', 4);
    expect(own(doc, 'abc')).toEqual(['on-', '', 'Ree']);
  });

  it('uses the caret to tell equal characters on both sides of a join apart', () => {
    const doc = docWith('aA', { A: 'a' });
    setText(doc, 'a', 'A', 0);
    expect(own(doc, 'aA')).toEqual(['', 'A']);
    const other = docWith('aA', { A: 'a' });
    setText(other, 'a', 'A', 1);
    expect(own(other, 'aA')).toEqual(['A', '']);
  });

  it('never splits a surrogate pair next to a join', () => {
    const doc = docWith('ab', { b: 'a' });
    getBlockText(doc, 'a')?.insert(1, GRIN);
    getBlockText(doc, 'b')?.insert(0, GRIN);
    setText(doc, 'a', `A${GRIN}\u{1F601}B`);
    expect(own(doc, 'ab')).toEqual([`A${GRIN}`, '\u{1F601}B']);
  });

  it('creates the text of a block without one', () => {
    const doc = docWith('ab', { b: 'a' });
    getBlockMap(doc, 'a')?.delete('text');
    setText(doc, 'a', '1B', 1);
    expect(own(doc, 'ab')).toEqual(['1', 'B']);
  });
});

describe('splitting a chain', () => {
  const split = (doc: Y.Doc, offset: number, length = 0) =>
    splitBlock(doc, 'a', offset, length, { generateId: () => 'n' });

  it('moves the end of one text and links the blocks behind it to the new block', () => {
    const doc = abcAndD();
    getBlockText(doc, 'b')?.insert(1, 'b');
    expect(split(doc, 2)).toBe('n');
    expect(texts(doc)).toEqual(['AB', 'bC', 'D']);
    expect(chains(doc)).toEqual(['ab', 'nc', 'd']);
    expect(own(doc, 'abnc')).toEqual(['A', 'B', 'b', 'C']);
    expect(order(doc)).toBe('abncd');
  });

  it.each([
    ['at the start', 0, 0, ['', 'ABC', 'D'], ['a', 'nbc', 'd'], ['', 'A', 'B', 'C']],
    ['where two blocks meet', 1, 0, ['A', 'BC', 'D'], ['a', 'nbc', 'd'], ['A', '', 'B', 'C']],
    ['at the end', 3, 0, ['ABC', '', 'D'], ['abc', 'n', 'd'], ['A', '', 'B', 'C']],
    ['with a selection over several blocks', 0, 2, ['', 'C', 'D'], ['a', 'nbc', 'd'], ['', '', '', 'C']],
    ['with a selection from a join', 1, 1, ['A', 'C', 'D'], ['a', 'nbc', 'd'], ['A', '', '', 'C']],
    ['with everything selected', 0, 3, ['', '', 'D'], ['a', 'nbc', 'd'], ['', '', '', '']],
  ])('%s', (_, offset, length, shown, expectedChains, stored) => {
    const doc = abcAndD();
    split(doc, offset, length);
    expect(texts(doc)).toEqual(shown);
    expect(chains(doc)).toEqual(expectedChains);
    expect(own(doc, 'anbc')).toEqual(stored);
  });

  it('keeps the order of blocks linked to the same one', () => {
    const doc = docWith('abcde', { b: 'a', c: 'a', d: 'b', e: 'c' });
    expect(texts(doc)).toEqual(['ABDCE']);
    split(doc, 2);
    expect(texts(doc)).toEqual(['AB', 'DCE']);
  });

  it('takes the kind of the first block', () => {
    const doc = abcAndD();
    setKind(doc, 'a', TODO);
    setKind(doc, 'd', H2);
    split(doc, 2);
    expect(getBlock(doc, 'n')).toStrictEqual({ id: 'n', type: 'todo', checked: false, text: 'C' });
  });

  it('keeps the first part first when it had an ignored link into the second', () => {
    const doc = docWith('abc', { a: 'c', b: 'a', c: 'b' });
    split(doc, 1);
    expect(texts(doc)).toEqual(['A', 'BC']);
    expect(chains(doc)).toEqual(['a', 'nbc']);
  });

  it('keeps the link of the first block to one that has not arrived yet', () => {
    const doc = docWith('ab', { a: 'x', b: 'a' });
    split(doc, 1);
    expect(texts(doc)).toEqual(['A', 'B']);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(docWith('x')));
    expect(texts(doc).toSorted()).toEqual(['B', 'XA']);
  });

  it('gives the blocks behind the new one an order entry next to it', () => {
    const doc = abcAndD();
    setOrder(doc, 'ad');
    split(doc, 1);
    expect(order(doc)).toBe('anbcd');
    // Another doc deleted the new block: the rest appears where its text was.
    getBlocksMap(doc).delete('n');
    expect(texts(doc)).toEqual(['A', 'BC', 'D']);
  });

  it('puts the new block next to one without an order entry', () => {
    const doc = docWith('abcd', { a: 'x', b: 'x', c: 'x' });
    setOrder(doc, 'd');
    expect(texts(doc)).toEqual(['D', 'A', 'B', 'C']);
    split(doc, 0);
    expect(texts(doc)).toEqual(['D', '', 'A', 'B', 'C']);
  });

  it('never gives a new block an id that a leftover link points to', () => {
    const doc = docWith('ab', { b: 'x' });
    const ids = ['x', 'n'];
    expect(splitBlock(doc, 'a', 1, 0, { generateId: () => ids.shift() ?? '' })).toBe('n');
  });
});

describe('a chain as one block', () => {
  it('moves with all its order entries', () => {
    const doc = docWith('xabcd', { b: 'a', c: 'b' });
    expect(moveBlock(doc, 'a', 2)).toBe(true);
    expect(texts(doc)).toEqual(['X', 'D', 'ABC']);
    expect(order(doc)).toBe('xdabc');
    moveBlock(doc, 'd', 0);
    moveBlock(doc, 'a', 1);
    expect(order(doc)).toBe('dabcx');
    // Another doc deleted the first block: the rest appears where its text was.
    getBlocksMap(doc).delete('a');
    expect(texts(doc)).toEqual(['D', 'BC', 'X']);
  });

  it('cleans up duplicate and missing entries when it moves', () => {
    const doc = abcAndD();
    setOrder(doc, 'bcadb');
    moveBlock(doc, 'a', 1);
    expect(order(doc)).toBe('dabc');
    setOrder(doc, 'ad');
    moveBlock(doc, 'a', 1);
    expect(order(doc)).toBe('dabc');
  });

  it('cleans up a duplicate that hides a missing entry when it stays where it is', () => {
    const doc = docWith('abd', { b: 'a' });
    setOrder(doc, 'aad');
    moveBlock(doc, 'a', 0);
    expect(order(doc)).toBe('abd');
    expect(moveBlock(doc, 'a', 0)).toBe(false);
  });

  it('is deleted as a whole', () => {
    const doc = abcAndD();
    expect(deleteBlock(doc, 'a')).toBe(true);
    expect(texts(doc)).toEqual(['D']);
    expect(order(doc)).toBe('d');
    expect([...getBlocksMap(doc).keys()]).toEqual(['d']);
  });

  it('gets new blocks behind the entries of its joined blocks', () => {
    const doc = abcAndD();
    insertBlock(doc, 'a', P, 'N', { generateId: () => 'n' });
    expect(texts(doc)).toEqual(['ABC', 'N', 'D']);
    expect(order(doc)).toBe('abcnd');
    // A joined block that another doc moved away doesn't pull the new one along.
    setOrder(doc, 'acnbd');
    insertBlock(doc, 'a', P, 'M', { generateId: () => 'm' });
    expect(order(doc)).toBe('acmnbd');
  });

  it('keeps the kind of a joined block for when it is shown again', () => {
    const doc = docWith('ab');
    setKind(doc, 'b', TODO);
    toggleChecked(doc, 'b');
    const undo = new Y.UndoManager([getBlocksMap(doc), getOrder(doc)], { trackedOrigins: new Set([LOCAL_ORIGIN]) });
    mergeWithPrevious(doc, 'b');
    doc.transact(() => {
      getBlockText(doc, 'b')?.insert(1, '!');
    }, 'remote');
    expect(getBlocks(doc)).toStrictEqual([{ id: 'a', type: 'paragraph', text: 'AB!' }]);
    undo.undo();
    expect(getBlocks(doc)).toStrictEqual([
      { id: 'a', type: 'paragraph', text: 'A' },
      { id: 'b', type: 'todo', checked: true, text: 'B!' },
    ]);
  });
});
