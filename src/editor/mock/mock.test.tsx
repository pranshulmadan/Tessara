import { act, renderHook } from '@testing-library/react';
import type { KeyboardEvent, ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { CaretInfo } from '../contracts';
import { EditorProvider, useBlock, useBlockDrag, useEditor, useSlashMenu } from './index';

function caret(offset: number): CaretInfo {
  return { offset, selectionLength: 0, onFirstLine: true, onLastLine: true };
}

function key(k: string, shiftKey = false) {
  let prevented = false;
  const event = {
    key: k,
    shiftKey,
    preventDefault() {
      prevented = true;
    },
  } as unknown as KeyboardEvent<HTMLElement>;
  return { event, wasPrevented: () => prevented };
}

function setup() {
  const wrapper = ({ children }: { children: ReactNode }) => <EditorProvider>{children}</EditorProvider>;
  return renderHook(
    () => {
      const editor = useEditor();
      return {
      editor,
      fourth: useBlock(editor.blockIds[3] ?? 'b1'),
      slash: useSlashMenu(),
      drag: useBlockDrag(),
      b1: useBlock('b1'),
      b2: useBlock('b2'),
      b3: useBlock('b3'),
      b4: useBlock('b4'),
      b5: useBlock('b5'),
      };
    },
    { wrapper },
  );
}

describe('mock editor', () => {
  it('seeds one block of each type', () => {
    const { result } = setup();
    expect(result.current.editor.blockIds).toEqual(['b1', 'b2', 'b3', 'b4', 'b5']);
    expect(result.current.b1.block).toMatchObject({ type: 'heading', level: 1, text: 'Welcome to Tessara' });
    expect(result.current.b3.block).toMatchObject({ type: 'todo', checked: false });
    expect(result.current.b4.block).toMatchObject({ type: 'todo', checked: true });
    expect(result.current.b5.block.type).toBe('bulleted');
    expect(result.current.editor.syncStatus).toEqual({ persistence: 'saved', peers: 0 });
    expect(result.current.editor.canUndo).toBe(false);
  });

  it('updates text', () => {
    const { result } = setup();
    act(() => {
      result.current.b2.onTextChange('Hello', caret(5));
    });
    expect(result.current.b2.block.text).toBe('Hello');
  });

  it('toggles a to-do and ignores other blocks', () => {
    const { result } = setup();
    act(() => {
      result.current.b3.toggleChecked();
      result.current.b4.toggleChecked();
      result.current.b2.toggleChecked();
    });
    expect(result.current.b3.block).toMatchObject({ type: 'todo', checked: true });
    expect(result.current.b4.block).toMatchObject({ type: 'todo', checked: false });
    expect(result.current.b2.block.type).toBe('paragraph');
  });

  it('opens the slash menu at offset 0 and after whitespace, but not mid-word', () => {
    const { result } = setup();
    act(() => {
      result.current.b2.onTextChange('/', caret(1));
    });
    expect(result.current.slash).toMatchObject({ open: true, blockId: 'b2', query: '' });
    expect(result.current.slash.items).toHaveLength(6);
    act(() => {
      result.current.slash.close();
      result.current.b2.onTextChange('a /', caret(3));
    });
    expect(result.current.slash.open).toBe(true);
    act(() => {
      result.current.slash.close();
      result.current.b2.onTextChange('a/', caret(2));
    });
    expect(result.current.slash.open).toBe(false);
  });

  it('filters slash items by label, case-insensitively', () => {
    const { result } = setup();
    act(() => {
      result.current.b2.onTextChange('/', caret(1));
    });
    act(() => {
      result.current.b2.onTextChange('/HEAD', caret(5));
    });
    expect(result.current.slash.query).toBe('HEAD');
    expect(result.current.slash.items.map((i) => i.id)).toEqual(['heading1', 'heading2', 'heading3']);
    act(() => {
      result.current.b2.onTextChange('/zzz', caret(4));
    });
    expect(result.current.slash.items).toEqual([]);
    expect(result.current.slash.open).toBe(true);
  });

  it('keeps the slash menu open for a query with a space that still matches', () => {
    const { result } = setup();
    act(() => {
      result.current.b2.onTextChange('/', caret(1));
    });
    act(() => {
      result.current.b2.onTextChange('/heading 2', caret(10));
    });
    expect(result.current.slash.open).toBe(true);
    expect(result.current.slash.items.map((i) => i.id)).toEqual(['heading2']);
    act(() => {
      result.current.b2.onTextChange('/zzz ', caret(5));
    });
    expect(result.current.slash.open).toBe(false);
  });

  it('navigates the slash menu with the keyboard and closes on Escape', () => {
    const { result } = setup();
    act(() => {
      result.current.b2.onTextChange('/', caret(1));
    });
    const down = key('ArrowDown');
    act(() => {
      result.current.b2.onKeyDown(down.event, caret(1));
    });
    expect(down.wasPrevented()).toBe(true);
    expect(result.current.slash.activeIndex).toBe(1);
    act(() => {
      result.current.b2.onKeyDown(key('ArrowUp').event, caret(1));
      result.current.b2.onKeyDown(key('ArrowUp').event, caret(1));
    });
    expect(result.current.slash.activeIndex).toBe(5);
    act(() => {
      result.current.b2.onKeyDown(key('Escape').event, caret(1));
    });
    expect(result.current.slash.open).toBe(false);
    expect(result.current.b2.block.text).toBe('/');
  });

  it('converts the block and removes the "/query" text on select', () => {
    const { result } = setup();
    act(() => {
      result.current.b2.onTextChange('Hi /', caret(4));
    });
    act(() => {
      result.current.b2.onTextChange('Hi /to-', caret(7));
    });
    expect(result.current.slash.items.map((i) => i.id)).toEqual(['todo']);
    act(() => {
      result.current.slash.select(0);
    });
    expect(result.current.b2.block).toMatchObject({ type: 'todo', checked: false, text: 'Hi ' });
    expect(result.current.slash.open).toBe(false);
    expect(result.current.b2.caretRequest?.offset).toBe(3);
  });

  it('selects the highlighted item with Enter', () => {
    const { result } = setup();
    act(() => {
      result.current.b2.onTextChange('/', caret(1));
    });
    act(() => {
      result.current.b2.onKeyDown(key('ArrowDown').event, caret(1));
    });
    const enter = key('Enter');
    act(() => {
      result.current.b2.onKeyDown(enter.event, caret(1));
    });
    expect(enter.wasPrevented()).toBe(true);
    expect(result.current.b2.block).toMatchObject({ type: 'heading', level: 1, text: '' });
    expect(result.current.editor.blockIds).toHaveLength(5);
  });

  it('appends an empty paragraph on Enter and requests the caret for it', () => {
    const { result } = setup();
    const enter = key('Enter');
    act(() => {
      result.current.b3.onKeyDown(enter.event, caret(2));
    });
    expect(enter.wasPrevented()).toBe(true);
    const ids = result.current.editor.blockIds;
    expect(ids).toHaveLength(6);
    expect(ids.slice(0, 3)).toEqual(['b1', 'b2', 'b3']);
    expect(ids.slice(4)).toEqual(['b4', 'b5']);
    expect(result.current.fourth.block).toMatchObject({ type: 'paragraph', text: '' });
    expect(result.current.fourth.caretRequest).toMatchObject({ offset: 0 });
  });

  it('leaves Shift+Enter alone', () => {
    const { result } = setup();
    const shiftEnter = key('Enter', true);
    act(() => {
      result.current.b2.onKeyDown(shiftEnter.event, caret(1));
    });
    expect(shiftEnter.wasPrevented()).toBe(false);
    expect(result.current.editor.blockIds).toHaveLength(5);
  });

  it('reorders blocks when dragging down', () => {
    const { result } = setup();
    act(() => {
      result.current.drag.startDrag('b1');
    });
    expect(result.current.drag.draggingId).toBe('b1');
    act(() => {
      result.current.drag.dragOver('b3', 'after');
    });
    expect(result.current.drag.dropTarget).toEqual({ blockId: 'b3', position: 'after' });
    act(() => {
      result.current.drag.drop();
    });
    expect(result.current.editor.blockIds).toEqual(['b2', 'b3', 'b1', 'b4', 'b5']);
    expect(result.current.drag.draggingId).toBeNull();
  });

  it('reorders blocks when dragging up', () => {
    const { result } = setup();
    act(() => {
      result.current.drag.startDrag('b5');
    });
    act(() => {
      result.current.drag.dragOver('b2', 'before');
    });
    act(() => {
      result.current.drag.drop();
    });
    expect(result.current.editor.blockIds).toEqual(['b1', 'b5', 'b2', 'b3', 'b4']);
  });

  it('reports a null dropTarget for no-op positions and changes nothing on drop', () => {
    const { result } = setup();
    act(() => {
      result.current.drag.startDrag('b3');
    });
    for (const [id, pos] of [
      ['b3', 'before'],
      ['b3', 'after'],
      ['b2', 'after'],
      ['b4', 'before'],
    ] as const) {
      act(() => {
        result.current.drag.dragOver(id, pos);
      });
      expect(result.current.drag.dropTarget).toBeNull();
    }
    act(() => {
      result.current.drag.drop();
    });
    expect(result.current.editor.blockIds).toEqual(['b1', 'b2', 'b3', 'b4', 'b5']);
  });

  it('cancels a drag without moving anything', () => {
    const { result } = setup();
    act(() => {
      result.current.drag.startDrag('b1');
    });
    act(() => {
      result.current.drag.dragOver('b5', 'after');
    });
    act(() => {
      result.current.drag.cancel();
    });
    expect(result.current.drag.draggingId).toBeNull();
    expect(result.current.drag.dropTarget).toBeNull();
    expect(result.current.editor.blockIds).toEqual(['b1', 'b2', 'b3', 'b4', 'b5']);
  });
});
