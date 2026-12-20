import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { Profiler, memo, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { ROOT_BLOCK_ID, getBlocks, insertBlock, setText } from '../model';
import type { BlockId, BlockKind } from '../model';
import type { CaretInfo } from './contracts';
import { EditorProvider, useBlock, useBlockDrag, useEditor, useSlashMenu } from './real';
import { EditorStore } from './store';

/** Renders per block, counted with a Profiler around each row. */
const renders = new Map<BlockId, number>();
let editorRenders = 0;
/** The caret the rows report on the next keydown or input. */
let currentCaret: CaretInfo = { offset: 0, selectionLength: 0, onFirstLine: true, onLastLine: true };

function caretAt(offset: number) {
  currentCaret = { offset, selectionLength: 0, onFirstLine: true, onLastLine: true };
}

afterEach(() => {
  cleanup();
  renders.clear();
  editorRenders = 0;
  caretAt(0);
});

function BlockText({ id }: { readonly id: BlockId }) {
  const controller = useBlock(id);
  const { block, index, caretRequest } = controller;
  return (
    <textarea
      aria-label={`block ${String(index)}`}
      data-type={block.type}
      data-caret={caretRequest ? String(caretRequest.offset) : ''}
      value={block.text}
      onChange={(event) => {
        controller.onTextChange(event.target.value, currentCaret);
      }}
      onKeyDown={(event) => {
        controller.onKeyDown(event, currentCaret);
      }}
    />
  );
}

const Row = memo(function Row({ id }: { readonly id: BlockId }) {
  return (
    <Profiler
      id={id}
      onRender={() => {
        renders.set(id, (renders.get(id) ?? 0) + 1);
      }}
    >
      <BlockText id={id} />
    </Profiler>
  );
});

/** Renders nothing; its Profiler counts how often useEditor re-renders. */
function EditorProbe() {
  useEditor();
  return null;
}

function TestDocument() {
  const editor = useEditor();
  return (
    <>
      <Profiler
        id="editor"
        onRender={() => {
          editorRenders++;
        }}
      >
        <EditorProbe />
      </Profiler>
      {editor.blockIds.map((id) => (
        <Row key={id} id={id} />
      ))}
      <button
        type="button"
        onClick={() => {
          editor.focusEnd();
        }}
      >
        end
      </button>
    </>
  );
}

function setup(...blocks: [BlockKind, string][]) {
  const doc = new Y.Doc();
  let previous: string | null = null;
  let n = 0;
  for (const [kind, text] of blocks) {
    const id = String.fromCharCode(97 + n++);
    previous = insertBlock(doc, previous, kind, text, { generateId: () => id });
  }
  const store = new EditorStore({ doc });
  render(
    <EditorProvider store={store}>
      <TestDocument />
    </EditorProvider>,
  );
  return { doc, store, block: (index: number) => screen.getByLabelText(`block ${String(index)}`) };
}

const P: BlockKind = { type: 'paragraph' };
const H1: BlockKind = { type: 'heading', level: 1 };

describe('EditorProvider', () => {
  it('creates a store with one empty paragraph when none is given', () => {
    render(
      <EditorProvider>
        <TestDocument />
      </EditorProvider>,
    );
    const only = screen.getByLabelText('block 0');
    expect(only).toHaveValue('');
    expect(only).toHaveAttribute('data-type', 'paragraph');
    expect(screen.queryByLabelText('block 1')).toBeNull();
  });

  it('makes the hooks throw outside the provider', () => {
    expect(() => renderHook(() => useEditor())).toThrow(/inside <EditorProvider>/);
  });

  it('makes useBlock throw for an unknown block', () => {
    const wrapper = ({ children }: { readonly children?: ReactNode }) => (
      <EditorProvider>{children}</EditorProvider>
    );
    expect(() => renderHook(() => useBlock('nope'), { wrapper })).toThrow(/Unknown block: nope/);
  });
});

describe('useEditor', () => {
  it('exposes block ids, sync status and undo state', () => {
    const store = new EditorStore();
    const wrapper = ({ children }: { readonly children?: ReactNode }) => (
      <EditorProvider store={store}>{children}</EditorProvider>
    );
    const { result } = renderHook(() => useEditor(), { wrapper });
    expect(result.current).toMatchObject({
      blockIds: [ROOT_BLOCK_ID],
      syncStatus: { persistence: 'saved', peers: 0 },
      canUndo: false,
      canRedo: false,
    });
    const before = result.current;
    act(() => {
      result.current.undo();
      result.current.redo();
    });
    expect(result.current).toBe(before);
    act(() => {
      store.setSyncStatus({ persistence: 'saved', peers: 1 });
    });
    expect(result.current.syncStatus.peers).toBe(1);
  });

  it('undoes and redoes, keeping canUndo and canRedo and the caret up to date', () => {
    const store = new EditorStore();
    const wrapper = ({ children }: { readonly children?: ReactNode }) => (
      <EditorProvider store={store}>{children}</EditorProvider>
    );
    const { result } = renderHook(() => ({ editor: useEditor(), row: useBlock(ROOT_BLOCK_ID) }), { wrapper });
    act(() => {
      result.current.row.onTextChange('Hi', { offset: 2, selectionLength: 0, onFirstLine: true, onLastLine: true });
    });
    expect(result.current.editor).toMatchObject({ canUndo: true, canRedo: false });
    act(() => {
      result.current.editor.undo();
    });
    expect(result.current.row.block.text).toBe('');
    expect(result.current.row.caretRequest?.offset).toBe(0);
    expect(result.current.editor).toMatchObject({ canUndo: false, canRedo: true });
    act(() => {
      result.current.editor.redo();
    });
    expect(result.current.row.block.text).toBe('Hi');
    expect(result.current.row.caretRequest?.offset).toBe(2);
    expect(result.current.editor).toMatchObject({ canUndo: true, canRedo: false });
  });

  it('focusEnd appends a paragraph and requests the caret there', () => {
    const { doc, block } = setup([H1, 'Title']);
    fireEvent.click(screen.getByRole('button', { name: 'end' }));
    expect(getBlocks(doc).map((b) => b.type)).toEqual(['heading', 'paragraph']);
    expect(block(1)).toHaveAttribute('data-caret', '0');
  });
});

describe('useBlock', () => {
  it('sends typed text to the document', () => {
    const { doc, block } = setup([P, '']);
    caretAt(5);
    fireEvent.change(block(0), { target: { value: 'Hello' } });
    expect(getBlocks(doc)[0]?.text).toBe('Hello');
    expect(block(0)).toHaveValue('Hello');
  });

  it('prevents the keys it handles and applies them', () => {
    const { block } = setup([P, 'Hello']);
    caretAt(2);
    expect(fireEvent.keyDown(block(0), { key: 'Enter' })).toBe(false);
    expect(block(0)).toHaveValue('He');
    expect(block(1)).toHaveValue('llo');
    expect(block(1)).toHaveAttribute('data-caret', '0');
    expect(block(0)).toHaveAttribute('data-caret', '');

    caretAt(0);
    expect(fireEvent.keyDown(block(1), { key: 'Backspace' })).toBe(false);
    expect(block(0)).toHaveValue('Hello');
    expect(block(0)).toHaveAttribute('data-caret', '2');
  });

  it('prevents Shift+Enter and inserts a line break', () => {
    const { block } = setup([P, 'ab']);
    caretAt(1);
    expect(fireEvent.keyDown(block(0), { key: 'Enter', shiftKey: true })).toBe(false);
    expect(block(0)).toHaveValue('a\nb');
  });

  it('does not prevent unhandled keys', () => {
    const { block } = setup([P, 'ab']);
    caretAt(1);
    expect(fireEvent.keyDown(block(0), { key: 'a' })).toBe(true);
    expect(fireEvent.keyDown(block(0), { key: 'Backspace' })).toBe(true);
    expect(fireEvent.keyDown(block(0), { key: 'ArrowUp' })).toBe(true);
  });

  it('prevents undo and redo keys and applies them', () => {
    const { block } = setup([P, 'ab']);
    expect(fireEvent.keyDown(block(0), { key: 'z', ctrlKey: true })).toBe(false);
    expect(block(0)).toHaveValue('ab');
    caretAt(3);
    fireEvent.change(block(0), { target: { value: 'ab!' } });
    expect(fireEvent.keyDown(block(0), { key: 'z', ctrlKey: true })).toBe(false);
    expect(block(0)).toHaveValue('ab');
    expect(block(0)).toHaveAttribute('data-caret', '2');
    expect(fireEvent.keyDown(block(0), { key: 'Z', metaKey: true, shiftKey: true })).toBe(false);
    expect(block(0)).toHaveValue('ab!');
    expect(block(0)).toHaveAttribute('data-caret', '3');
  });

  it('leaves keys alone during IME composition', () => {
    const { block } = setup([P, 'ab']);
    caretAt(2);
    expect(fireEvent.keyDown(block(0), { key: 'Enter', isComposing: true })).toBe(true);
    expect(screen.queryByLabelText('block 1')).toBeNull();
  });

  it('toggles a to-do', () => {
    const doc = new Y.Doc();
    insertBlock(doc, null, { type: 'todo' }, 'Task', { generateId: () => 't' });
    const store = new EditorStore({ doc });
    const wrapper = ({ children }: { readonly children?: ReactNode }) => (
      <EditorProvider store={store}>{children}</EditorProvider>
    );
    const { result } = renderHook(() => useBlock('t'), { wrapper });
    act(() => {
      result.current.toggleChecked();
    });
    expect(result.current.block).toMatchObject({ type: 'todo', checked: true });
  });

  it('reports focus and blur to the store', () => {
    const store = new EditorStore();
    const wrapper = ({ children }: { readonly children?: ReactNode }) => (
      <EditorProvider store={store}>{children}</EditorProvider>
    );
    const { result } = renderHook(() => useBlock(ROOT_BLOCK_ID), { wrapper });
    act(() => {
      result.current.onFocus();
    });
    expect(store.getFocusedId()).toBe(ROOT_BLOCK_ID);
    act(() => {
      result.current.onBlur();
    });
    expect(store.getFocusedId()).toBeNull();
  });
});

describe('useBlock render isolation', () => {
  it('re-renders only the block whose text changed', () => {
    const { block } = setup([P, 'one'], [P, 'two'], [P, 'three']);
    // The first edit turns canUndo on; later ones leave the editor snapshot alone.
    caretAt(4);
    fireEvent.change(block(1), { target: { value: 'two!' } });
    renders.clear();
    editorRenders = 0;
    caretAt(5);
    fireEvent.change(block(1), { target: { value: 'two!!' } });
    expect(Object.fromEntries(renders)).toEqual({ b: 1 });
    expect(editorRenders).toBe(0);
  });

  it('re-renders only the blocks whose caret request changed', () => {
    const { store } = setup([P, 'one'], [P, 'two'], [P, 'three']);
    renders.clear();
    act(() => {
      store.requestCaret('c', 1);
    });
    expect(Object.fromEntries(renders)).toEqual({ c: 1 });
    renders.clear();
    act(() => {
      store.requestCaret('a', 0);
    });
    // 'c' re-renders once because its old request is cleared.
    expect(Object.fromEntries(renders)).toEqual({ a: 1, c: 1 });
  });

  it('re-renders only the blocks whose position changed when a block is inserted', () => {
    const { doc } = setup([P, 'one'], [P, 'two'], [P, 'three']);
    renders.clear();
    act(() => {
      insertBlock(doc, 'b', P, 'new', { generateId: () => 'n' });
    });
    expect(Object.fromEntries(renders)).toEqual({ n: 1, c: 1 });
  });

  it('re-renders for remote edits to that block only', () => {
    const { doc } = setup([P, 'one'], [P, 'two']);
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    remote.on('update', (update: Uint8Array) => {
      Y.applyUpdate(doc, update, 'remote');
    });
    renders.clear();
    act(() => {
      setText(remote, 'a', 'one, from another tab');
    });
    expect(Object.fromEntries(renders)).toEqual({ a: 1 });
    expect(screen.getByLabelText('block 0')).toHaveValue('one, from another tab');
  });
});

describe('placeholder hooks', () => {
  it('useBlockDrag is idle', () => {
    const wrapper = ({ children }: { readonly children?: ReactNode }) => (
      <EditorProvider>{children}</EditorProvider>
    );
    const { result } = renderHook(() => useBlockDrag(), { wrapper });
    expect(result.current).toMatchObject({ draggingId: null, dropTarget: null });
    act(() => {
      result.current.startDrag(ROOT_BLOCK_ID);
      result.current.drop();
    });
    expect(result.current.draggingId).toBeNull();
  });
});

/** Renders the slash menu state as a list, like the menu component would. */
function SlashMenuProbe() {
  const menu = useSlashMenu();
  if (!menu.open) return null;
  return (
    <ul aria-label="slash menu" data-block={menu.blockId} data-query={menu.query}>
      {menu.items.map((item, index) => (
        <li key={item.id} aria-selected={index === menu.activeIndex}>
          <button
            type="button"
            onMouseEnter={() => {
              menu.setActiveIndex(index);
            }}
            onClick={() => {
              menu.select(index);
            }}
          >
            {item.label}
          </button>
        </li>
      ))}
      <button
        type="button"
        onClick={() => {
          menu.close();
        }}
      >
        close menu
      </button>
    </ul>
  );
}

function setupWithMenu(...blocks: [BlockKind, string][]) {
  const result = setup(...blocks);
  render(
    <EditorProvider store={result.store}>
      <SlashMenuProbe />
    </EditorProvider>,
  );
  return result;
}

/** Set the element's value, as one input with the caret at the end. */
function typeInto(element: HTMLElement, value: string) {
  caretAt(value.length);
  fireEvent.change(element, { target: { value } });
}

/** Type "/" and then the query, so the menu opens first. */
function typeSlash(element: HTMLElement, query: string) {
  typeInto(element, '/');
  if (query) typeInto(element, `/${query}`);
}

const slashMenu = () => screen.queryByRole('list', { name: 'slash menu' });
const highlighted = () => screen.getAllByRole('listitem').find((li) => li.getAttribute('aria-selected') === 'true');

describe('useSlashMenu', () => {
  it('opens when "/" is typed and filters by the query', () => {
    const { block } = setupWithMenu([P, '']);
    expect(slashMenu()).toBeNull();
    typeInto(block(0), '/');
    expect(slashMenu()).toHaveAttribute('data-block', 'a');
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    typeInto(block(0), '/to do');
    expect(slashMenu()).toHaveAttribute('data-query', 'to do');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['To-do list']);
  });

  it('takes the arrow keys and Enter, and applies the command', () => {
    const { doc, block } = setupWithMenu([P, 'Intro'], [P, '']);
    typeSlash(block(1), 'h');
    expect(fireEvent.keyDown(block(1), { key: 'ArrowDown' })).toBe(false);
    expect(highlighted()).toHaveTextContent('Heading 2');
    expect(fireEvent.keyDown(block(1), { key: 'Enter' })).toBe(false);
    expect(slashMenu()).toBeNull();
    expect(getBlocks(doc)[1]).toMatchObject({ type: 'heading', level: 2, text: '' });
    expect(block(1)).toHaveAttribute('data-type', 'heading');
    expect(block(1)).toHaveAttribute('data-caret', '0');
  });

  it('closes on Escape and on blur', () => {
    const { store, block } = setupWithMenu([P, '']);
    typeInto(block(0), '/');
    expect(fireEvent.keyDown(block(0), { key: 'Escape' })).toBe(false);
    expect(slashMenu()).toBeNull();

    typeInto(block(0), '');
    typeInto(block(0), '/');
    expect(slashMenu()).not.toBeNull();
    act(() => {
      store.blurred('a');
    });
    expect(slashMenu()).toBeNull();
  });

  it('highlights, selects and closes from the menu actions', () => {
    const { doc, block } = setupWithMenu([P, '']);
    typeSlash(block(0), 'list');
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Bulleted list' }));
    expect(highlighted()).toHaveTextContent('Bulleted list');
    fireEvent.click(screen.getByRole('button', { name: 'Bulleted list' }));
    expect(getBlocks(doc)[0]).toMatchObject({ type: 'bulleted', text: '' });
    expect(slashMenu()).toBeNull();

    typeInto(block(0), '/');
    fireEvent.click(screen.getByRole('button', { name: 'close menu' }));
    expect(slashMenu()).toBeNull();
    expect(getBlocks(doc)[0]).toMatchObject({ type: 'bulleted', text: '/' });
  });

  it('keeps its value while other blocks change', () => {
    const { doc, store, block } = setup([P, ''], [P, 'other']);
    const wrapper = ({ children }: { readonly children?: ReactNode }) => (
      <EditorProvider store={store}>{children}</EditorProvider>
    );
    const { result } = renderHook(() => useSlashMenu(), { wrapper });
    typeSlash(block(0), 'h');
    const before = result.current;
    expect(before).toMatchObject({ open: true, query: 'h' });
    act(() => {
      setText(doc, 'b', 'other, edited');
    });
    expect(result.current).toBe(before);
  });
});
