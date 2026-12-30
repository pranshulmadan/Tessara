import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { ROOT_BLOCK_ID, deleteBlock, ensureRootBlock, getBlocks, insertBlock, setText } from '../model';
import type { BlockKind } from '../model';
import { BROADCAST_ORIGIN } from '../sync/broadcast';
import type { CaretInfo } from './contracts';
import type { KeyInput } from './keyboard';
import { EditorStore } from './store';
import { DEFAULT_CAPTURE_TIMEOUT, UndoHistory } from './undo';

function key(k: string, modifiers: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput {
  return { key: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...modifiers };
}

function caret(offset: number): CaretInfo {
  return { offset, selectionLength: 0, onFirstLine: true, onLastLine: true };
}

const P: BlockKind = { type: 'paragraph' };
const H1: BlockKind = { type: 'heading', level: 1 };
const TODO: BlockKind = { type: 'todo' };

/** A document holding `blocks`, with ids a, b, c, ... */
function docWith(...blocks: [BlockKind, string][]): Y.Doc {
  const doc = new Y.Doc();
  let previous: string | null = null;
  let n = 0;
  for (const [kind, text] of blocks) {
    const id = String.fromCharCode(97 + n++);
    previous = insertBlock(doc, previous, kind, text, { generateId: () => id });
  }
  return doc;
}

function storeWith(...blocks: [BlockKind, string][]) {
  const doc = docWith(...blocks);
  return { doc, store: new EditorStore({ doc }) };
}

/** Relay updates between two docs like tab sync does, with its origin. */
function connect(a: Y.Doc, b: Y.Doc): void {
  const relay = (to: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin !== BROADCAST_ORIGIN) Y.applyUpdate(to, update, BROADCAST_ORIGIN);
  };
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), BROADCAST_ORIGIN);
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b), BROADCAST_ORIGIN);
  a.on('update', relay(b));
  b.on('update', relay(a));
}

/** This tab's store and another tab's, on synced documents. */
function twoTabs(...blocks: [BlockKind, string][]) {
  const doc = docWith(...blocks);
  const remoteDoc = new Y.Doc();
  connect(doc, remoteDoc);
  return { doc, store: new EditorStore({ doc }), remoteDoc, remote: new EditorStore({ doc: remoteDoc }) };
}

function shape(doc: Y.Doc): string[] {
  return getBlocks(doc).map((b) => `${b.type}${b.type === 'todo' && b.checked ? '[x]' : ''}:${b.text}`);
}

/** Type `typed` one character at a time at the end of block `id`, `gap` ms apart. */
function type(store: EditorStore, id: string, typed: string, gap = 0) {
  for (const char of typed) {
    const text = (store.getBlockSnapshot(id)?.block.text ?? '') + char;
    store.setText(id, text, caret(text.length));
    vi.advanceTimersByTime(gap);
  }
}

/** The pending caret request: the store keeps only the latest one. */
function caretOf(store: EditorStore) {
  for (const id of store.getEditorSnapshot().blockIds) {
    const request = store.getBlockSnapshot(id)?.caretRequest;
    if (request) return { id, offset: request.offset };
  }
  return null;
}

function history(store: EditorStore) {
  const { canUndo, canRedo } = store.getEditorSnapshot();
  return { canUndo, canRedo };
}

/** Wait long enough that the next keystroke starts a new step. */
function pause() {
  vi.advanceTimersByTime(DEFAULT_CAPTURE_TIMEOUT);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('UndoHistory', () => {
  it('records only LOCAL_ORIGIN transactions', () => {
    const doc = new Y.Doc();
    const undo = new UndoHistory(doc);
    ensureRootBlock(doc);
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    insertBlock(remote, ROOT_BLOCK_ID, P, 'remote', { generateId: () => 'r' });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote), BROADCAST_ORIGIN);
    // Storage providers apply loaded updates with themselves as the origin.
    setText(remote, 'r', 'remote!');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote), { name: 'storage' });
    expect(undo.canUndo).toBe(false);

    setText(doc, ROOT_BLOCK_ID, 'local');
    expect(undo.canUndo).toBe(true);
    undo.undo();
    expect(shape(doc)).toEqual(['paragraph:', 'paragraph:remote!']);
    expect(undo.canUndo).toBe(false);
    expect(undo.canRedo).toBe(true);
  });

  it('groups typing in one block by its clock and capture timeout', () => {
    const doc = docWith([P, '']);
    let time = 1000;
    const undo = new UndoHistory(doc, { captureTimeout: 100, now: () => time });
    const typeAt = (text: string, at: number) => {
      time = at;
      undo.type('a', { id: 'a', offset: text.length - 1 }, { id: 'a', offset: text.length }, () => {
        setText(doc, 'a', text, text.length);
      });
    };
    typeAt('x', 1000);
    typeAt('xy', 1099);
    typeAt('xyz', 1199);
    expect(undo.undo()).toEqual({ id: 'a', offset: 2 });
    expect(shape(doc)).toEqual(['paragraph:xy']);
    expect(undo.undo()).toEqual({ id: 'a', offset: 0 });
    expect(shape(doc)).toEqual(['paragraph:']);
    expect(undo.redo()).toEqual({ id: 'a', offset: 2 });
    expect(undo.redo()).toEqual({ id: 'a', offset: 3 });
    expect(undo.redo()).toBeNull();
  });

  it('keeps a local edit made outside type() and step() apart from typing', () => {
    const doc = docWith([P, '']);
    const undo = new UndoHistory(doc, { now: () => 0 });
    undo.type('a', { id: 'a', offset: 0 }, { id: 'a', offset: 1 }, () => setText(doc, 'a', 'x', 1));
    setText(doc, 'a', 'xy', 2);
    undo.type('a', { id: 'a', offset: 2 }, { id: 'a', offset: 3 }, () => setText(doc, 'a', 'xyz', 3));
    expect(undo.undo()).toEqual({ id: 'a', offset: 2 });
    expect(shape(doc)).toEqual(['paragraph:xy']);
    // The outside edit has no caret.
    expect(undo.undo()).toBeNull();
    expect(shape(doc)).toEqual(['paragraph:x']);
    expect(undo.undo()).toEqual({ id: 'a', offset: 0 });
    expect(shape(doc)).toEqual(['paragraph:']);
  });

  it('never lets typing join a step that is not typing', () => {
    const doc = docWith([P, 'ab']);
    const undo = new UndoHistory(doc, { now: () => 0 });
    const at = (offset: number) => ({ id: 'a', offset });
    undo.type('a', at(2), at(3), () => setText(doc, 'a', 'abc', 3));
    undo.step(at(3), () => setText(doc, 'a', 'abcd', 4), () => at(4));
    // An input that changes nothing records nothing, and doesn't reopen the typing step.
    undo.type('a', at(4), at(4), () => setText(doc, 'a', 'abcd', 4));
    undo.type('a', at(4), at(5), () => setText(doc, 'a', 'abcde', 5));
    expect(undo.undo()).toEqual(at(4));
    expect(shape(doc)).toEqual(['paragraph:abcd']);
    expect(undo.undo()).toEqual(at(3));
    expect(shape(doc)).toEqual(['paragraph:abc']);
  });

  it('records nothing for a step that changes nothing', () => {
    const doc = docWith([P, 'x']);
    const undo = new UndoHistory(doc);
    expect(undo.step(null, () => setText(doc, 'a', 'x'), () => null)).toBe(false);
    expect(undo.canUndo).toBe(false);
  });

  it('stops recording and drops its steps on destroy', () => {
    const doc = docWith([P, '']);
    const undo = new UndoHistory(doc);
    setText(doc, 'a', 'x');
    undo.destroy();
    expect(undo.canUndo).toBe(false);
    setText(doc, 'a', 'xy');
    expect(undo.undo()).toBeNull();
    expect(shape(doc)).toEqual(['paragraph:xy']);
  });
});

describe('EditorStore undo and redo', () => {
  it('undoes and redoes typing, restoring the caret and updating canUndo and canRedo', () => {
    const { doc, store } = storeWith([P, '']);
    expect(history(store)).toEqual({ canUndo: false, canRedo: false });
    type(store, 'a', 'Hello');
    expect(history(store)).toEqual({ canUndo: true, canRedo: false });

    store.undo();
    expect(shape(doc)).toEqual(['paragraph:']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 0 });
    expect(history(store)).toEqual({ canUndo: false, canRedo: true });

    store.redo();
    expect(shape(doc)).toEqual(['paragraph:Hello']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 5 });
    expect(history(store)).toEqual({ canUndo: true, canRedo: false });
  });

  it('routes Ctrl+Z to undo and Ctrl+Shift+Z and Ctrl+Y to redo', () => {
    const { doc, store } = storeWith([P, '']);
    type(store, 'a', 'ab');
    expect(store.handleKeyDown('a', key('z', { ctrlKey: true }), caret(2))).toBe(true);
    expect(shape(doc)).toEqual(['paragraph:']);
    expect(store.handleKeyDown('a', key('Z', { ctrlKey: true, shiftKey: true }), caret(0))).toBe(true);
    expect(shape(doc)).toEqual(['paragraph:ab']);
    store.undo();
    expect(store.handleKeyDown('a', key('y', { ctrlKey: true }), caret(0))).toBe(true);
    expect(shape(doc)).toEqual(['paragraph:ab']);
  });

  it('changes the editor snapshot only when canUndo or canRedo change', () => {
    const { store } = storeWith([P, '']);
    const listener = vi.fn();
    store.subscribe(listener);
    type(store, 'a', 'H');
    const first = store.getEditorSnapshot();
    expect(first.canUndo).toBe(true);
    type(store, 'a', 'i');
    pause();
    type(store, 'a', '!');
    expect(store.getEditorSnapshot()).toBe(first);
    expect(listener).toHaveBeenCalledTimes(3);

    store.undo();
    const undone = store.getEditorSnapshot();
    expect(undone).not.toBe(first);
    expect(undone).toMatchObject({ canUndo: true, canRedo: true });
    store.undo();
    expect(store.getEditorSnapshot()).toMatchObject({ canUndo: false, canRedo: true });
  });

  it('clears redo after a new local edit', () => {
    const { store } = storeWith([P, '']);
    type(store, 'a', 'ab');
    store.undo();
    type(store, 'a', 'c');
    expect(history(store)).toEqual({ canUndo: true, canRedo: false });
  });

  it('does nothing when there is nothing to undo or redo', () => {
    const { doc, store } = storeWith([P, 'x']);
    const updates = vi.fn();
    doc.on('update', updates);
    const before = store.getEditorSnapshot();
    store.undo();
    store.redo();
    expect(updates).not.toHaveBeenCalled();
    expect(store.getEditorSnapshot()).toBe(before);
    expect(caretOf(store)).toBeNull();
  });

  it('closes the slash menu when undo removes its "/"', () => {
    const { doc, store } = storeWith([P, 'ab']);
    type(store, 'a', ' /he');
    expect(store.getSlashMenuSnapshot().open).toBe(true);
    expect(store.handleKeyDown('a', key('z', { ctrlKey: true }), caret(6))).toBe(true);
    expect(shape(doc)).toEqual(['paragraph:ab']);
    expect(store.getSlashMenuSnapshot().open).toBe(false);
  });

  it('never leaves the document without a block', () => {
    const doc = new Y.Doc();
    const store = new EditorStore({ doc });
    const remoteDoc = new Y.Doc();
    connect(doc, remoteDoc);
    // Enter in the root block creates a second block; another tab then deletes the root.
    store.handleKeyDown(ROOT_BLOCK_ID, key('Enter'), caret(0));
    expect(store.getEditorSnapshot().blockIds).toHaveLength(2);
    deleteBlock(remoteDoc, ROOT_BLOCK_ID);
    store.undo();
    expect(store.getEditorSnapshot().blockIds).toEqual(['root-2']);
    expect(shape(doc)).toEqual(['paragraph:']);
    expect(shape(remoteDoc)).toEqual(['paragraph:']);
    // The new block isn't part of the undo history either.
    type(store, 'root-2', 'x');
    store.undo();
    store.undo();
    expect(store.getEditorSnapshot().blockIds).toEqual(['root-2']);
  });

  it('gives two editors that are apart the same new block when the last one is deleted', () => {
    const store = new EditorStore();
    const other = new EditorStore();
    for (const { doc } of [store, other]) deleteBlock(doc, ROOT_BLOCK_ID);
    type(store, 'root-2', 'mine');
    type(other, 'root-2', 'theirs');
    connect(store.doc, other.doc);
    for (const { doc } of [store, other]) {
      expect(['paragraph:minetheirs', 'paragraph:theirsmine']).toContain(shape(doc).join());
    }
  });

  it('undoes only its own text when two documents typed before they met', () => {
    const store = new EditorStore();
    const other = new EditorStore();
    type(store, ROOT_BLOCK_ID, 'mine');
    type(other, ROOT_BLOCK_ID, 'theirs');
    connect(store.doc, other.doc);
    expect(['paragraph:minetheirs', 'paragraph:theirsmine']).toContain(shape(store.doc).join());
    store.undo();
    expect(shape(store.doc)).toEqual(['paragraph:theirs']);
    other.undo();
    expect(shape(store.doc)).toEqual(['paragraph:']);
    expect(store.getEditorSnapshot()).toMatchObject({ blockIds: [ROOT_BLOCK_ID], canUndo: false });
  });

  it('stops working after destroy', () => {
    const { doc, store } = storeWith([P, '']);
    type(store, 'a', 'x');
    store.destroy();
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:x']);
  });
});

describe('Undo steps', () => {
  it('groups keystrokes less than 500 ms apart into one step', () => {
    const { doc, store } = storeWith([P, '']);
    type(store, 'a', 'Hel', 400);
    pause();
    type(store, 'a', 'lo', 100);
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:Hel']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:']);
    expect(history(store).canUndo).toBe(false);
  });

  it('starts a new step when typing moves to another block', () => {
    const { doc, store } = storeWith([P, ''], [P, '']);
    type(store, 'a', 'x');
    type(store, 'b', 'y');
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:x', 'paragraph:']);
    expect(caretOf(store)).toEqual({ id: 'b', offset: 0 });
  });

  it('starts a new step when typing moves elsewhere in the block', () => {
    const { doc, store } = storeWith([P, 'hello']);
    type(store, 'a', '!');
    store.setText('a', 'Xhello!', caret(1));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:hello!']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 0 });
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:hello']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 5 });
  });

  it('keeps typing, Backspace and Delete at one place in one step', () => {
    const { doc, store } = storeWith([P, 'hello']);
    store.setText('a', 'hexllo', caret(3));
    store.setText('a', 'hello', caret(2));
    store.setText('a', 'hllo', caret(1));
    store.setText('a', 'hlo', caret(1), 'deleteForward');
    store.setText('a', 'ho', caret(1), 'deleteForward');
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:hello']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 2 });
    expect(history(store).canUndo).toBe(false);
  });

  it('keeps typing in one step while another tab types earlier in the block', () => {
    const { doc, store, remote } = twoTabs([P, 'hello']);
    type(store, 'a', '!');
    remote.setText('a', 'Oh hello!', caret(3));
    type(store, 'a', '?');
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:Oh hello']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 8 });
    expect(history(store).canUndo).toBe(false);
  });

  it('keeps typing at the start in one step while another tab types there', () => {
    const { doc, store, remote } = twoTabs([P, 'hello']);
    store.setText('a', 'ello', caret(0), 'deleteForward');
    remote.setText('a', 'Xello', caret(1));
    // The browser's caret stays at the start.
    store.setText('a', '!Xello', caret(1));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:hXello']);
    expect(history(store).canUndo).toBe(false);
  });

  it('keeps a character typed in parts in one step, with the part selected in between', () => {
    const { doc, store } = storeWith([P, '']);
    type(store, 'a', 'caf');
    store.setText('a', 'caf´', { ...caret(3), selectionLength: 1 });
    store.setText('a', 'café', caret(4));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:']);
    expect(history(store).canUndo).toBe(false);
  });

  it('puts a letter left selected where it was typed, not behind an equal one', () => {
    const { doc, store } = storeWith([P, 'aba']);
    const remoteDoc = new Y.Doc();
    Y.applyUpdate(remoteDoc, Y.encodeStateAsUpdate(doc));
    // Yjs puts the lower id first, so a b inserted behind the old one would end up behind X.
    remoteDoc.clientID = 1;
    doc.clientID = 2;
    store.setText('a', 'abba', { ...caret(1), selectionLength: 1 });
    setText(remoteDoc, 'a', 'abXa', 3);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remoteDoc), BROADCAST_ORIGIN);
    // X was typed behind the old b, so both are behind the new one.
    expect(shape(doc)).toEqual(['paragraph:abbXa']);
  });

  it('remembers the caret before an input that leaves a selection', () => {
    const { doc, store } = storeWith([P, 'caf']);
    store.setText('a', 'caf´', { ...caret(3), selectionLength: 1 });
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:caf']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
  });

  it('remembers the caret before a deletion', () => {
    const { doc, store } = storeWith([P, 'Hello']);
    store.setText('a', 'Hel', caret(3));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:Hello']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 5 });
  });

  const discrete: [string, [BlockKind, string][], (store: EditorStore) => void][] = [
    ['a split (Enter)', [[P, 'ab']], (s) => s.handleKeyDown('a', key('Enter'), caret(1))],
    ['a merge (Backspace)', [[P, 'ab'], [P, 'cd']], (s) => s.handleKeyDown('b', key('Backspace'), caret(0))],
    ['a merge (Delete)', [[P, 'ab'], [P, 'cd']], (s) => s.handleKeyDown('a', key('Delete'), caret(3))],
    ['a conversion (Backspace in a heading)', [[H1, 'ab']], (s) => s.handleKeyDown('a', key('Backspace'), caret(0))],
    [
      'a move (Alt+Shift+ArrowDown)',
      [[P, 'ab'], [P, 'cd']],
      (s) => s.handleKeyDown('a', key('ArrowDown', { altKey: true, shiftKey: true }), caret(3)),
    ],
    ['a line break (Shift+Enter)', [[P, 'ab']], (s) => s.handleKeyDown('a', key('Enter', { shiftKey: true }), caret(3))],
    ['a to-do toggle', [[TODO, 'ab']], (s) => { s.toggleChecked('a'); }],
    ['a block added by focusEnd', [[P, 'ab']], (s) => { s.focusEnd(); }],
  ];

  it.each(discrete)('makes %s one step, apart from the typing around it', (_, blocks, act) => {
    const { doc, store } = storeWith(...blocks);
    const initial = shape(doc);
    type(store, 'a', '!');
    const typed = shape(doc);
    act(store);
    const acted = shape(doc);
    expect(acted).not.toEqual(typed);
    type(store, 'a', '?');

    store.undo();
    expect(shape(doc)).toEqual(acted);
    store.undo();
    expect(shape(doc)).toEqual(typed);
    store.undo();
    expect(shape(doc)).toEqual(initial);
    expect(history(store).canUndo).toBe(false);
    for (const state of [typed, acted]) {
      store.redo();
      expect(shape(doc)).toEqual(state);
    }
  });

  it('makes applying a slash command one step, apart from the typing around it', () => {
    const { doc, store } = storeWith([P, 'ab']);
    type(store, 'a', ' /h1');
    store.handleKeyDown('a', key('Enter'), caret(6));
    expect(shape(doc)).toEqual(['heading:ab ']);
    type(store, 'a', '?');
    store.undo();
    expect(shape(doc)).toEqual(['heading:ab ']);
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:ab /h1']);
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:ab']);
  });
});

describe('Undo caret restore', () => {
  it('puts the caret back around a split', () => {
    const { store } = storeWith([P, 'Hello']);
    store.handleKeyDown('a', key('Enter'), caret(2));
    const created = store.getEditorSnapshot().blockIds[1];
    store.undo();
    expect(store.getEditorSnapshot().blockIds).toEqual(['a']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 2 });
    store.redo();
    expect(store.getEditorSnapshot().blockIds).toEqual(['a', created]);
    expect(caretOf(store)).toEqual({ id: created, offset: 0 });
  });

  it('puts the caret back around a merge', () => {
    const { doc, store } = storeWith([P, 'ab'], [P, 'cd']);
    store.handleKeyDown('b', key('Backspace'), caret(0));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:ab', 'paragraph:cd']);
    expect(caretOf(store)).toEqual({ id: 'b', offset: 0 });
    store.redo();
    expect(shape(doc)).toEqual(['paragraph:abcd']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 2 });
  });

  it('puts the caret back around a move', () => {
    const { store } = storeWith([P, 'ab'], [P, 'cd']);
    store.handleKeyDown('a', key('ArrowDown', { altKey: true, shiftKey: true }), caret(1));
    store.requestCaret('b', 0);
    store.undo();
    expect(store.getEditorSnapshot().blockIds).toEqual(['a', 'b']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 1 });
    store.redo();
    expect(store.getEditorSnapshot().blockIds).toEqual(['b', 'a']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 1 });
  });

  it('puts the caret back around a slash command', () => {
    const { store } = storeWith([P, 'ab']);
    type(store, 'a', ' /h1');
    pause();
    store.selectSlash(0);
    store.undo();
    expect(caretOf(store)).toEqual({ id: 'a', offset: 6 });
    store.redo();
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
  });

  it('sends a new caret request each time, even to the same offset', () => {
    const { store } = storeWith([P, '']);
    type(store, 'a', 'x');
    store.undo();
    const first = store.getBlockSnapshot('a')?.caretRequest;
    store.redo();
    store.undo();
    const second = store.getBlockSnapshot('a')?.caretRequest;
    expect(second?.offset).toBe(first?.offset);
    expect(second?.seq).toBeGreaterThan(first?.seq ?? Infinity);
  });

  it('clamps the caret to text another tab shortened', () => {
    const { doc, store, remote } = twoTabs([P, 'Hello']);
    store.handleKeyDown('a', key('Enter'), caret(5));
    remote.setText('a', 'He', caret(2));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:He']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 2 });
  });

  it.each([
    ['at the end', 'hello', 5],
    ['in the middle', 'hello', 2],
    ['at the start', 'hello', 0],
    ['in an empty block', '', 0],
  ])('returns to where the typing was %s, with text from another tab on both sides', (_, text, at) => {
    const { store, remote } = twoTabs([P, text]);
    const [head, tail] = [text.slice(0, at), text.slice(at)];
    store.setText('a', `${head}!${tail}`, caret(at + 1));
    remote.setText('a', `${head}!_new${tail}`, caret(at + 5));
    remote.setText('a', `${head}Oh_!_new${tail}`, caret(at + 3));

    for (let i = 0; i < 2; i++) {
      store.undo();
      expect(shape(store.doc)).toEqual([`paragraph:${head}Oh__new${tail}`]);
      expect(caretOf(store)).toEqual({ id: 'a', offset: at + 3 });
      store.redo();
      expect(shape(store.doc)).toEqual([`paragraph:${head}Oh_!_new${tail}`]);
      expect(caretOf(store)).toEqual({ id: 'a', offset: at + 4 });
    }
  });

  it('returns to the start of typing that joined one step', () => {
    const { store, remote } = twoTabs([P, 'ab']);
    type(store, 'a', 'cd');
    remote.setText('a', 'abcdY', caret(5));
    remote.setText('a', 'abXcdY', caret(3));
    store.undo();
    expect(shape(store.doc)).toEqual(['paragraph:abXY']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
  });

  it('stays before a letter deleted with Delete between equal ones', () => {
    const { store } = storeWith([P, 'aaa']);
    store.setText('a', 'aa', caret(1), 'deleteForward');
    store.undo();
    expect(shape(store.doc)).toEqual(['paragraph:aaa']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 1 });
  });

  it.each([
    ['ab', 2],
    // With no character before the caret, it stays with the one after it.
    ['', 1],
  ])('puts the caret back around a merge with Delete after "%s" when another tab types there', (text, redone) => {
    const { store, remote } = twoTabs([P, text], [P, 'cd']);
    const end = text.length;
    store.handleKeyDown('a', key('Delete'), caret(end));
    remote.setText('a', `${text}Xcd`, caret(end + 1));
    store.undo();
    expect(shape(store.doc)).toEqual([`paragraph:${text}X`, 'paragraph:cd']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: end });
    store.redo();
    expect(shape(store.doc)).toEqual([`paragraph:${text}Xcd`]);
    expect(caretOf(store)).toEqual({ id: 'a', offset: redone });
  });

  it('stays at the end of a block after Enter there when another tab adds text to it', () => {
    const { store, remote } = twoTabs([P, 'ab']);
    store.handleKeyDown('a', key('Enter'), caret(2));
    remote.setText('a', 'abX', caret(3));
    store.undo();
    expect(caretOf(store)).toEqual({ id: 'a', offset: 2 });
  });

  it('returns to a letter deleted with Delete, behind text another tab added at the same time', () => {
    const { doc, store } = storeWith([P, 'hello']);
    const remoteDoc = new Y.Doc();
    Y.applyUpdate(remoteDoc, Y.encodeStateAsUpdate(doc));
    store.setText('a', 'helo', caret(2), 'deleteForward');
    setText(remoteDoc, 'a', 'heXllo', 3);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remoteDoc), BROADCAST_ORIGIN);
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:heXllo']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
  });

  it('stays behind text that undo brings back when another tab adds more', () => {
    const { store, remote } = twoTabs([P, 'hello']);
    store.setText('a', 'hel', caret(3));
    remote.setText('a', 'hel world', caret(9));

    store.undo();
    expect(shape(store.doc)).toEqual(['paragraph:hello world']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 5 });
  });

  it('moves with its text when another tab adds some at the start', () => {
    const { store, remote } = twoTabs([P, 'hello']);
    store.setText('a', '!hello', caret(1));
    remote.setText('a', 'Oh !hello', caret(3));

    store.undo();
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
  });

  it('requests no caret when another tab deleted its block', () => {
    const { doc, store, remoteDoc } = twoTabs([P, 'one'], [P, 'two']);
    store.handleKeyDown('b', key('Enter'), caret(1));
    deleteBlock(remoteDoc, 'b');
    expect(() => {
      store.undo();
    }).not.toThrow();
    expect(shape(doc)).toEqual(['paragraph:one']);
    expect(caretOf(store)).toBeNull();
  });
});

describe('Undo across tabs', () => {
  it('never undoes edits from another tab, even between local steps', () => {
    const { doc, store, remoteDoc, remote } = twoTabs([P, 'one'], [P, 'two']);
    type(store, 'a', '1');
    type(remote, 'b', '2');
    store.handleKeyDown('a', key('Enter'), caret(4));
    pause();
    type(remote, 'b', '3');
    expect(shape(doc)).toEqual(['paragraph:one1', 'paragraph:', 'paragraph:two23']);

    store.undo();
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:one', 'paragraph:two23']);
    expect(shape(remoteDoc)).toEqual(shape(doc));
    expect(history(store)).toEqual({ canUndo: false, canRedo: true });

    // The other tab undoes only its own steps.
    expect(history(remote).canUndo).toBe(true);
    remote.undo();
    expect(shape(doc)).toEqual(['paragraph:one', 'paragraph:two2']);
    remote.undo();
    expect(shape(doc)).toEqual(['paragraph:one', 'paragraph:two']);
    expect(history(remote).canUndo).toBe(false);
  });

  it('keeps redo available across edits from another tab', () => {
    const { doc, store, remote } = twoTabs([P, 'one'], [P, 'two']);
    type(store, 'a', '!');
    store.undo();
    type(remote, 'b', '?');
    expect(history(store).canRedo).toBe(true);
    store.redo();
    expect(shape(doc)).toEqual(['paragraph:one!', 'paragraph:two?']);
  });

  it('keeps text another tab typed into the block, and moves the caret with it', () => {
    const { doc, store, remote } = twoTabs([P, 'ab']);
    type(store, 'a', 'cd');
    remote.setText('a', 'Xabcd', caret(1));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:Xab']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
    remote.setText('a', 'XYab', caret(2));
    store.redo();
    expect(shape(doc)).toEqual(['paragraph:XYabcd']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 6 });
  });
});

describe('Undo with joined blocks', () => {
  /** Join block b into a with Backspace at its start. */
  const join = (store: EditorStore, id = 'b') => store.handleKeyDown(id, key('Backspace'), caret(0));

  it('shows both blocks again, with their kinds and what was typed in each meanwhile', () => {
    const { doc, store, remote } = twoTabs([P, 'ab'], [H1, 'cd'], [P, 'ef']);
    store.handleKeyDown('a', key('Delete'), caret(2));
    expect(shape(doc)).toEqual(['paragraph:abcd', 'paragraph:ef']);
    remote.setText('a', 'Xabcd', caret(1));
    remote.setText('a', 'XabcYd', caret(5));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:Xab', 'heading:cYd', 'paragraph:ef']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
    store.redo();
    expect(shape(doc)).toEqual(['paragraph:XabcYd', 'paragraph:ef']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
  });

  it('shows the second block where the first one was moved to', () => {
    const { doc, store, remote } = twoTabs([P, 'ab'], [P, 'cd'], [P, 'ef']);
    join(store);
    remote.handleKeyDown('a', key('ArrowDown', { altKey: true, shiftKey: true }), caret(0));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:ef', 'paragraph:ab', 'paragraph:cd']);
    expect(caretOf(store)).toEqual({ id: 'b', offset: 0 });
  });

  it.each([
    ['in the first block', 1],
    ['where they meet', 2],
    ['in the second block', 3],
  ])('returns to where the typing was %s, with text from another tab on both sides', (_, at) => {
    const { store, remote } = twoTabs([P, 'ab'], [P, 'cd']);
    join(store);
    const [head, tail] = ['abcd'.slice(0, at), 'abcd'.slice(at)];
    store.setText('a', `${head}!${tail}`, caret(at + 1));
    remote.setText('a', `${head}!_new${tail}`, caret(at + 5));
    remote.setText('a', `${head}Oh_!_new${tail}`, caret(at + 3));
    for (let i = 0; i < 2; i++) {
      store.undo();
      expect(shape(store.doc)).toEqual([`paragraph:${head}Oh__new${tail}`]);
      expect(caretOf(store)).toEqual({ id: 'a', offset: at + 3 });
      store.redo();
      expect(shape(store.doc)).toEqual([`paragraph:${head}Oh_!_new${tail}`]);
      expect(caretOf(store)).toEqual({ id: 'a', offset: at + 4 });
    }
  });

  it('returns to a deletion over both blocks', () => {
    const { store } = storeWith([P, 'ab'], [P, 'cd']);
    join(store);
    store.setText('a', 'ad', caret(1));
    store.undo();
    expect(shape(store.doc)).toEqual(['paragraph:abcd']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
    store.undo();
    expect(shape(store.doc)).toEqual(['paragraph:ab', 'paragraph:cd']);
  });

  it('puts the caret back around a split where two blocks meet', () => {
    const { doc, store } = storeWith([P, 'ab'], [P, 'cd']);
    join(store);
    store.handleKeyDown('a', key('Enter'), caret(2));
    expect(shape(doc)).toEqual(['paragraph:ab', 'paragraph:cd']);
    const created = store.getEditorSnapshot().blockIds[1];
    expect(caretOf(store)).toEqual({ id: created, offset: 0 });
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:abcd']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 2 });
    store.redo();
    expect(caretOf(store)).toEqual({ id: created, offset: 0 });
  });

  it('follows text that another tab joined to another block', () => {
    const { doc, store, remote } = twoTabs([P, 'ab'], [P, 'cd']);
    type(store, 'b', '!');
    join(remote);
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:abcd']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 4 });
  });

  it('follows text that another tab split off', () => {
    const { doc, store, remote } = twoTabs([P, 'ab'], [P, 'cd']);
    join(store);
    type(store, 'a', '!');
    remote.handleKeyDown('a', key('Enter'), caret(2));
    const created = store.getEditorSnapshot().blockIds[1];
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:ab', 'paragraph:cd']);
    expect(caretOf(store)).toEqual({ id: created, offset: 2 });
  });

  it('keeps typing over a join in one step while another tab types in the block', () => {
    const { doc, store, remote } = twoTabs([P, 'ab'], [P, 'cd']);
    join(store);
    store.setText('a', 'ab1cd', caret(3));
    remote.setText('a', 'Xab1cd', caret(1));
    store.setText('a', 'Xab12cd', caret(5));
    store.undo();
    expect(shape(doc)).toEqual(['paragraph:Xabcd']);
    expect(caretOf(store)).toEqual({ id: 'a', offset: 3 });
  });
});
