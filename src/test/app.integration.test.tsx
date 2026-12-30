import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import App from '../App';
import { getSelectionOffsets } from '../components/blocks/caret';
import { createEditorSession } from '../editor/session';
import type { EditorSession, EditorSessionOptions } from '../editor/session';
import { deleteBlock, getBlockIds, moveBlock, setKind, setText } from '../model';
import type { BlockKind } from '../model';

const sessions: EditorSession[] = [];
let roomCount = 0;

/** A fresh document (and IndexedDB database) for each test. */
function nextRoom(): string {
  roomCount += 1;
  return `app-test-${String(roomCount)}`;
}

function openSession(options: EditorSessionOptions): EditorSession {
  const session = createEditorSession(options);
  sessions.push(session);
  return session;
}

/** Two sessions relaying updates directly, so an edit in one lands in the other at a known moment. */
function openPair(): { a: EditorSession; b: EditorSession } {
  const a = openSession({ providers: [] });
  const b = openSession({ providers: [] });
  const remote = Symbol('remote');
  const relay = (from: Y.Doc, to: Y.Doc) => {
    from.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== remote) Y.applyUpdate(to, update, remote);
    });
  };
  relay(a.store.doc, b.store.doc);
  relay(b.store.doc, a.store.doc);
  return { a, b };
}

/** Render the app like src/app does, in StrictMode, and wait until storage has loaded. */
async function renderApp(session: EditorSession) {
  const view = render(
    <StrictMode>
      <App store={session.store} />
    </StrictMode>,
  );
  await act(() => session.whenLoaded);
  return view;
}

afterEach(() => {
  cleanup();
  for (const session of sessions.splice(0)) session.destroy();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'elementFromPoint');
});

function select(el: HTMLElement, offset: number): void {
  const range = document.createRange();
  const text = el.firstChild;
  if (text?.nodeType === Node.TEXT_NODE) range.setStart(text, offset);
  else range.setStart(el, 0);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** What the browser does on typing: the DOM text changes, then an input event fires. */
function type(el: HTMLElement, text: string, caret = text.length): void {
  el.textContent = text;
  select(el, caret);
  fireEvent.input(el);
}

function press(el: HTMLElement, key: string, caret: number, modifiers: Partial<KeyboardEventInit> = {}): void {
  select(el, caret);
  fireEvent.keyDown(el, { key, ...modifiers });
}

function texts(container: HTMLElement): string[] {
  return within(container)
    .queryAllByRole('textbox')
    .map((el) => el.textContent ?? '');
}

function textbox(index: number, container: HTMLElement = document.body): HTMLElement {
  const el = within(container).getAllByRole('textbox')[index];
  if (!el) throw new Error(`No block at index ${String(index)}`);
  return el;
}

describe('App', () => {
  it('shows no blocks and creates none until storage has loaded', async () => {
    const session = openSession({ room: nextRoom() });
    render(<App store={session.store} />);

    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(session.store.getEditorSnapshot().syncStatus.persistence).toBe('loading');
    expect(screen.getByRole('status')).toHaveTextContent(/^Loading…$/);
    fireEvent.click(screen.getByTestId('document-empty-space'));
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);

    await act(() => session.whenLoaded);

    expect(texts(document.body)).toEqual(['']);
    expect(session.store.getEditorSnapshot().syncStatus).toEqual({ persistence: 'saved', peers: 0 });
    expect(screen.getByRole('status')).toHaveTextContent(/^Saved locally$/);
  });

  it('types, splits, merges, runs a slash command, undoes and drags', async () => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);

    // Typing and Enter split.
    type(textbox(0), 'Hello world');
    press(textbox(0), 'Enter', 5);
    expect(texts(container)).toEqual(['Hello', ' world']);
    expect(textbox(1)).toHaveFocus();

    // Backspace at the start merges into the previous block.
    press(textbox(1), 'Backspace', 0);
    expect(texts(container)).toEqual(['Hello world']);
    expect(textbox(0)).toHaveFocus();
    expect(window.getSelection()?.focusOffset).toBe(5);

    // A slash command converts a new block into a heading.
    press(textbox(0), 'Enter', 11);
    type(textbox(1), '/');
    expect(screen.getByRole('listbox', { name: 'Slash commands' })).toBeInTheDocument();
    type(textbox(1), '/head');
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Heading 1');
    press(textbox(1), 'Enter', 5);
    expect(screen.queryByRole('listbox')).toBeNull();
    type(textbox(1), 'Title');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Title');

    // Undo reverts the typing, redo brings it back.
    press(textbox(1), 'z', 5, { ctrlKey: true });
    expect(texts(container)).toEqual(['Hello world', '']);
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    press(textbox(1), 'z', 0, { ctrlKey: true, shiftKey: true });
    expect(texts(container)).toEqual(['Hello world', 'Title']);

    // Drag the heading above the first block with the real pointer handling.
    // jsdom has no layout, so hit testing and the row's rect are stubbed.
    const rows = container.querySelectorAll<HTMLElement>('[data-block-id]');
    const firstRow = rows[0];
    if (!firstRow) throw new Error('No rows');
    vi.spyOn(firstRow, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 600, 40));
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => firstRow });
    const handles = screen.getAllByRole('button', { name: 'Drag to reorder block' });
    fireEvent.pointerDown(handles[1]!, { button: 0, clientX: 10, clientY: 160 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: 105 });
    expect(within(firstRow).getByTestId('drop-indicator')).toHaveAttribute('data-drop-position', 'before');
    fireEvent.pointerUp(window, { clientX: 10, clientY: 105 });
    expect(texts(container)).toEqual(['Title', 'Hello world']);

    // The move is one undo step.
    press(textbox(0), 'z', 0, { ctrlKey: true });
    expect(texts(container)).toEqual(['Hello world', 'Title']);
  });

  it('undoes a paste on its own, apart from the typing around it', async () => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    const el = textbox(0);
    clickInto(el, 0);
    type(el, 'a');
    fireEvent.paste(el, { clipboardData: { getData: () => 'PASTE' } });
    type(el, 'aPASTEb');
    press(el, 'z', 7, { ctrlKey: true });
    expect(texts(container)).toEqual(['aPASTE']);
    press(el, 'z', 6, { ctrlKey: true });
    expect(texts(container)).toEqual(['a']);
    expect(window.getSelection()?.focusOffset).toBe(1);
    press(el, 'z', 1, { ctrlKey: true, shiftKey: true });
    expect(texts(container)).toEqual(['aPASTE']);
  });

  it('undoes and redoes with the keyboard when no block has focus', async () => {
    const session = openSession({ room: nextRoom() });
    await renderApp(session);
    const { store } = session;
    const [id] = store.getEditorSnapshot().blockIds;
    act(() => {
      setKind(store.doc, id!, { type: 'todo' });
    });
    const checkbox = screen.getByRole('checkbox');
    checkbox.focus();
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    fireEvent.keyDown(checkbox, { key: 'z' });
    expect(checkbox).toBeChecked();

    expect(fireEvent.keyDown(checkbox, { key: 'z', ctrlKey: true })).toBe(false);
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toHaveFocus();
    fireEvent.keyDown(document.body, { key: 'y', ctrlKey: true });
    expect(checkbox).toBeChecked();

    // Another field keeps its own undo.
    const input = document.body.appendChild(document.createElement('input'));
    expect(fireEvent.keyDown(input, { key: 'z', ctrlKey: true })).toBe(true);
    input.remove();
    expect(checkbox).toBeChecked();
  });

  it('does not undo or redo while a block is dragged', async () => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    const { store } = session;
    type(textbox(0), 'one');
    press(textbox(0), 'Enter', 3);
    act(() => {
      store.startDrag(store.getEditorSnapshot().blockIds[0]!);
    });
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false);
    press(textbox(1), 'z', 0, { ctrlKey: true });
    expect(texts(container)).toEqual(['one', '']);
    act(() => {
      store.cancelDrag();
    });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(texts(container)).toEqual(['one']);
  });

  it.each([
    ['a space', ' hello', '/t hello', '/ hello'],
    ['a word', 'todo', '/xtodo', '/todo'],
    // The query reads "t" before and after.
    ['the same letter', 'todo', '/ttodo', '/todo'],
  ])('closes the slash menu on undo when its query is followed by %s', async (_name, start, typed, undone) => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    const el = textbox(0);
    type(el, start);
    clickInto(el, 0);
    type(el, `/${start}`, 1);
    window.getSelection()?.collapse(el.firstChild, 1);
    fireEvent.paste(el, { clipboardData: { getData: () => typed[1] } });
    expect(texts(container)).toEqual([typed]);
    expect(document.getElementById('slash-command-listbox')).toBeInTheDocument();
    el.normalize();
    press(el, 'z', 2, { ctrlKey: true });
    expect(texts(container)).toEqual([undone]);
    expect(document.getElementById('slash-command-listbox')).toBeNull();
  });

  it.each(['ead\n', '\n', '\r', 'ead\r\n', '\u2028', 'ead\u2029'])('closes the slash menu when %j is pasted into its query', async (pasted) => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    const el = textbox(0);
    clickInto(el, 0);
    type(el, '/');
    type(el, '/h');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.paste(el, { clipboardData: { getData: () => pasted } });
    expect(texts(container)).toEqual([pasted.startsWith('ead') ? '/head\n' : '/h\n']);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('names each to-do checkbox after its text', async () => {
    const session = openSession({ room: nextRoom() });
    await renderApp(session);
    const { store } = session;
    act(() => {
      setKind(store.doc, store.getEditorSnapshot().blockIds[0]!, { type: 'todo' });
    });
    expect(screen.getByRole('checkbox', { name: 'Toggle to-do' })).toBeInTheDocument();
    type(textbox(0), '   ');
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-label', 'Toggle to-do');
    type(textbox(0), 'Buy milk');
    expect(screen.getByRole('checkbox', { name: 'Toggle to-do: Buy milk' })).toBeInTheDocument();
  });

  it('ignores undo keys while composing outside a block, and after the editor is gone', async () => {
    const session = openSession({ room: nextRoom() });
    const { container, unmount } = await renderApp(session);
    type(textbox(0), 'one');
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, isComposing: true })).toBe(true);
    expect(texts(container)).toEqual(['one']);
    unmount();
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true);
    expect(session.store.getBlocks()[0]?.text).toBe('one');
  });

  it("runs the editor's undo and redo for the browser's own menu commands", async () => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    const { store } = session;
    const el = textbox(0);
    clickInto(el, 0);
    type(el, 'one');
    const send = (inputType: string, target: HTMLElement = el, isComposing = false) =>
      fireEvent(target, new InputEvent('beforeinput', { inputType, isComposing, bubbles: true, cancelable: true }));

    expect(send('insertText')).toBe(true);
    expect(send('historyUndo', el, true)).toBe(true);
    expect(texts(container)).toEqual(['one']);
    expect(send('historyUndo')).toBe(false);
    expect(texts(container)).toEqual(['']);
    expect(send('historyRedo')).toBe(false);
    expect(texts(container)).toEqual(['one']);

    act(() => {
      store.startDrag(store.getEditorSnapshot().blockIds[0]!);
    });
    expect(send('historyUndo')).toBe(false);
    expect(texts(container)).toEqual(['one']);
    act(() => {
      store.cancelDrag();
    });

    // Another field keeps its own undo.
    const input = document.body.appendChild(document.createElement('input'));
    expect(send('historyUndo', input)).toBe(true);
    input.remove();
    expect(texts(container)).toEqual(['one']);
  });

  it('takes the keys that change blocks, but does nothing, while a block is dragged', async () => {
    const { container, store } = await renderWithRemote('One', 'Two', 'Three');
    act(() => {
      store.startDrag(store.getEditorSnapshot().blockIds[1]!);
    });
    const el = textbox(1);
    select(el, 0);
    const send = (key: string, modifiers: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(el, { key, ...modifiers });
    expect(send('Backspace')).toBe(false);
    expect(send('Enter')).toBe(false);
    expect(send('Enter', { shiftKey: true })).toBe(false);
    expect(send('ArrowDown', { altKey: true, shiftKey: true })).toBe(false);
    expect(texts(container)).toEqual(['One', 'Two', 'Three']);
    // Other keys are left alone.
    expect(send('Escape')).toBe(true);
    expect(send('c', { ctrlKey: true })).toBe(true);
    act(() => {
      store.cancelDrag();
    });
    expect(send('Backspace')).toBe(false);
    expect(texts(container)).toEqual(['OneTwo', 'Three']);
  });

  it('puts the caret back where it was when undoing Delete', async () => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    const el = textbox(0);
    clickInto(el, 0);
    fireEvent.paste(el, { clipboardData: { getData: () => 'abcd' } });
    for (const text of ['acd', 'ad']) {
      el.textContent = text;
      select(el, 1);
      fireEvent(el, new InputEvent('input', { bubbles: true, inputType: 'deleteContentForward' }));
    }
    press(el, 'z', 1, { ctrlKey: true });
    expect(texts(container)).toEqual(['abcd']);
    expect(window.getSelection()?.focusOffset).toBe(1);
  });

  it('puts the caret behind a deleted selection when undoing Delete', async () => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    const el = textbox(0);
    clickInto(el, 0);
    fireEvent.paste(el, { clipboardData: { getData: () => 'abcd' } });
    el.normalize();
    clickInto(el, 1, 3);
    fireEvent.keyDown(el, { key: 'Delete' });
    el.textContent = 'ad';
    select(el, 1);
    fireEvent(el, new InputEvent('input', { bubbles: true, inputType: 'deleteContentForward' }));
    press(el, 'z', 1, { ctrlKey: true });
    expect(texts(container)).toEqual(['abcd']);
    expect(window.getSelection()?.focusOffset).toBe(3);
  });

  it('does not toggle a to-do while a block is dragged', async () => {
    const { store } = await renderWithRemote('One', 'Two');
    const [first] = store.getEditorSnapshot().blockIds;
    act(() => {
      setKind(store.doc, first!, { type: 'todo' });
      store.startDrag(first!);
    });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    act(() => {
      store.cancelDrag();
    });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('opens no slash menu while a block is dragged', async () => {
    const { container, store } = await renderWithRemote('', 'Two');
    act(() => {
      store.startDrag(store.getEditorSnapshot().blockIds[0]!);
    });
    type(textbox(0), '/');
    expect(texts(container)).toEqual(['/', 'Two']);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens no slash menu for a pasted "/"', async () => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    clickInto(textbox(0), 0);
    fireEvent.paste(textbox(0), { clipboardData: { getData: () => '/' } });
    expect(texts(container)).toEqual(['/']);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('undoes one step per key press in a block', async () => {
    const session = openSession({ room: nextRoom() });
    const { container } = await renderApp(session);
    type(textbox(0), 'one');
    press(textbox(0), 'Enter', 3);
    press(textbox(1), 'Enter', 0);
    expect(texts(container)).toEqual(['one', '', '']);
    press(textbox(2), 'z', 0, { ctrlKey: true });
    expect(texts(container)).toEqual(['one', '']);
  });

  it('keeps edits across a reload', async () => {
    const room = nextRoom();
    const first = openSession({ room });
    await renderApp(first);
    type(textbox(0), 'Saved text');
    press(textbox(0), 'Enter', 10);
    type(textbox(1), 'Second');
    cleanup();
    first.destroy();

    const second = openSession({ room });
    const { container } = await renderApp(second);
    expect(texts(container)).toEqual(['Saved text', 'Second']);
  });

  it("keeps another tab's text out of the selection when it lands at its start", async () => {
    const room = nextRoom();
    const a = openSession({ room });
    const b = openSession({ room });
    const tabA = (await renderApp(a)).container;
    const tabB = (await renderApp(b)).container;
    type(textbox(0, tabA), 'hello world');
    await waitFor(() => {
      expect(texts(tabB)).toEqual(['hello world']);
    });
    const text = textbox(0, tabB);
    text.focus();
    window.getSelection()?.setBaseAndExtent(text.firstChild!, 6, text.firstChild!, 11);

    // Not typed: both tabs share this page's selection.
    setText(a.store.doc, getBlockIds(a.store.doc)[0]!, 'hello big world');
    await waitFor(() => {
      expect(texts(tabB)).toEqual(['hello big world']);
    });
    expect(window.getSelection()?.toString()).toBe('world');
  });

  it('shows edits from another tab live', async () => {
    const room = nextRoom();
    const a = openSession({ room });
    const b = openSession({ room });
    const tabA = (await renderApp(a)).container;
    const tabB = (await renderApp(b)).container;
    await waitFor(() => {
      expect(b.store.getEditorSnapshot().syncStatus.peers).toBe(1);
    });
    expect(within(tabB).getByRole('status')).toHaveTextContent('Saved locally, 1 other tab open');

    type(textbox(0, tabA), 'From A');
    press(textbox(0, tabA), 'Enter', 6);
    await waitFor(() => {
      expect(texts(tabB)).toEqual(['From A', '']);
    });

    type(textbox(1, tabB), 'From B');
    await waitFor(() => {
      expect(texts(tabA)).toEqual(['From A', 'From B']);
    });

    // A merge in tab A removes a block whose row tab B is showing.
    const errors = vi.spyOn(console, 'error');
    press(textbox(1, tabA), 'Backspace', 0);
    await waitFor(() => {
      expect(texts(tabB)).toEqual(['From AFrom B']);
    });
    expect(errors).not.toHaveBeenCalled();
  });

  it('unmounts the row of a block another tab deleted', async () => {
    const { a, b } = openPair();
    const tabA = (await renderApp(a)).container;
    const tabB = (await renderApp(b)).container;

    type(textbox(0, tabA), 'One');
    press(textbox(0, tabA), 'Enter', 3);
    type(textbox(1, tabA), 'Two');
    expect(texts(tabB)).toEqual(['One', 'Two']);

    // Tab B has the second block focused when tab A merges it away.
    const errors = vi.spyOn(console, 'error');
    act(() => {
      textbox(1, tabB).focus();
    });
    press(textbox(1, tabA), 'Backspace', 0);

    expect(texts(tabA)).toEqual(['OneTwo']);
    expect(texts(tabB)).toEqual(['OneTwo']);
    expect(errors).not.toHaveBeenCalled();
  });
});

/** `el` has focus, with the selection in its text. The focus comes before the anchor when it was made backward. */
function expectSelection(el: HTMLElement, anchor: number, focus = anchor): void {
  expect(el).toHaveFocus();
  const selection = window.getSelection();
  expect(selection?.anchorNode).toBe(el.firstChild);
  expect(selection?.focusNode).toBe(el.firstChild);
  expect([selection?.anchorOffset, selection?.focusOffset]).toEqual([anchor, focus]);
}

/** Focus a block and select in it, as the mouse does: the editor sees no key and no input. */
function clickInto(el: HTMLElement, anchor: number, focus = anchor): void {
  act(() => {
    el.focus();
  });
  window.getSelection()?.setBaseAndExtent(el.firstChild ?? el, anchor, el.firstChild ?? el, focus);
}

/**
 * One tab renders the app with a block per text. The other only edits the
 * document: both tabs would share jsdom's one focus and selection.
 */
async function renderWithRemote(...lines: string[]) {
  const { a, b } = openPair();
  const { container } = await renderApp(a);
  lines.forEach((line, index) => {
    if (index > 0) press(textbox(index - 1), 'Enter', textbox(index - 1).textContent?.length ?? 0);
    type(textbox(index), line);
  });
  const { doc } = b.store;
  const id = (index: number) => a.store.getEditorSnapshot().blockIds[index]!;
  return {
    container,
    store: a.store,
    remote: {
      setKind: (index: number, kind: BlockKind) => {
        act(() => {
          setKind(doc, id(index), kind);
        });
      },
      setText: (index: number, text: string) => {
        act(() => {
          setText(doc, id(index), text);
        });
      },
      remove: (index: number) => {
        act(() => {
          deleteBlock(doc, id(index));
        });
      },
      move: (index: number, toIndex: number) => {
        act(() => {
          moveBlock(doc, id(index), toIndex);
        });
      },
    },
  };
}

describe('Focus while another tab edits', () => {
  it('does not take the caret back to a new block when its type changes', async () => {
    const { remote } = await renderWithRemote('One', 'Two');
    press(textbox(0), 'Enter', 3); // The new block 1 took the caret.
    expect(textbox(1)).toHaveFocus();
    clickInto(textbox(0), 1);
    remote.setKind(1, { type: 'heading', level: 1 });
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expectSelection(textbox(0), 1);
  });

  it('does not take the caret back to its first offset when the type changes', async () => {
    const { remote } = await renderWithRemote('One');
    press(textbox(0), 'Enter', 3);
    type(textbox(1), 'Two');
    remote.setKind(1, { type: 'todo' });
    expectSelection(textbox(1), 3);
  });

  it('does not replay an applied caret request when the app mounts again', async () => {
    const { store } = await renderWithRemote('One');
    press(textbox(0), 'Enter', 3);
    expect(textbox(1)).toHaveFocus();
    cleanup();
    render(
      <StrictMode>
        <App store={store} />
      </StrictMode>,
    );
    expect(texts(document.body)).toEqual(['One', '']);
    expect(document.activeElement).toBe(document.body);
  });

  it('applies a caret request made before its block is on screen', async () => {
    const session = openSession({ providers: [] });
    await session.whenLoaded;
    session.store.focusEnd();
    await renderApp(session);
    expect(textbox(0)).toHaveFocus();
  });

  it.each<[string, BlockKind]>([
    ['paragraph', { type: 'paragraph' }],
    ['heading', { type: 'heading', level: 2 }],
    ['to-do', { type: 'todo' }],
    ['bulleted', { type: 'bulleted' }],
  ])('keeps focus and selection when the focused block becomes a %s', async (_name, kind) => {
    const { store, remote } = await renderWithRemote('One', 'Two');
    // Start from another type, so every change is a real one.
    remote.setKind(0, kind.type === 'bulleted' ? { type: 'todo' } : { type: 'bulleted' });
    clickInto(textbox(0), 3, 1);
    remote.setKind(0, kind);
    expect(store.getBlocks()[0]?.type).toBe(kind.type);
    expectSelection(textbox(0), 3, 1);
  });

  it.each([
    ['down', 0, 0, 2, ['Two', 'Three', 'One']],
    ['up past the focused block', 1, 2, 0, ['Three', 'One', 'Two']],
  ])('keeps focus and selection when another tab moves a block %s', async (_name, focused, from, to, after) => {
    const { container, remote } = await renderWithRemote('One', 'Two', 'Three');
    const el = textbox(focused);
    clickInto(el, 3, 1);
    remote.move(from, to);
    expect(texts(container)).toEqual(after);
    expectSelection(el, 3, 1);
  });

  it('keeps the slash menu of a block another tab moves, and moves the menu with it', async () => {
    const { container, remote } = await renderWithRemote('One', 'Two');
    press(textbox(0), 'Enter', 3);
    const el = textbox(1);
    type(el, '/');
    type(el, '/head');
    const row = el.closest<HTMLElement>('[data-block-id]')!;
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 300, 600, 40));
    remote.move(1, 0);
    expect(texts(container)).toEqual(['/head', 'One', 'Two']);
    const menu = screen.getByRole('listbox', { name: 'Slash commands' });
    expect(menu).toHaveStyle({ top: '346px' });
    press(el, 'Enter', 5);
    expect(screen.getByRole('heading', { level: 1 })).toContainElement(el);
    expect(el).toHaveFocus();
  });

  it.each([
    ['another block', 0, 1, ['Two', 'One']],
    ['the focused block', 1, 1, ['Two', 'One']],
  ])('keeps the clicked caret when dragging %s', async (_name, focused, dragged, after) => {
    const { container, store } = await renderWithRemote('One', 'Two');
    const el = textbox(focused);
    clickInto(el, 1, 2);
    const [first, second] = store.getEditorSnapshot().blockIds;
    act(() => {
      store.startDrag(dragged === 1 ? second! : first!);
      store.dragOver(dragged === 1 ? first! : second!, dragged === 1 ? 'before' : 'after');
      store.drop();
    });
    expect(texts(container)).toEqual(after);
    expectSelection(el, 1, 2);
    act(store.undo);
    expect(texts(container)).toEqual(['One', 'Two']);
    expectSelection(el, 1, 2);
    act(store.redo);
    expect(texts(container)).toEqual(after);
    expectSelection(el, 1, 2);
  });

  it.each([
    ['forward', 6, 11],
    ['backward', 11, 6],
  ])('keeps a %s selection when another tab types in the same block', async (_name, anchor, focus) => {
    const { remote } = await renderWithRemote('hello world');
    const el = textbox(0);
    clickInto(el, anchor, focus);
    remote.setText(0, 'hello world!');
    expect(el.textContent).toBe('hello world!');
    expectSelection(el, anchor, focus);
    // A selection past the new end is cut off there.
    remote.setText(0, 'hello wo');
    expectSelection(el, Math.min(anchor, 8), Math.min(focus, 8));
  });

  it.each([
    ['deletes from', '/xtodo', '/todo', false],
    ['adds a space to', '/t hello', '/  hello', false],
    ['types after', '/t hello', '/t hello!', true],
  ])('when another tab %s the slash query, the menu open state is right', async (_name, typed, remoteText, open) => {
    const { remote } = await renderWithRemote(typed.slice(2));
    const el = textbox(0);
    clickInto(el, 0);
    type(el, `/${typed.slice(2)}`, 1);
    type(el, typed, 2);
    expect(document.getElementById('slash-command-listbox')).toBeInTheDocument();
    remote.setText(0, remoteText);
    expect(document.getElementById('slash-command-listbox') !== null).toBe(open);
  });

  it('forgets the focused block when another tab deletes it', async () => {
    const { store, remote } = await renderWithRemote('One', 'Two');
    clickInto(textbox(1), 0);
    expect(store.getFocusedId()).toBe(store.getEditorSnapshot().blockIds[1]);
    remote.remove(1);
    expect(store.getFocusedId()).toBeNull();
  });

  it('keeps dragging when another tab deletes the block under the pointer', async () => {
    const { container, remote } = await renderWithRemote('One', 'Two', 'Three');
    const rows = [...container.querySelectorAll<HTMLElement>('[data-block-id]')];
    rows.forEach((row, i) => vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100 + i * 40, 600, 40)));
    let over: Element | null = rows[2]!;
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => over });
    fireEvent.pointerDown(screen.getAllByRole('button', { name: 'Drag to reorder block' })[0]!, { button: 0, clientX: 10, clientY: 110 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: 215 });
    expect(screen.getByTestId('drop-indicator')).toBeInTheDocument();
    remote.remove(2);
    expect(screen.queryByTestId('drop-indicator')).toBeNull();
    over = rows[1]!;
    fireEvent.pointerMove(window, { clientX: 10, clientY: 175 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 175 });
    expect(texts(container)).toEqual(['Two', 'One']);
    expect(document.body.style.cursor).toBe('');
  });

  it.each([
    ['keeps the target between and below the blocks', 300, ['Two', 'One']],
    ['keeps the target just left of the blocks', -48, ['Two', 'One']],
    ['keeps the target just right of the blocks', 648, ['Two', 'One']],
    ['cancels a drop far to the left of the blocks', -49, ['One', 'Two']],
    ['cancels a drop far to the right of the blocks', 649, ['One', 'Two']],
  ])('%s', async (_name, x, after) => {
    const { container } = await renderWithRemote('One', 'Two');
    const rows = [...container.querySelectorAll<HTMLElement>('[data-block-id]')];
    vi.spyOn(rows[1]!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 140, 600, 40));
    vi.spyOn(rows[0]!.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 600, 80));
    let over: Element | null = rows[1]!;
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => over });
    fireEvent.pointerDown(screen.getAllByRole('button', { name: 'Drag to reorder block' })[0]!, { button: 0, clientX: 10, clientY: 110 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 175 });
    over = null;
    fireEvent.pointerMove(window, { clientX: x, clientY: 200 });
    expect(screen.queryByTestId('drop-indicator') !== null).toBe(after[0] === 'Two');
    fireEvent.pointerUp(window, { clientX: x, clientY: 200 });
    expect(texts(container)).toEqual(after);
  });

  it('keeps the selection when the keyboard moves its block', async () => {
    const { container } = await renderWithRemote('One', 'Two');
    const el = textbox(1);
    clickInto(el, 0, 2);
    fireEvent.keyDown(el, { key: 'ArrowUp', altKey: true, shiftKey: true });
    expect(texts(container)).toEqual(['Two', 'One']);
    expectSelection(el, 0, 2);
  });
});

describe('Input method composition while another tab edits', () => {
  /** An input method replaces its text with `text`, as the browser reports it. */
  function compose(el: HTMLElement, text: string, caret: number): void {
    const node = el.firstChild ?? el.appendChild(document.createTextNode(''));
    node.textContent = text;
    select(el, caret);
    fireEvent.input(el, { isComposing: true });
  }

  /** End the composition and let the block settle. */
  async function endComposition(el: HTMLElement): Promise<void> {
    fireEvent.compositionEnd(el);
    await act(() => new Promise((resolve) => setTimeout(resolve)));
  }

  it('leaves the DOM alone while composing and keeps both edits', async () => {
    const { store, remote } = await renderWithRemote('Hello world');
    const el = textbox(0);
    clickInto(el, 5);
    const node = el.firstChild;
    fireEvent.compositionStart(el);
    compose(el, 'Hellok world', 6);

    // The other tab edits before and after the composed text.
    remote.setText(0, 'Oh, Hellok world');
    remote.setText(0, 'Oh, Hellok world!');
    expect(el.firstChild).toBe(node);
    expect(el.textContent).toBe('Hellok world');
    expectSelection(el, 6);

    // What is composed next still reaches the document, without undoing the remote edit.
    compose(el, 'Helloか world', 6);
    expect(store.getBlocks()[0]?.text).toBe('Oh, Helloか world!');
    expect(el.firstChild).toBe(node);
    compose(el, 'Helloかな world', 7);
    await endComposition(el);
    expect(store.getBlocks()[0]?.text).toBe('Oh, Helloかな world!');
    expect(el.textContent).toBe('Oh, Helloかな world!');
    expectSelection(el, 11);

    // Typing goes on as usual.
    type(el, 'Oh, Helloかな, world!', 12);
    expect(store.getBlocks()[0]?.text).toBe('Oh, Helloかな, world!');
  });

  it('keeps text another tab deletes around the composition deleted', async () => {
    const { store, remote } = await renderWithRemote('one two three');
    const el = textbox(0);
    clickInto(el, 7);
    fireEvent.compositionStart(el);
    compose(el, 'one twoé three', 8);
    remote.setText(0, 'twoé three');
    remote.setText(0, 'twoé');
    compose(el, 'one twoéa three', 9);
    await endComposition(el);
    expect(store.getBlocks()[0]?.text).toBe('twoéa');
    expect(el.textContent).toBe('twoéa');
    expectSelection(el, 5);
  });

  it('settles before a key pressed right after the composition', async () => {
    const { container, remote } = await renderWithRemote('ab');
    const el = textbox(0);
    clickInto(el, 1);
    fireEvent.compositionStart(el);
    compose(el, 'aéb', 2);
    remote.setText(0, 'Xaéb');
    fireEvent.compositionEnd(el);
    fireEvent.keyDown(el, { key: 'Enter' });
    expect(texts(container)).toEqual(['Xaé', 'b']);
    expect(textbox(1)).toHaveFocus();
  });

  it('waits for a composition that starts right after another', async () => {
    const { store, remote } = await renderWithRemote('x');
    const el = textbox(0);
    clickInto(el, 1);
    fireEvent.compositionStart(el);
    compose(el, 'x한', 2);
    remote.setText(0, '- x한');
    fireEvent.compositionEnd(el);
    fireEvent.compositionStart(el);
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(el.textContent).toBe('x한');
    compose(el, 'x한글', 3);
    await endComposition(el);
    expect(store.getBlocks()[0]?.text).toBe('- x한글');
    expect(el.textContent).toBe('- x한글');
  });

  it('keeps both edits when focus leaves without the composition ending', async () => {
    const { container, remote } = await renderWithRemote('ab', 'other');
    const el = textbox(0);
    clickInto(el, 2);
    fireEvent.compositionStart(el);
    compose(el, 'abé', 3);
    remote.setText(0, 'Xabé');
    clickInto(textbox(1), 2);
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(texts(container)).toEqual(['Xabé', 'other']);
    expectSelection(textbox(1), 2);
  });

  it('keeps a selection made right after the composition', async () => {
    const { container, remote } = await renderWithRemote('first', 'ab');
    const el = textbox(1);
    clickInto(el, 2);
    fireEvent.compositionStart(el);
    compose(el, 'abé', 3);
    remote.setText(1, 'abé!');
    fireEvent.compositionEnd(el);
    // Backwards, up to the start: Backspace must not see a bare caret there and merge the blocks.
    clickInto(el, 3, 0);
    fireEvent.keyDown(el, { key: 'Backspace' });
    expect(texts(container)).toEqual(['first', 'abé!']);
    expectSelection(el, 3, 0);
  });

  it('leaves the DOM alone when a modifier key is pressed while composing', async () => {
    const { store, remote } = await renderWithRemote('ab');
    const el = textbox(0);
    clickInto(el, 2);
    const node = el.firstChild;
    fireEvent.compositionStart(el);
    compose(el, 'abé', 3);
    remote.setText(0, 'Xabé');
    fireEvent.keyDown(el, { key: 'Shift', shiftKey: true });
    fireEvent.keyDown(el, { key: 'NumLock' });
    expect(el.firstChild).toBe(node);
    expect(el.textContent).toBe('abé');
    await endComposition(el);
    expect(el.textContent).toBe('Xabé');
    expect(store.getBlocks()[0]?.text).toBe('Xabé');
  });

  it('places text the browser commits without an input event after focus left', async () => {
    const { store, remote } = await renderWithRemote('aa', 'other');
    const el = textbox(0);
    clickInto(el, 2);
    fireEvent.compositionStart(el);
    remote.setText(0, 'aXa');
    clickInto(textbox(1), 2);
    el.firstChild!.nodeValue = 'aaa';
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(store.getBlocks()[0]?.text).toBe('aXaa');
    expect(el.textContent).toBe('aXaa');
    expectSelection(textbox(1), 2);
  });

  it('keeps composed text when a click below the document asks for the caret', async () => {
    const { store } = await renderWithRemote('');
    const el = textbox(0);
    clickInto(el, 0);
    fireEvent.compositionStart(el);
    el.textContent = 'あ';
    act(() => {
      el.blur();
    });
    fireEvent.click(screen.getByTestId('document-empty-space'));
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(store.getBlocks()[0]?.text).toBe('あ');
    expect(textbox(0).textContent).toBe('あ');
  });

  it.each([
    ['with', true],
    ['without', false],
  ])('opens no slash menu for a "/" committed after focus left, %s an input event', async (_, input) => {
    const { store } = await renderWithRemote('hello ', 'other');
    const el = textbox(0);
    clickInto(el, 6);
    fireEvent.compositionStart(el);
    clickInto(textbox(1), 2);
    el.firstChild!.nodeValue = 'hello /';
    if (input) fireEvent.input(el);
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(store.getBlocks()[0]?.text).toBe('hello /');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('pastes after the composed text and keeps both edits', async () => {
    const { store, remote } = await renderWithRemote('ab');
    const el = textbox(0);
    clickInto(el, 2);
    fireEvent.compositionStart(el);
    compose(el, 'abé', 3);
    remote.setText(0, 'Xabé');
    fireEvent.paste(el, { clipboardData: { getData: () => 'PASTE' } });
    // The paste settles the composition; it doesn't wait for its end.
    expect(el.textContent).toBe('XabéPASTE');
    expect(getSelectionOffsets(el)).toEqual({ anchor: 9, focus: 9 });
    await endComposition(el);
    expect(store.getBlocks()[0]?.text).toBe('XabéPASTE');
    expect(el.textContent).toBe('XabéPASTE');
    expect(getSelectionOffsets(el)).toEqual({ anchor: 9, focus: 9 });
  });

  it('shows the placeholder again when a command ends the composition without an event', async () => {
    await renderWithRemote('');
    const el = textbox(0);
    clickInto(el, 0);
    fireEvent.compositionStart(el);
    compose(el, '/', 1);
    compose(el, '/head', 5);
    fireEvent.click(screen.getAllByRole('option')[0]!);
    expect(await screen.findByText('Heading 1')).toBeInTheDocument();
  });

  it('opens no slash menu for a "/" committed after the window lost focus', async () => {
    const { store } = await renderWithRemote('hello ');
    const el = textbox(0);
    clickInto(el, 6);
    fireEvent.compositionStart(el);
    // The element stays document.activeElement when another window takes focus.
    fireEvent.blur(el);
    expect(document.activeElement).toBe(el);
    compose(el, 'hello /', 7);
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(store.getBlocks()[0]?.text).toBe('hello /');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('keeps the trailing line break the DOM needs while composing', async () => {
    const { remote } = await renderWithRemote('ab\n');
    const el = textbox(0);
    clickInto(el, 3);
    fireEvent.compositionStart(el);
    remote.setText(0, 'ab');
    expect(el.textContent).toBe('ab\n');
    expect(el.lastChild).toBeInstanceOf(HTMLBRElement);
    await endComposition(el);
    expect(el.textContent).toBe('ab');
    expect(el.querySelector('br')).toBeNull();
  });

  it('restores the trailing line break after the composition', async () => {
    const { remote } = await renderWithRemote('ab\n');
    const el = textbox(0);
    clickInto(el, 3);
    fireEvent.compositionStart(el);
    remote.setText(0, 'Xab\n');
    el.querySelector('br')?.remove();
    fireEvent.input(el);
    expect(el.lastChild).toBeInstanceOf(HTMLBRElement);
    remote.setText(0, 'ab\n');
    el.querySelector('br')?.remove();
    await endComposition(el);
    expect(el.textContent).toBe('ab\n');
    expect(el.lastChild).toBeInstanceOf(HTMLBRElement);
  });

  it('applies a slash command chosen while composing', async () => {
    const { store, remote } = await renderWithRemote('');
    const el = textbox(0);
    clickInto(el, 0);
    fireEvent.compositionStart(el);
    compose(el, '/', 1);
    compose(el, '/head', 5);
    remote.setText(0, '/head!');
    fireEvent.click(screen.getAllByRole('option')[0]!);
    // The composition's end arrives after the command and must not bring its text back.
    await endComposition(el);
    expect(screen.getByRole('heading', { level: 1 })).toContainElement(textbox(0));
    expect(textbox(0).textContent).toBe('!');
    expect(store.getBlocks()[0]?.text).toBe('!');
    expect(textbox(0)).toHaveFocus();
  });
});
