import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import App from '../App';
import { createEditorSession } from '../editor/session';
import type { EditorSession, EditorSessionOptions } from '../editor/session';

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

/** Render the app like main.tsx does and wait until storage has loaded. */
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
    fireEvent.click(screen.getByTestId('document-empty-space'));
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);

    await act(() => session.whenLoaded);

    expect(texts(document.body)).toEqual(['']);
    expect(session.store.getEditorSnapshot().syncStatus).toEqual({ persistence: 'saved', peers: 0 });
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

  it('shows edits from another tab live', async () => {
    const room = nextRoom();
    const a = openSession({ room });
    const b = openSession({ room });
    const tabA = (await renderApp(a)).container;
    const tabB = (await renderApp(b)).container;
    await waitFor(() => {
      expect(b.store.getEditorSnapshot().syncStatus.peers).toBe(1);
    });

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
    // Two documents relaying updates directly, so the delete lands at a known moment.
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
