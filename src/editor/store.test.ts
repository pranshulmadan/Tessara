import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  LOCAL_ORIGIN,
  ROOT_BLOCK_ID,
  deleteBlock,
  getBlockIds,
  getBlockText,
  getBlocks,
  insertBlock,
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
    const before = { ids: store.getEditorSnapshot(), a: store.getBlockSnapshot('a'), b: store.getBlockSnapshot('b') };
    store.setText('a', 'one!', caret(4));
    expect(store.getBlockSnapshot('a')).not.toBe(before.a);
    expect(store.getBlockSnapshot('a')?.block.text).toBe('one!');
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

  it('undo and redo keys are handled but change nothing yet', () => {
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
