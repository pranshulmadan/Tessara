import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  LOCAL_ORIGIN,
  ROOT_BLOCK_ID,
  deleteBlock,
  getBlockIds,
  getBlockMap,
  getBlockText,
  getBlocks,
  getBlocksMap,
  getOrder,
  insertBlock,
  mergeWithPrevious,
  setKind,
  setText,
} from '../model';
import type { Block, BlockKind } from '../model';
import type { CaretInfo } from './contracts';
import type { KeyInput } from './keyboard';
import { EditorStore } from './store';

function key(k: string, modifiers: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput {
  return { key: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...modifiers };
}

function caret(offset: number, extra: Partial<Omit<CaretInfo, 'offset'>> = {}): CaretInfo {
  return { offset, selectionLength: 0, onFirstLine: true, onLastLine: true, ...extra };
}

/** A store over a document holding `blocks`, with ids a, b, c, ... */
function storeWith(...blocks: [BlockKind, string][]) {
  const doc = new Y.Doc();
  let previous: string | null = null;
  let n = 0;
  for (const [kind, text] of blocks) {
    const id = String.fromCharCode(97 + n++);
    previous = insertBlock(doc, previous, kind, text, { generateId: () => id });
  }
  const store = new EditorStore({ doc });
  return { doc, store };
}

const P: BlockKind = { type: 'paragraph' };
const H1: BlockKind = { type: 'heading', level: 1 };
const TODO: BlockKind = { type: 'todo' };
const BULLET: BlockKind = { type: 'bulleted' };

function shape(doc: Y.Doc): string[] {
  return getBlocks(doc).map((b: Block) => `${b.type}:${b.text}`);
}

function caretOf(store: EditorStore) {
  for (const block of store.getBlocks()) {
    const request = store.getBlockSnapshot(block.id)?.caretRequest;
    if (request) return { id: block.id, offset: request.offset };
  }
  return null;
}

describe('EditorStore setup', () => {
  it('creates a document with one empty root paragraph', () => {
    const store = new EditorStore();
    expect(store.getEditorSnapshot().blockIds).toEqual([ROOT_BLOCK_ID]);
    expect(store.getBlockSnapshot(ROOT_BLOCK_ID)).toEqual({
      block: { id: ROOT_BLOCK_ID, type: 'paragraph', text: '' },
      index: 0,
      caretRequest: null,
    });
  });

  it('reads an existing document without adding a root block', () => {
    const { store } = storeWith([H1, 'Title'], [P, 'Body']);
    expect(store.getEditorSnapshot().blockIds).toEqual(['a', 'b']);
    expect(store.getBlockSnapshot('a')?.block).toEqual({ id: 'a', type: 'heading', level: 1, text: 'Title' });
    expect(store.getBlockSnapshot('missing')).toBeNull();
  });

  it('waits for markLoaded before creating the root block', () => {
    const doc = new Y.Doc();
    const store = new EditorStore({ doc, waitForLoad: true });
    expect(store.getEditorSnapshot().blockIds).toEqual([]);
    const loaded = new Y.Doc();
    insertBlock(loaded, null, P, 'Stored', { generateId: () => 'stored' });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(loaded));
    store.markLoaded();
    expect(store.getEditorSnapshot().blockIds).toEqual(['stored']);

    const empty = new EditorStore({ waitForLoad: true });
    empty.markLoaded();
    expect(empty.getEditorSnapshot().blockIds).toEqual([ROOT_BLOCK_ID]);
  });

  it('keeps at least one block when the document is emptied', () => {
    const { doc, store } = storeWith([P, 'only']);
    deleteBlock(doc, 'a');
    expect(store.getEditorSnapshot().blockIds).toEqual([ROOT_BLOCK_ID]);
  });

  it('reports sync status changes', () => {
    const store = new EditorStore({ syncStatus: { persistence: 'loading', peers: 0 } });
    const listener = vi.fn();
    store.subscribe(listener);
    store.setSyncStatus({ persistence: 'loading', peers: 0 });
    expect(listener).not.toHaveBeenCalled();
    store.setSyncStatus({ persistence: 'saved', peers: 2 });
    expect(store.getEditorSnapshot().syncStatus).toEqual({ persistence: 'saved', peers: 2 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('stops observing the document after destroy', () => {
    const { doc, store } = storeWith([P, 'x']);
    const listener = vi.fn();
    store.subscribe(listener);
    store.destroy();
    setText(doc, 'a', 'changed');
    expect(listener).not.toHaveBeenCalled();
    expect(store.getBlockSnapshot('a')?.block.text).toBe('x');
  });
});

describe('EditorStore snapshots', () => {
  it('keeps the snapshots of untouched blocks', () => {
    const { store } = storeWith([P, 'one'], [P, 'two']);
    // The first edit turns canUndo on; later ones leave the editor snapshot alone.
    store.setText('a', 'one!', caret(4));
    const before = { ids: store.getEditorSnapshot(), a: store.getBlockSnapshot('a'), b: store.getBlockSnapshot('b') };
    store.setText('a', 'one!!', caret(5));
    expect(store.getBlockSnapshot('a')).not.toBe(before.a);
    expect(store.getBlockSnapshot('a')?.block.text).toBe('one!!');
    expect(store.getBlockSnapshot('b')).toBe(before.b);
    expect(store.getEditorSnapshot()).toBe(before.ids);
  });

  it('updates several blocks changed in one transaction', () => {
    const { doc, store } = storeWith([P, 'one'], [P, 'two'], [P, 'three']);
    const c = store.getBlockSnapshot('c');
    doc.transact(() => {
      setText(doc, 'a', 'ONE');
      setKind(doc, 'b', { type: 'bulleted' });
    }, LOCAL_ORIGIN);
    expect(store.getBlocks()).toMatchObject([{ text: 'ONE' }, { type: 'bulleted', text: 'two' }, { text: 'three' }]);
    expect(store.getBlockSnapshot('c')).toBe(c);
  });

  it('keeps a snapshot when a change leaves the block as it was', () => {
    const { doc, store } = storeWith([P, 'one']);
    const before = store.getBlockSnapshot('a');
    doc.transact(() => {
      setText(doc, 'a', 'two');
      setText(doc, 'a', 'one');
    }, LOCAL_ORIGIN);
    expect(store.getBlockSnapshot('a')).toBe(before);
  });

  it('updates the index of blocks that move, and only theirs', () => {
    const { doc, store } = storeWith([P, 'a'], [P, 'b'], [P, 'c']);
    const a = store.getBlockSnapshot('a');
    insertBlock(doc, 'a', P, 'new');
    expect(store.getBlockSnapshot('a')).toBe(a);
    expect(store.getBlockSnapshot('b')?.index).toBe(2);
    expect(store.getBlockSnapshot('c')?.index).toBe(3);
  });

  it('updates only the shown block when text in a block joined to it changes', () => {
    const { doc, store } = storeWith([P, 'one'], [P, 'two'], [P, 'three']);
    mergeWithPrevious(doc, 'b');
    expect(store.getEditorSnapshot().blockIds).toEqual(['a', 'c']);
    expect(store.getBlocks()).toMatchObject([{ id: 'a', text: 'onetwo' }, { id: 'c', text: 'three' }]);
    const before = { ids: store.getEditorSnapshot(), a: store.getBlockSnapshot('a'), c: store.getBlockSnapshot('c') };
    getBlockText(doc, 'b')?.insert(3, '!');
    expect(store.getBlockSnapshot('a')?.block.text).toBe('onetwo!');
    expect(store.getBlockSnapshot('c')).toBe(before.c);
    expect(store.getEditorSnapshot()).toBe(before.ids);
    expect(store.getBlockSnapshot('b')).toBeNull();
    // Its own kind doesn't show.
    const shown = store.getBlockSnapshot('a');
    getBlockMap(doc, 'b')?.set('type', 'bulleted');
    expect(store.getBlockSnapshot('a')).toBe(shown);
  });

  it('shows a joined block by itself when the block before it is deleted elsewhere', () => {
    const { doc, store } = storeWith([P, 'one'], [P, 'two'], [P, 'three']);
    mergeWithPrevious(doc, 'b');
    getBlocksMap(doc).delete('a');
    expect(store.getEditorSnapshot().blockIds).toEqual(['b', 'c']);
    expect(store.getBlockSnapshot('b')).toMatchObject({ block: { text: 'two' }, index: 0 });
  });

  it('updates the text when only the order of the joined blocks changes', () => {
    const { doc, store } = storeWith([P, 'one'], [P, 'two'], [P, 'three']);
    for (const id of ['b', 'c']) getBlockMap(doc, id)?.set('after', 'a');
    expect(store.getBlocks()).toMatchObject([{ text: 'onetwothree' }]);
    doc.transact(() => {
      getOrder(doc).delete(1, 1);
      getOrder(doc).push(['b']);
    });
    expect(store.getBlocks()).toMatchObject([{ text: 'onethreetwo' }]);
  });

  it('picks up type changes', () => {
    const { doc, store } = storeWith([P, 'x']);
    setKind(doc, 'a', { type: 'heading', level: 3 });
    expect(store.getBlockSnapshot('a')?.block).toEqual({ id: 'a', type: 'heading', level: 3, text: 'x' });
  });

  it('picks up remote edits', () => {
    const { doc, store } = storeWith([P, 'one'], [P, 'two']);
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    remote.on('update', (update: Uint8Array) => {
      Y.applyUpdate(doc, update, 'remote');
    });
    const listener = vi.fn();
    store.subscribe(listener);
    const b = store.getBlockSnapshot('b');

    setText(remote, 'a', 'one, remotely');
    expect(store.getBlockSnapshot('a')?.block.text).toBe('one, remotely');
    expect(store.getBlockSnapshot('b')).toBe(b);
    insertBlock(remote, 'b', TODO, 'from afar', { generateId: () => 'r' });
    expect(store.getEditorSnapshot().blockIds).toEqual(['a', 'b', 'r']);
    deleteBlock(remote, 'a');
    expect(store.getEditorSnapshot().blockIds).toEqual(['b', 'r']);
    expect(store.getBlockSnapshot('a')).toBeNull();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('keeps only the latest caret request', () => {
    const { store } = storeWith([P, 'one'], [P, 'two']);
    store.requestCaret('a', 1);
    const first = store.getBlockSnapshot('a')?.caretRequest;
    store.requestCaret('b', 2);
    const second = store.getBlockSnapshot('b')?.caretRequest;
    expect(store.getBlockSnapshot('a')?.caretRequest).toBeNull();
    expect(second?.offset).toBe(2);
    expect(second?.seq).toBeGreaterThan(first?.seq ?? Infinity);
    store.requestCaret('b', 2);
    expect(store.getBlockSnapshot('b')?.caretRequest?.seq).toBeGreaterThan(second?.seq ?? Infinity);
  });

  it('notifies once per handled key', () => {
    const { store } = storeWith([P, 'Hello']);
    const listener = vi.fn();
    store.subscribe(listener);
    store.handleKeyDown('a', key('Enter'), caret(2));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('runs all operations of a key in one transaction', () => {
    const { doc, store } = storeWith([H1, 'Hello']);
    const updates = vi.fn();
    doc.on('update', updates);
    store.handleKeyDown('a', key('Enter'), caret(0, { selectionLength: 2 }));
    expect(shape(doc)).toEqual(['paragraph:', 'heading:llo']);
    expect(updates).toHaveBeenCalledTimes(1);
  });
});

describe('EditorStore editing', () => {
  it('applies text with the caret so repeated characters edit in place', () => {
    const { doc, store } = storeWith([P, 'aa']);
    const ytext = getBlockText(doc, 'a');
    const inserted: number[] = [];
    ytext?.observe((event) => {
      inserted.push(event.changes.delta[0]?.retain ?? 0);
    });
    store.setText('a', 'aaa', caret(1));
    expect(inserted).toEqual([0]);
  });

  it('toggles a to-do', () => {
    const { store } = storeWith([TODO, 'x'], [P, 'y']);
    store.toggleChecked('a');
    store.toggleChecked('b');
    expect(store.getBlockSnapshot('a')?.block).toMatchObject({ checked: true });
    expect(store.getBlockSnapshot('b')?.block.type).toBe('paragraph');
  });

  it('tracks the focused block', () => {
    const { store } = storeWith([P, 'x'], [P, 'y']);
    store.focused('a');
    store.blurred('b');
    expect(store.getFocusedId()).toBe('a');
    store.blurred('a');
    expect(store.getFocusedId()).toBeNull();
  });
});

describe('EditorStore keys', () => {
  it('Enter splits and puts the caret at the start of the new block', () => {
    const { doc, store } = storeWith([H1, 'Hello']);
    expect(store.handleKeyDown('a', key('Enter'), caret(2))).toBe(true);
    expect(shape(doc)).toEqual(['heading:He', 'paragraph:llo']);
    const created = getBlockIds(doc)[1];
    expect(caretOf(store)).toEqual({ id: created, offset: 0 });
  });

  it('Enter in a to-do continues the list unchecked', () => {
    const { doc, store } = storeWith([TODO, 'Task']);
    store.toggleChecked('a');
    store.handleKeyDown('a', key('Enter'), caret(4));
    expect(getBlocks(doc)).toMatchObject([
      { type: 'todo', checked: true, text: 'Task' },
      { type: 'todo', checked: false, text: '' },
    ]);
  });

  it('Enter in an empty to-do or bulleted block makes it a paragraph', () => {
    const { doc, store } = storeWith([TODO, ''], [BULLET, '']);
    store.handleKeyDown('a', key('Enter'), caret(0));
    store.handleKeyDown('b', key('Enter'), caret(0));
    expect(shape(doc)).toEqual(['paragraph:', 'paragraph:']);
    expect(caretOf(store)).toEqual({ id: 'b', offset: 0 });
  });

  it('Enter at offset 0 inserts an empty block before and keeps the heading', () => {
    const { doc, store } = storeWith([P, 'Intro'], [H1, 'Title']);
    store.handleKeyDown('b', key('Enter'), caret(0));
    expect(shape(doc)).toEqual(['paragraph:Intro', 'paragraph:', 'heading:Title']);
    expect(caretOf(store)).toEqual({ id: 'b', offset: 0 });
  });

  it('Shift+Enter inserts a line break', () => {
    const { doc, store } = storeWith([P, 'ab']);
    expect(store.handleKeyDown('a', key('Enter', { shiftKey: true }), caret(1))).toBe(true);
    expect(shape(doc)).toEqual(['paragraph:a\nb']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 2 });
  });

  it('Backspace at offset 0 turns a heading into a paragraph', () => {
    const { doc, store } = storeWith([P, 'x'], [H1, 'Title']);
    store.handleKeyDown('b', key('Backspace'), caret(0));
    expect(shape(doc)).toEqual(['paragraph:x', 'paragraph:Title']);
  });

  it('Backspace at offset 0 of a paragraph merges it into the previous block', () => {
    const { doc, store } = storeWith([TODO, 'Hey '], [P, 'there']);
    store.handleKeyDown('b', key('Backspace'), caret(0));
    expect(shape(doc)).toEqual(['todo:Hey there']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 4 });
  });

  it('Backspace on the only block is left to the browser and keeps the block', () => {
    const store = new EditorStore();
    expect(store.handleKeyDown(ROOT_BLOCK_ID, key('Backspace'), caret(0))).toBe(false);
    expect(store.getEditorSnapshot().blockIds).toEqual([ROOT_BLOCK_ID]);
  });

  it('Delete at the end merges the next block', () => {
    const { doc, store } = storeWith([H1, 'Head'], [TODO, 'line']);
    store.handleKeyDown('a', key('Delete'), caret(4));
    expect(shape(doc)).toEqual(['heading:Headline']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 4 });
    expect(store.handleKeyDown('a', key('Delete'), caret(8))).toBe(false);
  });

  it('arrow keys move the caret across blocks without editing', () => {
    const { doc, store } = storeWith([P, 'one'], [P, 'two']);
    const updates = vi.fn();
    doc.on('update', updates);
    expect(store.handleKeyDown('b', key('ArrowUp'), caret(1))).toBe(true);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
    store.handleKeyDown('a', key('ArrowDown'), caret(1));
    expect(caretOf(store)).toEqual({ id: 'b', offset: 0 });
    store.handleKeyDown('b', key('ArrowLeft'), caret(0));
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
    store.handleKeyDown('a', key('ArrowRight'), caret(3));
    expect(caretOf(store)).toEqual({ id: 'b', offset: 0 });
    expect(updates).not.toHaveBeenCalled();
  });

  it('Alt+Shift+Arrow moves the block and keeps the caret in it', () => {
    const { doc, store } = storeWith([P, 'one'], [P, 'two'], [P, 'three']);
    store.handleKeyDown('a', key('ArrowDown', { altKey: true, shiftKey: true }), caret(2));
    expect(getBlockIds(doc)).toEqual(['b', 'a', 'c']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 2 });
    store.handleKeyDown('c', key('ArrowUp', { altKey: true, shiftKey: true }), caret(0));
    expect(getBlockIds(doc)).toEqual(['b', 'c', 'a']);
    expect(store.getBlockSnapshot('c')?.index).toBe(1);
    expect(store.handleKeyDown('b', key('ArrowUp', { altKey: true, shiftKey: true }), caret(0))).toBe(true);
    expect(getBlockIds(doc)).toEqual(['b', 'c', 'a']);
  });

  it('undo and redo keys are handled and change nothing when there is nothing to undo', () => {
    const { doc, store } = storeWith([P, 'x']);
    const updates = vi.fn();
    doc.on('update', updates);
    expect(store.handleKeyDown('a', key('z', { ctrlKey: true }), caret(0))).toBe(true);
    expect(store.handleKeyDown('a', key('y', { ctrlKey: true }), caret(0))).toBe(true);
    expect(updates).not.toHaveBeenCalled();
    expect(store.getEditorSnapshot()).toMatchObject({ canUndo: false, canRedo: false });
  });

  it('leaves unhandled keys alone', () => {
    const { store } = storeWith([P, 'x']);
    expect(store.handleKeyDown('a', key('a'), caret(0))).toBe(false);
  });
});

describe('EditorStore focusEnd', () => {
  it('does nothing while a block is dragged', () => {
    const { doc, store } = storeWith([P, 'text']);
    store.startDrag('a');
    store.focusEnd();
    expect(shape(doc)).toEqual(['paragraph:text']);
    expect(caretOf(store)).toBeNull();
  });

  it('appends an empty paragraph and focuses it when the last block has text', () => {
    const { doc, store } = storeWith([P, 'text']);
    store.focusEnd();
    expect(shape(doc)).toEqual(['paragraph:text', 'paragraph:']);
    expect(caretOf(store)).toEqual({ id: getBlockIds(doc)[1], offset: 0 });
  });

  it('appends after an empty block that is not a paragraph', () => {
    const { doc, store } = storeWith([H1, '']);
    store.focusEnd();
    expect(shape(doc)).toEqual(['heading:', 'paragraph:']);
  });

  it('does nothing before the document has loaded', () => {
    const doc = new Y.Doc();
    const store = new EditorStore({ doc, waitForLoad: true });
    store.focusEnd();
    expect(getBlockIds(doc)).toEqual([]);
  });

  it('focuses the last block when it already is an empty paragraph', () => {
    const { doc, store } = storeWith([H1, 'x'], [P, '']);
    store.focusEnd();
    store.focusEnd();
    expect(shape(doc)).toEqual(['heading:x', 'paragraph:']);
    expect(caretOf(store)).toEqual({ id: 'b', offset: 0 });
  });
});

describe('EditorStore slash menu', () => {
  /** Type `typed` one character at a time at the end of block `id`. */
  function type(store: EditorStore, id: string, typed: string) {
    for (const char of typed) {
      const text = (store.getBlockSnapshot(id)?.block.text ?? '') + char;
      store.setText(id, text, caret(text.length));
    }
  }

  function menu(store: EditorStore) {
    const { open, blockId, query, activeIndex, items } = store.getSlashMenuSnapshot();
    return { open, blockId, query, activeIndex, items: items.map((i) => i.id) };
  }

  it('starts closed', () => {
    const { store } = storeWith([P, '']);
    expect(menu(store)).toEqual({ open: false, blockId: null, query: '', activeIndex: 0, items: [] });
  });

  it('opens on "/" at the start or after whitespace and filters as the user types', () => {
    const { store } = storeWith([P, 'one']);
    type(store, 'a', ' /hea');
    expect(menu(store)).toEqual({
      open: true,
      blockId: 'a',
      query: 'hea',
      activeIndex: 0,
      items: ['heading1', 'heading2', 'heading3'],
    });
  });

  it('does not open on "/" inside a word', () => {
    const { store } = storeWith([P, 'and']);
    type(store, 'a', '/');
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });

  it('keeps the snapshot identity while the menu is unchanged', () => {
    const { doc, store } = storeWith([P, ''], [P, 'other']);
    type(store, 'a', '/h');
    const before = store.getSlashMenuSnapshot();
    setText(doc, 'b', 'other edit');
    store.focused('a');
    expect(store.getSlashMenuSnapshot()).toBe(before);
  });

  it('notifies once per input that opens or filters the menu', () => {
    const { store } = storeWith([P, '']);
    const listener = vi.fn();
    store.subscribe(listener);
    type(store, 'a', '/');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('closes when the "/" is deleted', () => {
    const { store } = storeWith([P, '']);
    type(store, 'a', '/h');
    store.setText('a', '/', caret(1));
    expect(menu(store)).toMatchObject({ open: true, query: '' });
    store.setText('a', '', caret(0));
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });

  it('closes after a space with no matches', () => {
    const { store } = storeWith([P, '']);
    type(store, 'a', '/heading ');
    expect(menu(store)).toMatchObject({ open: true, query: 'heading ' });
    type(store, 'a', '1');
    expect(menu(store)).toMatchObject({ open: true, items: ['heading1'] });
    type(store, 'a', 'x');
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });

  it('closes on blur of its block only', () => {
    const { store } = storeWith([P, ''], [P, '']);
    store.focused('a');
    type(store, 'a', '/');
    store.blurred('b');
    expect(store.getSlashMenuSnapshot().open).toBe(true);
    store.blurred('a');
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });

  it('stays open when Delete removes text after the query', () => {
    const { store } = storeWith([P, ' tail']);
    store.setText('a', '/ tail', caret(1));
    store.setText('a', '/h tail', caret(2));
    store.setText('a', '/htail', caret(2), 'deleteForward');
    expect(store.getSlashMenuSnapshot()).toMatchObject({ open: true, query: 'h' });
    // Ctrl+Delete from inside the query, past its end.
    store.setText('a', '/', caret(1), 'deleteForward');
    expect(store.getSlashMenuSnapshot()).toMatchObject({ open: true, query: '' });
  });

  it('closes when text after the query is deleted with the caret there', () => {
    const { store } = storeWith([P, ' tail']);
    store.setText('a', '/ tail', caret(1));
    store.setText('a', '/ til', caret(3), 'deleteForward');
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });

  it('closes when Backspace converts the block after the caret left the query', () => {
    const { doc, store } = storeWith([H1, '']);
    type(store, 'a', '/h');
    expect(store.getSlashMenuSnapshot().open).toBe(true);
    expect(store.handleKeyDown('a', key('Backspace'), caret(0))).toBe(true);
    expect(shape(doc)).toEqual(['paragraph:/h']);
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });

  it('closes on Escape and swallows the key', () => {
    const { store } = storeWith([P, '']);
    type(store, 'a', '/');
    expect(store.handleKeyDown('a', key('Escape'), caret(1))).toBe(true);
    expect(store.getSlashMenuSnapshot().open).toBe(false);
    expect(store.handleKeyDown('a', key('Escape'), caret(1))).toBe(false);
  });

  it('moves the highlight with the arrow keys, wrapping, instead of moving between blocks', () => {
    const { store } = storeWith([P, 'above'], [P, ''], [P, 'below']);
    type(store, 'b', '/h');
    expect(store.handleKeyDown('b', key('ArrowUp'), caret(2))).toBe(true);
    expect(menu(store).activeIndex).toBe(2);
    expect(store.handleKeyDown('b', key('ArrowDown'), caret(2))).toBe(true);
    expect(store.handleKeyDown('b', key('ArrowDown'), caret(2))).toBe(true);
    expect(menu(store).activeIndex).toBe(1);
    expect(caretOf(store)).toBeNull();
  });

  it('resets the highlight when the query changes', () => {
    const { store } = storeWith([P, '']);
    type(store, 'a', '/');
    store.setSlashActiveIndex(3);
    expect(menu(store).activeIndex).toBe(3);
    type(store, 'a', 'h');
    expect(menu(store).activeIndex).toBe(0);
  });

  it('ignores an out-of-range highlight', () => {
    const { store } = storeWith([P, '']);
    type(store, 'a', '/h');
    const before = store.getSlashMenuSnapshot();
    store.setSlashActiveIndex(3);
    store.setSlashActiveIndex(-1);
    expect(store.getSlashMenuSnapshot()).toBe(before);
  });

  it('applies the highlighted command on Enter: removes "/query", converts, keeps the caret at the "/"', () => {
    const { doc, store } = storeWith([P, 'Intro'], [P, 'Title']);
    type(store, 'b', ' /hea');
    store.handleKeyDown('b', key('ArrowDown'), caret(10));
    expect(store.handleKeyDown('b', key('Enter'), caret(10))).toBe(true);
    expect(shape(doc)).toEqual(['paragraph:Intro', 'heading:Title ']);
    expect(store.getBlockSnapshot('b')?.block).toMatchObject({ type: 'heading', level: 2 });
    expect(caretOf(store)).toEqual({ id: 'b', offset: 6 });
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });

  it('applies with Tab too, and keeps the text after the query', () => {
    const { doc, store } = storeWith([P, 'buy milk']);
    store.setText('a', '/buy milk', caret(1));
    store.setText('a', '/tbuy milk', caret(2));
    store.setText('a', '/tobuy milk', caret(3));
    expect(store.handleKeyDown('a', key('Tab'), caret(3))).toBe(true);
    expect(shape(doc)).toEqual(['todo:buy milk']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 0 });
  });

  it('closes on Enter with no matches and inserts nothing', () => {
    const { doc, store } = storeWith([P, '']);
    type(store, 'a', '/xyz');
    expect(menu(store)).toMatchObject({ open: true, items: [] });
    expect(store.handleKeyDown('a', key('Enter'), caret(4))).toBe(true);
    expect(shape(doc)).toEqual(['paragraph:/xyz']);
    expect(store.getSlashMenuSnapshot().open).toBe(false);
    // With the menu closed, Enter splits again.
    store.handleKeyDown('a', key('Enter'), caret(4));
    expect(getBlockIds(doc)).toHaveLength(2);
  });

  it('applies a clicked item through selectSlash and ignores a missing one', () => {
    const { doc, store } = storeWith([P, '']);
    type(store, 'a', '/list');
    store.selectSlash(5);
    expect(store.getSlashMenuSnapshot().open).toBe(true);
    store.selectSlash(1);
    expect(shape(doc)).toEqual(['bulleted:']);
  });

  it('applies a command as one local transaction and one undo step', () => {
    const { doc, store } = storeWith([P, 'x']);
    const undo = new Y.UndoManager([getBlocksMap(doc), getOrder(doc)], {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
    });
    type(store, 'a', ' /h1');
    undo.stopCapturing();
    const origins: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => origins.push(tr.origin));
    const steps = undo.undoStack.length;
    store.handleKeyDown('a', key('Enter'), caret(5));
    expect(origins).toEqual([LOCAL_ORIGIN]);
    expect(undo.undoStack).toHaveLength(steps + 1);
    expect(shape(doc)).toEqual(['heading:x ']);
    undo.undo();
    expect(shape(doc)).toEqual(['paragraph:x /h1']);
  });

  it('passes keys that move the caret out of the query on to the keyboard rules', () => {
    const { store } = storeWith([P, 'above'], [P, '']);
    type(store, 'b', '/');
    expect(store.handleKeyDown('b', key('ArrowLeft'), caret(1))).toBe(false);
    expect(store.getSlashMenuSnapshot().open).toBe(false);

    store.setText('b', '', caret(0));
    type(store, 'b', '/h');
    // Shift+Enter closes the menu and still inserts the line break.
    expect(store.handleKeyDown('b', key('Enter', { shiftKey: true }), caret(2))).toBe(true);
    expect(store.getSlashMenuSnapshot().open).toBe(false);
    expect(store.getBlockSnapshot('b')?.block.text).toBe('/h\n');
  });

  it('closes when a remote edit removes the "/"', () => {
    const { doc, store } = storeWith([P, '']);
    type(store, 'a', '/h');
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    setText(remote, 'a', 'h');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote));
    expect(store.getSlashMenuSnapshot().open).toBe(false);
    expect(store.handleKeyDown('a', key('Escape'), caret(1))).toBe(false);
  });

  it('closes when its block is deleted', () => {
    const { doc, store } = storeWith([P, 'keep'], [P, '']);
    type(store, 'b', '/');
    deleteBlock(doc, 'b');
    expect(store.getSlashMenuSnapshot().open).toBe(false);
    store.selectSlash(0);
    expect(shape(doc)).toEqual(['paragraph:keep']);
  });

  it('closes when an edit from outside the input, like undo, removes the "/"', () => {
    const { doc, store } = storeWith([P, '']);
    type(store, 'a', '/');
    setText(doc, 'a', '');
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });
});

describe('EditorStore drag to reorder', () => {
  const ids = (doc: Y.Doc) => getBlockIds(doc).join('');

  function storeWithFour() {
    return storeWith([P, 'one'], [P, 'two'], [P, 'three'], [P, 'four']);
  }

  /** A second tab whose updates reach `doc` as remote transactions. */
  function remoteOf(doc: Y.Doc) {
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    remote.on('update', (update: Uint8Array) => {
      Y.applyUpdate(doc, update, 'remote');
    });
    return remote;
  }

  it('starts idle and tracks the dragged block and its drop target', () => {
    const { store } = storeWithFour();
    expect(store.getDragSnapshot()).toEqual({ draggingId: null, dropTarget: null });
    store.startDrag('a');
    expect(store.getDragSnapshot()).toEqual({ draggingId: 'a', dropTarget: null });
    store.dragOver('c', 'after');
    expect(store.getDragSnapshot()).toEqual({ draggingId: 'a', dropTarget: { blockId: 'c', position: 'after' } });
  });

  it('has no drop target where the drop would not move the block', () => {
    const { store } = storeWithFour();
    store.startDrag('b');
    for (const [overId, position] of [
      ['b', 'before'],
      ['b', 'after'],
      ['a', 'after'],
      ['c', 'before'],
    ] as const) {
      store.dragOver('c', 'after');
      store.dragOver(overId, position);
      expect(store.getDragSnapshot().dropTarget).toBeNull();
    }
  });

  it('keeps the snapshot identity and does not notify while nothing changes', () => {
    const { store } = storeWithFour();
    const listener = vi.fn();
    store.subscribe(listener);
    const idle = store.getDragSnapshot();
    store.dragOver('c', 'after');
    store.cancelDrag();
    store.drop();
    expect(store.getDragSnapshot()).toBe(idle);
    expect(listener).not.toHaveBeenCalled();

    store.startDrag('a');
    store.dragOver('c', 'after');
    const over = store.getDragSnapshot();
    listener.mockClear();
    store.dragOver('c', 'after');
    expect(store.getDragSnapshot()).toBe(over);
    expect(listener).not.toHaveBeenCalled();
    // Another position that doesn't move the block either keeps the null target.
    store.dragOver('b', 'before');
    const none = store.getDragSnapshot();
    store.dragOver('a', 'after');
    expect(store.getDragSnapshot()).toBe(none);
  });

  it('ignores a drag of an unknown block and dragOver without a drag', () => {
    const { store } = storeWithFour();
    store.startDrag('x');
    store.dragOver('c', 'after');
    expect(store.getDragSnapshot()).toEqual({ draggingId: null, dropTarget: null });
  });

  it('moves a block down and up on drop, then ends the drag', () => {
    const { doc, store } = storeWithFour();
    store.startDrag('a');
    store.dragOver('c', 'after');
    store.drop();
    expect(ids(doc)).toBe('bcad');
    expect(store.getEditorSnapshot().blockIds).toEqual(['b', 'c', 'a', 'd']);
    expect(store.getDragSnapshot()).toEqual({ draggingId: null, dropTarget: null });

    store.startDrag('d');
    store.dragOver('b', 'before');
    store.drop();
    expect(ids(doc)).toBe('dbca');

    store.startDrag('b');
    store.dragOver('a', 'after');
    store.drop();
    expect(ids(doc)).toBe('dcab');
  });

  it('drops nothing without a target and moves nothing on cancel', () => {
    const { doc, store } = storeWithFour();
    store.startDrag('a');
    store.drop();
    expect(store.getDragSnapshot().draggingId).toBeNull();
    store.startDrag('a');
    store.dragOver('d', 'after');
    store.cancelDrag();
    store.drop();
    expect(ids(doc)).toBe('abcd');
    expect(store.getEditorSnapshot().canUndo).toBe(false);
  });

  it('moves as one undo step', () => {
    const { doc, store } = storeWithFour();
    store.startDrag('d');
    store.dragOver('a', 'before');
    store.drop();
    expect(ids(doc)).toBe('dabc');
    expect(store.getEditorSnapshot().canUndo).toBe(true);
    store.undo();
    expect(ids(doc)).toBe('abcd');
    expect(store.getEditorSnapshot()).toMatchObject({ canUndo: false, canRedo: true });
    store.redo();
    expect(ids(doc)).toBe('dabc');
  });

  it('leaves the caret of a focused block to the view, also on undo and redo', () => {
    const { store } = storeWithFour();
    store.focused('a');
    store.setText('a', 'one!', caret(2));
    store.startDrag('a');
    store.dragOver('d', 'after');
    store.drop();
    expect(caretOf(store)).toBeNull();
    // A click may have moved the caret since; the store doesn't see that.
    store.undo();
    expect(store.getBlocks().map((b) => b.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(caretOf(store)).toBeNull();
    store.redo();
    expect(caretOf(store)).toBeNull();
  });

  it('leaves the caret alone when the moved block was not focused', () => {
    const { store } = storeWithFour();
    store.focused('a');
    store.setText('a', 'one!', caret(2));
    store.startDrag('c');
    store.dragOver('a', 'before');
    store.drop();
    expect(caretOf(store)).toBeNull();
    expect(store.getBlocks().map((b) => b.id)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('closes the slash menu when a drag starts', () => {
    const { store } = storeWithFour();
    store.setText('a', 'one ', caret(4));
    store.setText('a', 'one /', caret(5));
    expect(store.getSlashMenuSnapshot().open).toBe(true);
    store.startDrag('b');
    expect(store.getSlashMenuSnapshot().open).toBe(false);
    expect(store.getDragSnapshot().draggingId).toBe('b');
  });

  it('cancels when another tab deletes the dragged block', () => {
    const { doc, store } = storeWithFour();
    const remote = remoteOf(doc);
    store.startDrag('a');
    store.dragOver('c', 'after');
    deleteBlock(remote, 'a');
    expect(store.getDragSnapshot()).toEqual({ draggingId: null, dropTarget: null });
    expect(() => {
      store.drop();
    }).not.toThrow();
    expect(ids(doc)).toBe('bcd');
    expect(store.getEditorSnapshot().canUndo).toBe(false);
  });

  it('keeps dragging, without a target, when another tab deletes the target block', () => {
    const { doc, store } = storeWithFour();
    const remote = remoteOf(doc);
    store.startDrag('a');
    store.dragOver('c', 'after');
    deleteBlock(remote, 'c');
    expect(store.getDragSnapshot()).toEqual({ draggingId: 'a', dropTarget: null });
    store.dragOver('d', 'after');
    store.drop();
    expect(ids(doc)).toBe('bda');
  });

  it('clears a target that a remote move turned into a no-op', () => {
    const { doc, store } = storeWithFour();
    const remote = remoteOf(doc);
    store.startDrag('a');
    store.dragOver('c', 'after');
    const remoteOrder = getOrder(remote);
    remote.transact(() => {
      remoteOrder.delete(0, 1);
      remoteOrder.insert(2, ['a']);
    });
    expect(ids(doc)).toBe('bcad');
    expect(store.getDragSnapshot()).toEqual({ draggingId: 'a', dropTarget: null });
  });

  it('does not throw when undo removed the target before the drop', () => {
    const { doc, store } = storeWith([P, 'one'], [P, 'two']);
    store.focusEnd();
    const added = getBlockIds(doc)[2] ?? '';
    store.startDrag('a');
    store.dragOver(added, 'after');
    store.undo();
    expect(store.getDragSnapshot()).toEqual({ draggingId: 'a', dropTarget: null });
    expect(() => {
      store.drop();
    }).not.toThrow();
    expect(ids(doc)).toBe('ab');
  });

  it('cancels when the dragged block is deleted in this tab', () => {
    const { doc, store } = storeWithFour();
    store.startDrag('b');
    store.dragOver('d', 'after');
    deleteBlock(doc, 'b');
    expect(store.getDragSnapshot().draggingId).toBeNull();
  });
});
