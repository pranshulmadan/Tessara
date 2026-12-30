import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  deleteBlock,
  enterConvertsToParagraph,
  insertBlock,
  kindAfterSplit,
  mergeNext,
  mergeWithPrevious,
  moveBlock,
  randomBlockId,
  setKind,
  setText,
  splitBlock,
  toggleChecked,
} from './ops';
import type { OpOptions } from './ops';
import { LOCAL_ORIGIN, ROOT_BLOCK_ID, ensureRootBlock, getBlockIds, getBlockMap, getBlocks, getOrder } from './schema';
import type { Block, BlockKind } from './types';

const GRIN = '\u{1F600}';

/** Deterministic ids: n1, n2, ... */
function counterIds(): OpOptions {
  let n = 0;
  return { generateId: () => `n${String(++n)}` };
}

interface Fixture {
  readonly doc: Y.Doc;
  readonly opts: OpOptions;
}

/** A document with the given blocks, created through insertBlock, with ids n1, n2, ... */
function docWith(...blocks: [BlockKind, string][]): Fixture {
  const doc = new Y.Doc();
  const opts = counterIds();
  let after: string | null = null;
  for (const [kind, text] of blocks) after = insertBlock(doc, after, kind, text, opts);
  return { doc, opts };
}

const P: BlockKind = { type: 'paragraph' };
const H1: BlockKind = { type: 'heading', level: 1 };
const TODO: BlockKind = { type: 'todo' };
const BUL: BlockKind = { type: 'bulleted' };

function texts(doc: Y.Doc): string[] {
  return getBlocks(doc).map((b) => b.text);
}

function block(doc: Y.Doc, index: number): Block {
  const b = getBlocks(doc)[index];
  if (!b) throw new Error(`no block at ${String(index)}`);
  return b;
}

/** Record the origin of every transaction while `fn` runs. */
function originsOf(doc: Y.Doc, fn: () => void): unknown[] {
  const origins: unknown[] = [];
  const listener = (tr: Y.Transaction) => origins.push(tr.origin);
  doc.on('afterTransaction', listener);
  fn();
  doc.off('afterTransaction', listener);
  return origins;
}

describe('transactions', () => {
  it('every op runs as exactly one LOCAL_ORIGIN transaction', () => {
    const { doc, opts } = docWith([P, 'one'], [TODO, 'two'], [P, 'three']);
    const ops: (() => unknown)[] = [
      () => insertBlock(doc, 'n1', P, 'x', opts),
      () => setText(doc, 'n1', 'one!'),
      () => setKind(doc, 'n1', H1),
      () => toggleChecked(doc, 'n2'),
      () => splitBlock(doc, 'n1', 2, 1, opts),
      () => mergeWithPrevious(doc, 'n3'),
      () => mergeNext(doc, 'n1'),
      () => moveBlock(doc, 'n1', 2),
      () => deleteBlock(doc, 'n2'),
    ];
    for (const op of ops) {
      expect(originsOf(doc, () => op())).toEqual([LOCAL_ORIGIN]);
    }
  });

  it('a local op is one undo step and undo ignores other origins', () => {
    const { doc, opts } = docWith([P, 'hello']);
    const undo = new Y.UndoManager([doc.getMap('blocks'), doc.getArray('order')], {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
    });
    splitBlock(doc, 'n1', 2, 0, opts);
    undo.stopCapturing();
    doc.transact(() => {
      getOrder(doc).push(['remote-ghost']);
    }, 'remote');
    expect(texts(doc)).toEqual(['he', 'llo']);
    undo.undo();
    expect(texts(doc)).toEqual(['hello']);
    expect(getOrder(doc).toArray()).toContain('remote-ghost');
  });
});

describe('randomBlockId', () => {
  it('returns distinct 24-character hex ids', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => randomBlockId()));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{24}$/);
  });

  it('is the default generator', () => {
    const doc = new Y.Doc();
    const id = insertBlock(doc, null, P);
    expect(id).toMatch(/^[0-9a-f]{24}$/);
  });

  it('retries when an injected generator returns an id in use', () => {
    const doc = new Y.Doc();
    ensureRootBlock(doc);
    const seq = ['root', 'root', 'fresh'];
    const id = insertBlock(doc, null, P, '', { generateId: () => seq.shift() ?? 'x' });
    expect(id).toBe('fresh');
    expect(getBlockIds(doc)).toEqual(['fresh', 'root']);
  });

  it('gives up on a generator that only returns used ids', () => {
    const doc = new Y.Doc();
    ensureRootBlock(doc);
    expect(() => insertBlock(doc, null, P, '', { generateId: () => ROOT_BLOCK_ID })).toThrow(/unused block id/);
    expect(getBlockIds(doc)).toEqual(['root']);
  });
});

describe('insertBlock', () => {
  it('inserts at the start when afterId is null', () => {
    const { doc, opts } = docWith([P, 'a']);
    const id = insertBlock(doc, null, P, 'first', opts);
    expect(getBlockIds(doc)).toEqual([id, 'n1']);
  });

  it('inserts right after afterId', () => {
    const { doc, opts } = docWith([P, 'a'], [P, 'b']);
    const id = insertBlock(doc, 'n1', P, 'mid', opts);
    expect(getBlockIds(doc)).toEqual(['n1', id, 'n2']);
    expect(texts(doc)).toEqual(['a', 'mid', 'b']);
  });

  it('creates each kind with the right fields', () => {
    const doc = new Y.Doc();
    const opts = counterIds();
    insertBlock(doc, null, BUL, 'b', opts);
    insertBlock(doc, null, TODO, 't', opts);
    insertBlock(doc, null, { type: 'heading', level: 3 }, 'h', opts);
    insertBlock(doc, null, P, '', opts);
    expect(getBlocks(doc)).toStrictEqual([
      { id: 'n4', type: 'paragraph', text: '' },
      { id: 'n3', type: 'heading', level: 3, text: 'h' },
      { id: 'n2', type: 'todo', checked: false, text: 't' },
      { id: 'n1', type: 'bulleted', text: 'b' },
    ]);
  });

  it('appends at the end when afterId is not in the document', () => {
    const { doc, opts } = docWith([P, 'a']);
    getOrder(doc).push(['ghost']);
    const id = insertBlock(doc, 'ghost', P, 'x', opts);
    expect(getBlockIds(doc)).toEqual(['n1', id]);
    const id2 = insertBlock(doc, 'missing', P, 'y', opts);
    expect(getBlockIds(doc)).toEqual(['n1', id, id2]);
  });

  it('inserts after the first copy of a duplicated id', () => {
    const { doc, opts } = docWith([P, 'a'], [P, 'b']);
    getOrder(doc).push(['n1']);
    const id = insertBlock(doc, 'n1', P, 'x', opts);
    expect(getBlockIds(doc)).toEqual(['n1', id, 'n2']);
  });

  it('keeps newlines and emoji in the initial text', () => {
    const doc = new Y.Doc();
    insertBlock(doc, null, P, `a\nb ${GRIN}`);
    expect(texts(doc)).toEqual([`a\nb ${GRIN}`]);
  });
});

describe('deleteBlock', () => {
  it('removes the block map and its order entry', () => {
    const { doc } = docWith([P, 'a'], [P, 'b']);
    expect(deleteBlock(doc, 'n1')).toBe(true);
    expect(getBlockIds(doc)).toEqual(['n2']);
    expect(getBlockMap(doc, 'n1')).toBeUndefined();
    expect(getOrder(doc).toArray()).toEqual(['n2']);
  });

  it('removes every copy of a duplicated id', () => {
    const { doc } = docWith([P, 'a'], [P, 'b']);
    getOrder(doc).push(['n1', 'n1']);
    deleteBlock(doc, 'n1');
    expect(getOrder(doc).toArray()).toEqual(['n2']);
  });

  it('cleans up an orphaned order entry', () => {
    const { doc } = docWith([P, 'a']);
    getOrder(doc).push(['ghost']);
    expect(deleteBlock(doc, 'ghost')).toBe(true);
    expect(getOrder(doc).toArray()).toEqual(['n1']);
  });

  it('returns false and does nothing for an unknown id', () => {
    const { doc } = docWith([P, 'a']);
    expect(originsOf(doc, () => expect(deleteBlock(doc, 'nope')).toBe(false))).toEqual([]);
  });
});

describe('setText', () => {
  it('replaces the text with a minimal diff', () => {
    const { doc } = docWith([P, 'hello world']);
    const deltas: unknown[] = [];
    const ytext = getBlockMap(doc, 'n1')?.get('text') as Y.Text;
    ytext.observe((e) => deltas.push(e.delta));
    expect(setText(doc, 'n1', 'hello there world')).toBe(true);
    expect(texts(doc)).toEqual(['hello there world']);
    expect(deltas).toEqual([[{ retain: 6 }, { insert: 'there ' }]]);
  });

  it('uses the caret to place the edit', () => {
    const { doc } = docWith([P, 'aa']);
    const ytext = getBlockMap(doc, 'n1')?.get('text') as Y.Text;
    const deltas: unknown[] = [];
    ytext.observe((e) => deltas.push(e.delta));
    setText(doc, 'n1', 'aaa', 1);
    expect(deltas).toEqual([[{ insert: 'a' }]]);
  });

  it('returns false when the text is unchanged or the block is missing', () => {
    const { doc } = docWith([P, 'same']);
    expect(setText(doc, 'n1', 'same')).toBe(false);
    expect(setText(doc, 'nope', 'x')).toBe(false);
  });

  it('handles newlines and emoji', () => {
    const { doc } = docWith([P, 'ab']);
    setText(doc, 'n1', `a\n${GRIN}b`);
    expect(texts(doc)).toEqual([`a\n${GRIN}b`]);
    setText(doc, 'n1', `a\n${GRIN}${GRIN}b`);
    setText(doc, 'n1', `a${GRIN}b`);
    expect(texts(doc)).toEqual([`a${GRIN}b`]);
  });

  it('creates the text when a block map has none', () => {
    const { doc } = docWith([P, 'x']);
    doc.transact(() => getBlockMap(doc, 'n1')?.delete('text'));
    expect(texts(doc)).toEqual(['']);
    setText(doc, 'n1', 'back');
    expect(texts(doc)).toEqual(['back']);
  });
});

describe('setKind', () => {
  it('converts between all kinds and keeps the text', () => {
    const { doc } = docWith([P, 'text']);
    setKind(doc, 'n1', { type: 'heading', level: 2 });
    expect(block(doc, 0)).toStrictEqual({ id: 'n1', type: 'heading', level: 2, text: 'text' });
    setKind(doc, 'n1', { type: 'heading', level: 3 });
    expect(block(doc, 0)).toStrictEqual({ id: 'n1', type: 'heading', level: 3, text: 'text' });
    setKind(doc, 'n1', TODO);
    expect(block(doc, 0)).toStrictEqual({ id: 'n1', type: 'todo', checked: false, text: 'text' });
    setKind(doc, 'n1', BUL);
    expect(block(doc, 0)).toStrictEqual({ id: 'n1', type: 'bulleted', text: 'text' });
    setKind(doc, 'n1', P);
    expect(block(doc, 0)).toStrictEqual({ id: 'n1', type: 'paragraph', text: 'text' });
  });

  it('removes fields of the old type from the block map', () => {
    const { doc } = docWith([H1, 'h'], [TODO, 't']);
    setKind(doc, 'n1', P);
    setKind(doc, 'n2', P);
    expect(getBlockMap(doc, 'n1')?.has('level')).toBe(false);
    expect(getBlockMap(doc, 'n2')?.has('checked')).toBe(false);
  });

  it('keeps the checked state when a to-do stays a to-do', () => {
    const { doc } = docWith([TODO, 't']);
    toggleChecked(doc, 'n1');
    setKind(doc, 'n1', TODO);
    expect(block(doc, 0)).toMatchObject({ type: 'todo', checked: true });
  });

  it('starts a converted to-do unchecked, even with a stale checked field', () => {
    const { doc } = docWith([TODO, 't']);
    toggleChecked(doc, 'n1');
    setKind(doc, 'n1', P);
    doc.transact(() => getBlockMap(doc, 'n1')?.set('checked', true));
    setKind(doc, 'n1', TODO);
    expect(block(doc, 0)).toMatchObject({ type: 'todo', checked: false });
  });

  it('repairs a to-do with an invalid checked field', () => {
    const { doc } = docWith([TODO, 't']);
    doc.transact(() => getBlockMap(doc, 'n1')?.set('checked', 'yes'));
    setKind(doc, 'n1', TODO);
    expect(getBlockMap(doc, 'n1')?.get('checked')).toBe(false);
  });

  it('writes nothing when the kind is unchanged', () => {
    const { doc } = docWith([{ type: 'heading', level: 2 }, 'h']);
    let updates = 0;
    doc.on('update', () => updates++);
    setKind(doc, 'n1', { type: 'heading', level: 2 });
    expect(updates).toBe(0);
  });

  it('returns false for a missing block', () => {
    const { doc } = docWith([P, 'x']);
    expect(setKind(doc, 'nope', P)).toBe(false);
  });
});

describe('toggleChecked', () => {
  it('toggles a to-do', () => {
    const { doc } = docWith([TODO, 't']);
    expect(toggleChecked(doc, 'n1')).toBe(true);
    expect(block(doc, 0)).toMatchObject({ checked: true });
    expect(toggleChecked(doc, 'n1')).toBe(true);
    expect(block(doc, 0)).toMatchObject({ checked: false });
  });

  it('does nothing for other types or missing blocks', () => {
    const { doc } = docWith([P, 'p'], [H1, 'h'], [BUL, 'b']);
    const before = getBlocks(doc);
    expect(
      originsOf(doc, () => {
        expect(toggleChecked(doc, 'n1')).toBe(false);
        expect(toggleChecked(doc, 'n2')).toBe(false);
        expect(toggleChecked(doc, 'n3')).toBe(false);
        expect(toggleChecked(doc, 'nope')).toBe(false);
      }),
    ).toEqual([]);
    expect(getBlocks(doc)).toStrictEqual(before);
  });
});

describe('splitBlock', () => {
  it('splits in the middle', () => {
    const { doc, opts } = docWith([P, 'hello world']);
    const id = splitBlock(doc, 'n1', 5, 0, opts);
    expect(getBlocks(doc)).toStrictEqual([
      { id: 'n1', type: 'paragraph', text: 'hello' },
      { id, type: 'paragraph', text: ' world' },
    ]);
  });

  it('splits at 0, moving all text to the new block', () => {
    const { doc, opts } = docWith([P, 'abc']);
    const id = splitBlock(doc, 'n1', 0, 0, opts);
    expect(texts(doc)).toEqual(['', 'abc']);
    expect(getBlockIds(doc)).toEqual(['n1', id]);
  });

  it('splits at the end, creating an empty block', () => {
    const { doc, opts } = docWith([P, 'abc']);
    const id = splitBlock(doc, 'n1', 3, 0, opts);
    expect(texts(doc)).toEqual(['abc', '']);
    expect(getBlockIds(doc)).toEqual(['n1', id]);
  });

  it('splits an empty block', () => {
    const { doc, opts } = docWith([P, '']);
    splitBlock(doc, 'n1', 0, 0, opts);
    expect(texts(doc)).toEqual(['', '']);
  });

  it('deletes the selection first', () => {
    const { doc, opts } = docWith([P, 'hello big world']);
    splitBlock(doc, 'n1', 5, 4, opts);
    expect(texts(doc)).toEqual(['hello', ' world']);
  });

  it('handles a selection that covers the whole text', () => {
    const { doc, opts } = docWith([P, 'all']);
    splitBlock(doc, 'n1', 0, 3, opts);
    expect(texts(doc)).toEqual(['', '']);
  });

  it('inserts the new block right after the split block', () => {
    const { doc, opts } = docWith([P, 'a'], [P, 'b'], [P, 'c']);
    const id = splitBlock(doc, 'n2', 1, 0, opts);
    expect(getBlockIds(doc)).toEqual(['n1', 'n2', id, 'n3']);
  });

  it('clamps out-of-range offsets and selections', () => {
    const { doc, opts } = docWith([P, 'abc']);
    splitBlock(doc, 'n1', 99, 5, opts);
    expect(texts(doc)).toEqual(['abc', '']);
    splitBlock(doc, 'n1', -3, -1, opts);
    expect(texts(doc)).toEqual(['', 'abc', '']);
    splitBlock(doc, 'n1', Number.NaN, Number.NaN, opts);
    expect(texts(doc)).toEqual(['', '', 'abc', '']);
  });

  it('keeps newlines on the correct side', () => {
    const { doc, opts } = docWith([P, 'one\ntwo']);
    splitBlock(doc, 'n1', 4, 0, opts);
    expect(texts(doc)).toEqual(['one\n', 'two']);
  });

  it('never splits a surrogate pair', () => {
    const { doc, opts } = docWith([P, `a${GRIN}b`]);
    // Offset 2 is inside the emoji; it snaps back to 1.
    splitBlock(doc, 'n1', 2, 0, opts);
    expect(texts(doc)).toEqual(['a', `${GRIN}b`]);
    // A selection ending inside the emoji snaps forward and removes all of it.
    const { doc: doc2, opts: opts2 } = docWith([P, `a${GRIN}b`]);
    splitBlock(doc2, 'n1', 1, 1, opts2);
    expect(texts(doc2)).toEqual(['a', 'b']);
  });

  it('splits after an emoji', () => {
    const { doc, opts } = docWith([P, `${GRIN}${GRIN}`]);
    splitBlock(doc, 'n1', 2, 0, opts);
    expect(texts(doc)).toEqual([GRIN, GRIN]);
  });

  it('returns null for a missing block', () => {
    const { doc, opts } = docWith([P, 'x']);
    expect(splitBlock(doc, 'nope', 0, 0, opts)).toBeNull();
    // A block map that is not in the order can't be split either.
    doc.transact(() => getOrder(doc).delete(0, 1));
    expect(splitBlock(doc, 'n1', 0, 0, opts)).toBeNull();
  });

  describe('type rules', () => {
    it('to-do continues as an unchecked to-do', () => {
      const { doc, opts } = docWith([TODO, 'task one']);
      toggleChecked(doc, 'n1');
      const id = splitBlock(doc, 'n1', 4, 0, opts);
      expect(getBlocks(doc)).toStrictEqual([
        { id: 'n1', type: 'todo', checked: true, text: 'task' },
        { id, type: 'todo', checked: false, text: ' one' },
      ]);
    });

    it('bulleted continues as bulleted', () => {
      const { doc, opts } = docWith([BUL, 'item']);
      const id = splitBlock(doc, 'n1', 4, 0, opts);
      expect(block(doc, 1)).toStrictEqual({ id, type: 'bulleted', text: '' });
    });

    it('heading continues as a paragraph', () => {
      const { doc, opts } = docWith([{ type: 'heading', level: 2 }, 'Title rest']);
      const id = splitBlock(doc, 'n1', 5, 0, opts);
      expect(getBlocks(doc)).toStrictEqual([
        { id: 'n1', type: 'heading', level: 2, text: 'Title' },
        { id, type: 'paragraph', text: ' rest' },
      ]);
    });

    it('paragraph continues as a paragraph', () => {
      const { doc, opts } = docWith([P, 'ab']);
      const id = splitBlock(doc, 'n1', 1, 0, opts);
      expect(block(doc, 1)).toStrictEqual({ id, type: 'paragraph', text: 'b' });
    });

    it('does not convert an empty to-do or bulleted block itself', () => {
      const { doc, opts } = docWith([TODO, ''], [BUL, '']);
      splitBlock(doc, 'n1', 0, 0, opts);
      splitBlock(doc, 'n2', 0, 0, opts);
      expect(getBlocks(doc).map((b) => b.type)).toEqual(['todo', 'todo', 'bulleted', 'bulleted']);
    });

    it('kindAfterSplit follows the same rules', () => {
      expect(kindAfterSplit('todo')).toEqual({ type: 'todo' });
      expect(kindAfterSplit('bulleted')).toEqual({ type: 'bulleted' });
      expect(kindAfterSplit('heading')).toEqual({ type: 'paragraph' });
      expect(kindAfterSplit('paragraph')).toEqual({ type: 'paragraph' });
    });

    it('enterConvertsToParagraph is true only for empty to-do and bulleted blocks', () => {
      const of = (b: Block) => enterConvertsToParagraph(b);
      expect(of({ id: 'a', type: 'todo', checked: false, text: '' })).toBe(true);
      expect(of({ id: 'a', type: 'todo', checked: true, text: '' })).toBe(true);
      expect(of({ id: 'a', type: 'bulleted', text: '' })).toBe(true);
      expect(of({ id: 'a', type: 'todo', checked: false, text: 'x' })).toBe(false);
      expect(of({ id: 'a', type: 'bulleted', text: 'x' })).toBe(false);
      expect(of({ id: 'a', type: 'paragraph', text: '' })).toBe(false);
      expect(of({ id: 'a', type: 'heading', level: 1, text: '' })).toBe(false);
    });
  });
});

describe('mergeWithPrevious', () => {
  it('shows the text behind that of the previous block', () => {
    const { doc } = docWith([P, 'hello'], [P, ' world'], [P, 'after']);
    expect(mergeWithPrevious(doc, 'n2')).toEqual({ targetId: 'n1', caretOffset: 5 });
    expect(texts(doc)).toEqual(['hello world', 'after']);
    // Its text stays in the block's own map, linked to the block it continues.
    expect(getBlockMap(doc, 'n2')?.get('after')).toBe('n1');
    expect(getOrder(doc).toArray()).toEqual(['n1', 'n2', 'n3']);
  });

  it('keeps the previous block type', () => {
    const { doc } = docWith([H1, 'Title'], [TODO, ' more']);
    mergeWithPrevious(doc, 'n2');
    expect(getBlocks(doc)).toStrictEqual([{ id: 'n1', type: 'heading', level: 1, text: 'Title more' }]);
  });

  it('merges into the first block', () => {
    const { doc } = docWith([TODO, 'first'], [P, 'second']);
    toggleChecked(doc, 'n1');
    expect(mergeWithPrevious(doc, 'n2')).toEqual({ targetId: 'n1', caretOffset: 5 });
    expect(getBlocks(doc)).toStrictEqual([{ id: 'n1', type: 'todo', checked: true, text: 'firstsecond' }]);
  });

  it('returns null for the first block', () => {
    const { doc } = docWith([P, 'a'], [P, 'b']);
    expect(mergeWithPrevious(doc, 'n1')).toBeNull();
    expect(texts(doc)).toEqual(['a', 'b']);
  });

  it('returns null for a missing block', () => {
    const { doc } = docWith([P, 'a']);
    expect(mergeWithPrevious(doc, 'nope')).toBeNull();
  });

  it('merges an empty block into the previous one', () => {
    const { doc } = docWith([P, 'abc'], [P, '']);
    expect(mergeWithPrevious(doc, 'n2')).toEqual({ targetId: 'n1', caretOffset: 3 });
    expect(texts(doc)).toEqual(['abc']);
  });

  it('merges into an empty previous block', () => {
    const { doc } = docWith([BUL, ''], [P, 'text']);
    expect(mergeWithPrevious(doc, 'n2')).toEqual({ targetId: 'n1', caretOffset: 0 });
    expect(getBlocks(doc)).toStrictEqual([{ id: 'n1', type: 'bulleted', text: 'text' }]);
  });

  it('merges two empty blocks', () => {
    const { doc } = docWith([P, ''], [P, '']);
    expect(mergeWithPrevious(doc, 'n2')).toEqual({ targetId: 'n1', caretOffset: 0 });
    expect(texts(doc)).toEqual(['']);
  });

  it('skips orphaned and duplicate order entries to find the previous block', () => {
    const { doc } = docWith([P, 'a'], [P, 'b']);
    doc.transact(() => getOrder(doc).insert(1, ['ghost', 'n1']));
    expect(getOrder(doc).toArray()).toEqual(['n1', 'ghost', 'n1', 'n2']);
    expect(mergeWithPrevious(doc, 'n2')).toEqual({ targetId: 'n1', caretOffset: 1 });
    expect(texts(doc)).toEqual(['ab']);
  });

  it('reports caret offsets in UTF-16 units across emoji and newlines', () => {
    const { doc } = docWith([P, `x\n${GRIN}`], [P, `${GRIN}y`]);
    expect(mergeWithPrevious(doc, 'n2')).toEqual({ targetId: 'n1', caretOffset: 4 });
    expect(texts(doc)).toEqual([`x\n${GRIN}${GRIN}y`]);
  });

  it('handles a block map with no text', () => {
    const { doc } = docWith([P, 'a'], [P, 'b']);
    doc.transact(() => {
      getBlockMap(doc, 'n1')?.delete('text');
      getBlockMap(doc, 'n2')?.delete('text');
    });
    expect(mergeWithPrevious(doc, 'n2')).toEqual({ targetId: 'n1', caretOffset: 0 });
    expect(texts(doc)).toEqual(['']);
  });
});

describe('mergeNext', () => {
  it('appends the next block to this one', () => {
    const { doc } = docWith([TODO, 'task'], [H1, ' title'], [P, 'end']);
    expect(mergeNext(doc, 'n1')).toEqual({ targetId: 'n1', caretOffset: 4 });
    expect(getBlocks(doc)).toStrictEqual([
      { id: 'n1', type: 'todo', checked: false, text: 'task title' },
      { id: 'n3', type: 'paragraph', text: 'end' },
    ]);
  });

  it('returns null for the last block and for missing blocks', () => {
    const { doc } = docWith([P, 'a'], [P, 'b']);
    expect(mergeNext(doc, 'n2')).toBeNull();
    expect(mergeNext(doc, 'nope')).toBeNull();
    expect(texts(doc)).toEqual(['a', 'b']);
  });

  it('merges with empty blocks', () => {
    const { doc } = docWith([P, ''], [P, 'b'], [P, '']);
    expect(mergeNext(doc, 'n2')).toEqual({ targetId: 'n2', caretOffset: 1 });
    expect(mergeNext(doc, 'n1')).toEqual({ targetId: 'n1', caretOffset: 0 });
    expect(getBlocks(doc)).toStrictEqual([{ id: 'n1', type: 'paragraph', text: 'b' }]);
  });
});

describe('moveBlock', () => {
  function abcd(): Y.Doc {
    return docWith([P, 'a'], [P, 'b'], [P, 'c'], [P, 'd']).doc;
  }

  it('moves a block down to a final index', () => {
    const doc = abcd();
    expect(moveBlock(doc, 'n1', 2)).toBe(true);
    expect(texts(doc)).toEqual(['b', 'c', 'a', 'd']);
  });

  it('moves a block up to a final index', () => {
    const doc = abcd();
    moveBlock(doc, 'n4', 1);
    expect(texts(doc)).toEqual(['a', 'd', 'b', 'c']);
  });

  it('moves to the start and the end', () => {
    const doc = abcd();
    moveBlock(doc, 'n3', 0);
    expect(texts(doc)).toEqual(['c', 'a', 'b', 'd']);
    moveBlock(doc, 'n3', 3);
    expect(texts(doc)).toEqual(['a', 'b', 'd', 'c']);
  });

  it('clamps the index', () => {
    const doc = abcd();
    moveBlock(doc, 'n1', 99);
    expect(texts(doc)).toEqual(['b', 'c', 'd', 'a']);
    moveBlock(doc, 'n1', -5);
    expect(texts(doc)).toEqual(['a', 'b', 'c', 'd']);
    moveBlock(doc, 'n1', 1.9);
    expect(texts(doc)).toEqual(['b', 'a', 'c', 'd']);
    expect(moveBlock(doc, 'n1', Number.NaN)).toBe(false);
  });

  it('does nothing when the block is already there', () => {
    const doc = abcd();
    expect(originsOf(doc, () => expect(moveBlock(doc, 'n2', 1)).toBe(false))).toEqual([]);
  });

  it('returns false for a missing block', () => {
    const doc = abcd();
    expect(moveBlock(doc, 'nope', 0)).toBe(false);
  });

  it('only touches the order array, never the block map', () => {
    const doc = abcd();
    const map = getBlockMap(doc, 'n1');
    let mapChanged = false;
    doc.getMap('blocks').observe(() => (mapChanged = true));
    moveBlock(doc, 'n1', 3);
    expect(getBlockMap(doc, 'n1')).toBe(map);
    expect(mapChanged).toBe(false);
  });

  it('uses deduped indexes and drops duplicates of the moved id', () => {
    const doc = abcd();
    doc.transact(() => getOrder(doc).insert(2, ['ghost', 'n1', 'n4']));
    expect(getOrder(doc).toArray()).toEqual(['n1', 'n2', 'ghost', 'n1', 'n4', 'n3', 'n4']);
    expect(texts(doc)).toEqual(['a', 'b', 'd', 'c']);
    moveBlock(doc, 'n1', 2);
    expect(texts(doc)).toEqual(['b', 'd', 'a', 'c']);
    expect(getOrder(doc).toArray().filter((x) => x === 'n1')).toHaveLength(1);
  });

  it('cleans up duplicates even when the index does not change', () => {
    const doc = abcd();
    doc.transact(() => getOrder(doc).push(['n1']));
    expect(moveBlock(doc, 'n1', 0)).toBe(true);
    expect(getOrder(doc).toArray()).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('moves the only block in place without changes', () => {
    const { doc } = docWith([P, 'solo']);
    expect(moveBlock(doc, 'n1', 5)).toBe(false);
  });
});
