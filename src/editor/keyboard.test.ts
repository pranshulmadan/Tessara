import { describe, expect, it } from 'vitest';
import type { Block } from '../model';
import type { CaretInfo } from './contracts';
import { handleKey } from './keyboard';
import type { KeyInput, KeyState } from './keyboard';

const p = (id: string, text: string): Block => ({ id, type: 'paragraph', text });
const h = (id: string, text: string): Block => ({ id, type: 'heading', level: 2, text });
const todo = (id: string, text: string, checked = false): Block => ({ id, type: 'todo', checked, text });
const bullet = (id: string, text: string): Block => ({ id, type: 'bulleted', text });

function state(blockId: string, ...blocks: Block[]): KeyState {
  return { blocks, blockId };
}

function key(k: string, modifiers: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput {
  return { key: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...modifiers };
}

function caret(offset: number, extra: Partial<Omit<CaretInfo, 'offset'>> = {}): CaretInfo {
  return { offset, selectionLength: 0, onFirstLine: true, onLastLine: true, ...extra };
}

describe('Enter', () => {
  it('splits the block at the caret and moves the caret into the new block', () => {
    expect(handleKey(state('a', p('a', 'Hello')), key('Enter'), caret(2))).toEqual({
      type: 'apply',
      operations: [{ type: 'split', id: 'a', offset: 2, selectionLength: 0 }],
      caret: { type: 'created', offset: 0 },
    });
  });

  it('passes the selection to the split so it is deleted first', () => {
    const result = handleKey(state('a', h('a', 'Hello')), key('Enter'), caret(1, { selectionLength: 3 }));
    expect(result).toMatchObject({ operations: [{ type: 'split', id: 'a', offset: 1, selectionLength: 3 }] });
  });

  it('splits at the end of a block, giving an empty new block', () => {
    const result = handleKey(state('a', todo('a', 'Task')), key('Enter'), caret(4));
    expect(result).toMatchObject({ operations: [{ type: 'split', offset: 4 }], caret: { type: 'created' } });
  });

  it('splits an empty paragraph or heading', () => {
    for (const block of [p('a', ''), h('a', '')]) {
      expect(handleKey(state('a', block), key('Enter'), caret(0))).toMatchObject({
        operations: [{ type: 'split', id: 'a', offset: 0 }],
      });
    }
  });

  it('turns an empty to-do or bulleted block into a paragraph', () => {
    for (const block of [todo('a', ''), todo('a', '', true), bullet('a', '')]) {
      expect(handleKey(state('a', p('z', 'x'), block), key('Enter'), caret(0))).toEqual({
        type: 'apply',
        operations: [{ type: 'setKind', id: 'a', kind: { type: 'paragraph' } }],
        caret: { type: 'block', id: 'a', offset: 0 },
      });
    }
  });

  it('at offset 0 of a non-empty block, inserts an empty block before it and keeps the caret', () => {
    expect(handleKey(state('b', p('a', 'x'), h('b', 'Title')), key('Enter'), caret(0))).toEqual({
      type: 'apply',
      operations: [{ type: 'insert', afterId: 'a', kind: { type: 'paragraph' } }],
      caret: { type: 'block', id: 'b', offset: 0 },
    });
  });

  it('at offset 0 of the first block, inserts at the start of the document', () => {
    const result = handleKey(state('a', todo('a', 'Task', true)), key('Enter'), caret(0));
    expect(result).toMatchObject({ operations: [{ type: 'insert', afterId: null, kind: { type: 'todo' } }] });
  });

  it('at offset 0 with a selection, deletes the selection before inserting', () => {
    const result = handleKey(state('a', h('a', 'Hello')), key('Enter'), caret(0, { selectionLength: 2 }));
    expect(result).toEqual({
      type: 'apply',
      operations: [
        { type: 'setText', id: 'a', text: 'llo', caret: 0 },
        { type: 'insert', afterId: null, kind: { type: 'paragraph' } },
      ],
      caret: { type: 'block', id: 'a', offset: 0 },
    });
  });

  it('splits when a selection from offset 0 covers all the text', () => {
    const result = handleKey(state('a', p('a', 'Hi')), key('Enter'), caret(0, { selectionLength: 2 }));
    expect(result).toMatchObject({ operations: [{ type: 'split', offset: 0, selectionLength: 2 }] });
  });

  it('leaves Ctrl, Alt and Cmd+Enter to the browser', () => {
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey'] as const) {
      expect(handleKey(state('a', p('a', 'x')), key('Enter', { [modifier]: true }), caret(0))).toBeNull();
    }
  });
});

describe('Shift+Enter', () => {
  it('inserts a line break at the caret', () => {
    expect(handleKey(state('a', p('a', 'ab')), key('Enter', { shiftKey: true }), caret(1))).toEqual({
      type: 'apply',
      operations: [{ type: 'setText', id: 'a', text: 'a\nb', caret: 2 }],
      caret: { type: 'block', id: 'a', offset: 2 },
    });
  });

  it('replaces the selection with the line break', () => {
    const result = handleKey(
      state('a', h('a', 'abcd')),
      key('Enter', { shiftKey: true }),
      caret(1, { selectionLength: 2 }),
    );
    expect(result).toMatchObject({ operations: [{ type: 'setText', text: 'a\nd', caret: 2 }] });
  });

  it('does not convert an empty to-do', () => {
    const result = handleKey(state('a', todo('a', '')), key('Enter', { shiftKey: true }), caret(0));
    expect(result).toMatchObject({ operations: [{ type: 'setText', text: '\n' }] });
  });
});

describe('Backspace', () => {
  it('turns a non-paragraph block into a paragraph at offset 0', () => {
    for (const block of [h('b', 'Title'), todo('b', 'Task'), bullet('b', '')]) {
      expect(handleKey(state('b', p('a', 'x'), block), key('Backspace'), caret(0))).toEqual({
        type: 'apply',
        operations: [{ type: 'setKind', id: 'b', kind: { type: 'paragraph' } }],
        caret: { type: 'block', id: 'b', offset: 0 },
      });
    }
  });

  it('merges a paragraph into the previous block with the caret at the join', () => {
    expect(handleKey(state('b', h('a', 'Hey'), p('b', 'there')), key('Backspace'), caret(0))).toEqual({
      type: 'apply',
      operations: [{ type: 'mergeWithPrevious', id: 'b' }],
      caret: { type: 'block', id: 'a', offset: 3 },
    });
  });

  it('is left to the browser on the first paragraph', () => {
    expect(handleKey(state('a', p('a', ''), p('b', 'x')), key('Backspace'), caret(0))).toBeNull();
  });

  it('is left to the browser after offset 0 or with a selection', () => {
    expect(handleKey(state('b', p('a', 'x'), p('b', 'yz')), key('Backspace'), caret(1))).toBeNull();
    expect(
      handleKey(state('b', p('a', 'x'), h('b', 'yz')), key('Backspace'), caret(0, { selectionLength: 1 })),
    ).toBeNull();
  });
});

describe('Delete', () => {
  it('merges the next block into this one at the end', () => {
    expect(handleKey(state('a', todo('a', 'ab'), h('b', 'cd')), key('Delete'), caret(2))).toEqual({
      type: 'apply',
      operations: [{ type: 'mergeNext', id: 'a' }],
      caret: { type: 'block', id: 'a', offset: 2 },
    });
  });

  it('is left to the browser before the end, with a selection, or on the last block', () => {
    expect(handleKey(state('a', p('a', 'ab'), p('b', 'c')), key('Delete'), caret(1))).toBeNull();
    expect(
      handleKey(state('a', p('a', 'ab'), p('b', 'c')), key('Delete'), caret(1, { selectionLength: 1 })),
    ).toBeNull();
    expect(handleKey(state('b', p('a', 'ab'), p('b', 'c')), key('Delete'), caret(1))).toBeNull();
  });
});

describe('arrow keys', () => {
  const blocks = [p('a', 'one'), p('b', 'two\nlines'), p('c', 'three')] as const;
  const at = (id: string) => state(id, ...blocks);

  it('ArrowUp on the first line moves to the end of the previous block', () => {
    expect(handleKey(at('b'), key('ArrowUp'), caret(1, { onLastLine: false }))).toEqual({
      type: 'apply',
      operations: [],
      caret: { type: 'block', id: 'a', offset: 3 },
    });
  });

  it('ArrowUp below the first line, or in the first block, is left to the browser', () => {
    expect(handleKey(at('b'), key('ArrowUp'), caret(5, { onFirstLine: false }))).toBeNull();
    expect(handleKey(at('a'), key('ArrowUp'), caret(0))).toBeNull();
  });

  it('ArrowDown on the last line moves to the start of the next block', () => {
    expect(handleKey(at('b'), key('ArrowDown'), caret(6, { onFirstLine: false }))).toEqual({
      type: 'apply',
      operations: [],
      caret: { type: 'block', id: 'c', offset: 0 },
    });
  });

  it('ArrowDown above the last line, or in the last block, is left to the browser', () => {
    expect(handleKey(at('b'), key('ArrowDown'), caret(1, { onLastLine: false }))).toBeNull();
    expect(handleKey(at('c'), key('ArrowDown'), caret(5))).toBeNull();
  });

  it('ArrowLeft at offset 0 moves to the end of the previous block', () => {
    expect(handleKey(at('c'), key('ArrowLeft'), caret(0))).toMatchObject({
      caret: { type: 'block', id: 'b', offset: 9 },
    });
    expect(handleKey(at('c'), key('ArrowLeft'), caret(1))).toBeNull();
    expect(handleKey(at('a'), key('ArrowLeft'), caret(0))).toBeNull();
  });

  it('ArrowRight at the end moves to the start of the next block', () => {
    expect(handleKey(at('a'), key('ArrowRight'), caret(3))).toMatchObject({
      caret: { type: 'block', id: 'b', offset: 0 },
    });
    expect(handleKey(at('a'), key('ArrowRight'), caret(2))).toBeNull();
    expect(handleKey(at('c'), key('ArrowRight'), caret(5))).toBeNull();
  });

  it('leaves selections and modified arrows to the browser', () => {
    expect(handleKey(at('b'), key('ArrowUp'), caret(0, { selectionLength: 2 }))).toBeNull();
    expect(handleKey(at('b'), key('ArrowLeft', { shiftKey: true }), caret(0))).toBeNull();
    expect(handleKey(at('b'), key('ArrowRight', { ctrlKey: true }), caret(9))).toBeNull();
    expect(handleKey(at('b'), key('ArrowDown', { metaKey: true }), caret(9))).toBeNull();
  });
});

describe('Alt+Shift+ArrowUp/ArrowDown', () => {
  const blocks = [p('a', 'one'), p('b', 'two'), p('c', 'three')] as const;
  const move = { altKey: true, shiftKey: true };

  it('moves the block up and keeps the caret in it', () => {
    expect(handleKey(state('b', ...blocks), key('ArrowUp', move), caret(2))).toEqual({
      type: 'apply',
      operations: [{ type: 'move', id: 'b', toIndex: 0 }],
      caret: { type: 'block', id: 'b', offset: 2 },
    });
  });

  it('moves the block down', () => {
    expect(handleKey(state('b', ...blocks), key('ArrowDown', move), caret(0))).toMatchObject({
      operations: [{ type: 'move', id: 'b', toIndex: 2 }],
    });
  });

  it('is handled as a no-op at the edges of the document', () => {
    const noop = { type: 'apply', operations: [], caret: null };
    expect(handleKey(state('a', ...blocks), key('ArrowUp', move), caret(0))).toEqual(noop);
    expect(handleKey(state('c', ...blocks), key('ArrowDown', move), caret(0))).toEqual(noop);
  });
});

describe('undo and redo keys', () => {
  const s = state('a', p('a', 'x'));

  it('routes Ctrl+Z and Cmd+Z to undo', () => {
    expect(handleKey(s, key('z', { ctrlKey: true }), caret(0))).toEqual({ type: 'undo' });
    expect(handleKey(s, key('z', { metaKey: true }), caret(0))).toEqual({ type: 'undo' });
  });

  it('routes Ctrl/Cmd+Shift+Z and Ctrl+Y to redo', () => {
    expect(handleKey(s, key('Z', { ctrlKey: true, shiftKey: true }), caret(0))).toEqual({ type: 'redo' });
    expect(handleKey(s, key('Z', { metaKey: true, shiftKey: true }), caret(0))).toEqual({ type: 'redo' });
    expect(handleKey(s, key('y', { ctrlKey: true }), caret(0))).toEqual({ type: 'redo' });
  });

  it('ignores plain z and y, and Alt combinations', () => {
    expect(handleKey(s, key('z'), caret(0))).toBeNull();
    expect(handleKey(s, key('y', { metaKey: true }), caret(0))).toBeNull();
    expect(handleKey(s, key('z', { ctrlKey: true, altKey: true }), caret(0))).toBeNull();
  });
});

describe('unhandled keys', () => {
  it('leaves typing and other keys to the browser', () => {
    const s = state('a', p('a', 'x'));
    for (const k of ['a', ' ', '/', 'Tab', 'Escape', 'Home', 'End']) {
      expect(handleKey(s, key(k), caret(0))).toBeNull();
    }
  });

  it('ignores keys for a block that is not in the state', () => {
    expect(handleKey(state('missing', p('a', 'x')), key('Enter'), caret(0))).toBeNull();
  });

  it('clamps a caret beyond the text to the end', () => {
    expect(handleKey(state('a', p('a', 'ab'), p('b', '')), key('Delete'), caret(10))).toMatchObject({
      operations: [{ type: 'mergeNext', id: 'a' }],
      caret: { offset: 2 },
    });
  });
});
