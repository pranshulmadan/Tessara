import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import App from '../App';
import { createEditorSession } from '../editor/session';
import type { EditorSession } from '../editor/session';
import { insertBlock, setKind, setText, toggleChecked } from '../model';
import type { BlockKind } from '../model';

const sessions: EditorSession[] = [];
let roomCount = 0;

function nextRoom(): string {
  roomCount += 1;
  return `a11y-test-${String(roomCount)}`;
}

function openSession(room = nextRoom()): EditorSession {
  const session = createEditorSession({ room });
  sessions.push(session);
  return session;
}

async function renderApp(session: EditorSession) {
  const view = render(
    <StrictMode>
      <App store={session.store} />
    </StrictMode>,
  );
  await act(() => session.whenLoaded);
  return view;
}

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

function type(el: HTMLElement, text: string, caret = text.length): void {
  el.textContent = text;
  select(el, caret);
  fireEvent.input(el);
}

function press(el: HTMLElement, key: string, caret: number): void {
  select(el, caret);
  fireEvent.keyDown(el, { key });
}

function textbox(index: number, container: HTMLElement = document.body): HTMLElement {
  const el = within(container).getAllByRole('textbox')[index];
  if (!el) throw new Error(`No block at index ${String(index)}`);
  return el;
}

async function expectNoAxeViolations(container: HTMLElement): Promise<void> {
  const results = await axe.run(container, {
    rules: {
      'color-contrast': { enabled: false },
    },
  });
  expect(results.violations).toEqual([]);
}

function seedAllBlockTypes(session: EditorSession): void {
  const { doc } = session.store;
  const firstId = session.store.getEditorSnapshot().blockIds[0]!;
  act(() => {
    setText(doc, firstId, 'Body paragraph');
    const h1 = insertBlock(doc, firstId, { type: 'heading', level: 1 }, 'Title');
    const h2 = insertBlock(doc, h1, { type: 'heading', level: 2 }, 'Section');
    const h3 = insertBlock(doc, h2, { type: 'heading', level: 3 }, 'Subsection');
    const todoOpen = insertBlock(doc, h3, { type: 'todo' }, 'Unchecked item');
    const todoDone = insertBlock(doc, todoOpen, { type: 'todo' }, 'Checked item');
    toggleChecked(doc, todoDone);
    const bullet = insertBlock(doc, todoDone, { type: 'bulleted' }, 'Bullet item');
    insertBlock(doc, bullet, { type: 'paragraph' });
  });
}

afterEach(() => {
  cleanup();
  for (const session of sessions.splice(0)) session.destroy();
});

describe('axe-core', () => {
  it('has no violations with every block type and an empty block', async () => {
    const session = openSession();
    const { container } = await renderApp(session);
    seedAllBlockTypes(session);

    await expectNoAxeViolations(container);
  });

  it('has no violations with the slash menu open and with no results', async () => {
    const session = openSession();
    const { container } = await renderApp(session);
    seedAllBlockTypes(session);

    const empty = textbox(7);
    act(() => {
      empty.focus();
    });
    type(empty, '/');
    expect(screen.getByRole('listbox', { name: 'Slash commands' })).toBeInTheDocument();
    await expectNoAxeViolations(container);

    type(empty, '/zzzzz');
    expect(screen.getByText('No results', { selector: ':not(.sr-only)' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).toBeNull();
    await expectNoAxeViolations(container);
  });
});

describe('Blocks accessibility', () => {
  it('labels each block textbox by type and exposes aria-placeholder when empty', async () => {
    const session = openSession();
    await renderApp(session);
    seedAllBlockTypes(session);

    expect(textbox(0)).toHaveAttribute('aria-label', 'Text');
    expect(textbox(0)).toHaveTextContent('Body paragraph');
    expect(screen.getByRole('textbox', { name: 'Heading 1' })).toHaveTextContent('Title');
    expect(screen.getByRole('textbox', { name: 'Heading 2' })).toHaveTextContent('Section');
    expect(screen.getByRole('textbox', { name: 'Heading 3' })).toHaveTextContent('Subsection');
    expect(screen.getAllByRole('textbox', { name: 'To-do' })).toHaveLength(2);
    expect(screen.getByRole('textbox', { name: 'Bulleted list item' })).toHaveTextContent('Bullet item');

    const emptyParagraph = textbox(7);
    expect(emptyParagraph).toHaveAttribute('aria-label', 'Text');
    expect(emptyParagraph).toHaveAttribute('aria-placeholder', "Type '/' for commands");
    expect(textbox(0)).not.toHaveAttribute('aria-placeholder');

    const emptyId = session.store.getEditorSnapshot().blockIds[7]!;
    act(() => {
      setKind(session.store.doc, emptyId, { type: 'heading', level: 2 });
    });
    expect(textbox(7)).toHaveAttribute('aria-label', 'Heading 2');
    expect(textbox(7)).toHaveAttribute('aria-placeholder', 'Heading 2');
  });

  it('exposes role="list" and role="listitem" for bulleted blocks without remounting EditableText', async () => {
    const session = openSession();
    await renderApp(session);
    const id = session.store.getEditorSnapshot().blockIds[0]!;
    const el = textbox(0);

    const kinds: BlockKind[] = [
      { type: 'bulleted' },
      { type: 'heading', level: 1 },
      { type: 'todo' },
      { type: 'paragraph' },
    ];

    for (const kind of kinds) {
      act(() => {
        setKind(session.store.doc, id, kind);
      });
      expect(textbox(0)).toBe(el);
      if (kind.type === 'bulleted') {
        const list = screen.getByRole('list');
        const item = within(list).getByRole('listitem');
        expect(item).toContainElement(el);
      } else {
        expect(screen.queryByRole('list')).toBeNull();
        expect(screen.queryByRole('listitem')).toBeNull();
      }
    }
  });

  it('says on the drag handle how to move a block with the keyboard', async () => {
    const session = openSession();
    await renderApp(session);
    expect(screen.getByRole('button', { name: 'Drag to reorder block' })).toHaveAccessibleDescription(
      /Alt\+Shift\+Up or Down/,
    );
  });

  it('labels the main landmark', async () => {
    const session = openSession();
    await renderApp(session);
    expect(screen.getByRole('main', { name: 'Document' })).toBeInTheDocument();
  });
});

describe('Slash menu accessibility', () => {
  it('manages combobox attributes on the anchor textbox and announces command counts', async () => {
    const session = openSession();
    const { container, unmount } = await renderApp(session);

    // Live region exists before the menu opens and is empty.
    const liveRegion = container.querySelector('main [aria-live="polite"]');
    expect(liveRegion).toBeInTheDocument();
    expect(liveRegion).toHaveClass('sr-only');
    expect(liveRegion).toBeEmptyDOMElement();

    const first = textbox(0);
    act(() => {
      first.focus();
    });
    type(first, '/');

    const listbox = screen.getByRole('listbox', { name: 'Slash commands' });
    const options = within(listbox).getAllByRole('option');
    expect(listbox).not.toHaveAttribute('aria-activedescendant');
    expect(first).toHaveAttribute('aria-controls', listbox.id);
    expect(first).toHaveAttribute('aria-autocomplete', 'list');
    expect(first).toHaveAttribute('aria-activedescendant', options[0]!.id);
    expect(first).not.toHaveAttribute('aria-expanded');
    expect(liveRegion).toHaveTextContent(/^Text, 1 of 6$/);

    // Not every screen reader follows aria-activedescendant in a text field.
    press(first, 'ArrowDown', 1);
    expect(first).toHaveAttribute('aria-activedescendant', options[1]!.id);
    expect(liveRegion).toHaveTextContent(/^Heading 1, 2 of 6$/);

    type(first, '/to-do');
    const singleOption = screen.getAllByRole('option')[0]!;
    expect(first).toHaveAttribute('aria-activedescendant', singleOption.id);
    expect(liveRegion).toHaveTextContent(/^To-do list, 1 of 1$/);

    type(first, '/nope');
    const noResults = screen.getByText('No results', { selector: ':not(.sr-only)' });
    expect(noResults.closest('[role="listbox"]')).toBeNull();
    // There is no list to point to.
    expect(first).not.toHaveAttribute('aria-controls');
    expect(first).not.toHaveAttribute('aria-autocomplete');
    expect(first).not.toHaveAttribute('aria-activedescendant');
    expect(liveRegion).toHaveTextContent('No results');

    type(first, '/');
    expect(first).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
    expect(first).toHaveAttribute('aria-autocomplete', 'list');
    expect(first).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[0]!.id);
    expect(liveRegion).toHaveTextContent(/^Text, 1 of 6$/);

    // Closing the menu cleans up the textbox, and another block can open it.
    type(first, '');
    expect(first).not.toHaveAttribute('aria-controls');
    expect(first).not.toHaveAttribute('aria-autocomplete');
    expect(first).not.toHaveAttribute('aria-activedescendant');
    expect(liveRegion).toBeEmptyDOMElement();

    press(first, 'Enter', 0);
    const second = textbox(1);
    type(second, '/');
    expect(first).not.toHaveAttribute('aria-controls');
    expect(second).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);

    // Unmounting removes the attributes from the anchor textbox.
    unmount();
    expect(second).not.toHaveAttribute('aria-controls');
    expect(second).not.toHaveAttribute('aria-autocomplete');
    expect(second).not.toHaveAttribute('aria-activedescendant');
  });
});

describe('SyncStatusBadge accessibility', () => {
  it('opens the explanation by mouse and keyboard, and closes it when the user moves on', async () => {
    const room = nextRoom();
    const a = openSession(room);
    const b = openSession(room);
    const { container } = await renderApp(a);
    const tabB = await renderApp(b);

    await waitFor(() => {
      expect(a.store.getEditorSnapshot().syncStatus.peers).toBe(1);
    });

    const fullLabel = 'Saved locally, 1 other tab open';
    const explanation =
      'Changes are saved in this browser as you type, and synced with 1 other tab.';

    const statusRegions = within(container).getAllByRole('status');
    expect(statusRegions).toHaveLength(1);
    expect(statusRegions[0]).toHaveClass('sr-only');
    expect(statusRegions[0]).toHaveTextContent(fullLabel);

    const button = within(container).getByRole('button', { name: fullLabel });
    expect(button).not.toHaveAttribute('title');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(statusRegions[0]).not.toContainElement(button);
    expect(button).not.toContainElement(statusRegions[0]!);
    expect(within(container).queryByText(explanation)).toBeNull();

    // The live region is there before the panel opens, or its text isn't announced.
    const spoken = container.querySelector('header [aria-live="polite"]:not([role="status"])');
    expect(spoken).toBeEmptyDOMElement();

    const user = userEvent.setup();
    const isOpen = () => within(container).queryByText(explanation) !== null;

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const panel = within(container).getByText(explanation);
    expect(button).toHaveAttribute('aria-controls', panel.id);
    expect(spoken).toContainElement(panel);

    // Its text can be clicked, for example to select it.
    await user.click(panel);
    expect(isOpen()).toBe(true);

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(isOpen()).toBe(false);

    await user.click(button);
    await user.click(within(container).getByText(explanation));
    expect(button).not.toHaveFocus();
    await user.keyboard('{Escape}');
    expect(isOpen()).toBe(false);
    expect(button).toHaveFocus();

    // By keyboard, and closed when focus moves on.
    act(() => {
      button.blur();
    });
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(isOpen()).toBe(true);
    await user.tab();
    expect(button).not.toHaveFocus();
    expect(isOpen()).toBe(false);

    // A drag handle cancels the mousedown, but the panel must not cover the rows during a drag.
    await user.click(button);
    fireEvent.pointerDown(within(container).getByRole('button', { name: 'Drag to reorder block' }), { button: 0 });
    expect(isOpen()).toBe(false);
    fireEvent.pointerUp(window);

    tabB.unmount();
  });
});
