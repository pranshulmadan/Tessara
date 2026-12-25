import { describe, expect, it } from 'vitest';
import type { Block } from '../model';
import type { CaretInfo } from './contracts';
import type { KeyInput } from './keyboard';
import {
  CLOSED_SLASH_MENU,
  SLASH_COMMANDS,
  applySlashCommand,
  filterSlashCommands,
  normalize,
  sameSlashMenuView,
  slashAfterInput,
  slashKeyAction,
  slashMenuView,
  typedSlashAt,
} from './slash';
import type { SlashMenuView, SlashSession } from './slash';

function caret(offset: number, selectionLength = 0): CaretInfo {
  return { offset, selectionLength, onFirstLine: true, onLastLine: true };
}

function key(k: string, modifiers: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput {
  return { key: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...modifiers };
}

function ids(query: string): string[] {
  return filterSlashCommands(query).map((c) => c.id);
}

function session(start: number, end: number, activeIndex = 0): SlashSession {
  return { blockId: 'a', start, end, activeIndex };
}

function view(s: SlashSession, text: string): SlashMenuView {
  const v = slashMenuView(s, text);
  if (!v) throw new Error('expected an open menu');
  return v;
}

describe('slash command registry', () => {
  it('has the six commands, each with a description and keywords', () => {
    expect(SLASH_COMMANDS.map((c) => c.label)).toEqual([
      'Text',
      'Heading 1',
      'Heading 2',
      'Heading 3',
      'To-do list',
      'Bulleted list',
    ]);
    for (const command of SLASH_COMMANDS) {
      expect(command.description).not.toBe('');
      expect(command.keywords.length).toBeGreaterThan(0);
    }
  });

  it('maps each command to its block kind', () => {
    expect(Object.fromEntries(SLASH_COMMANDS.map((c) => [c.id, c.kind]))).toEqual({
      paragraph: { type: 'paragraph' },
      heading1: { type: 'heading', level: 1 },
      heading2: { type: 'heading', level: 2 },
      heading3: { type: 'heading', level: 3 },
      todo: { type: 'todo' },
      bulleted: { type: 'bulleted' },
    });
  });
});

describe('filterSlashCommands', () => {
  it('returns every command in order for an empty query', () => {
    expect(filterSlashCommands('')).toBe(SLASH_COMMANDS);
    expect(filterSlashCommands('- ')).toBe(SLASH_COMMANDS);
  });

  it('ignores case, spaces and punctuation', () => {
    expect(normalize(' To-Do  List! ')).toBe('todolist');
    for (const query of ['todo', 'to-do', 'To Do', 'TO_DO', 'to do list']) {
      expect(ids(query)[0], query).toBe('todo');
    }
    expect(ids('heading1')).toEqual(['heading1']);
    expect(ids('Heading 2')).toEqual(['heading2']);
    expect(ids('HEAD-ING 3')).toEqual(['heading3']);
  });

  it('finds commands by keyword', () => {
    expect(ids('h1')).toEqual(['heading1']);
    expect(ids('h3')).toEqual(['heading3']);
    expect(ids('todo')).toContain('todo');
    expect(ids('checkbox')).toEqual(['todo']);
    expect(ids('task')).toEqual(['todo']);
    expect(ids('ul')).toEqual(['bulleted']);
    expect(ids('bullet')).toEqual(['bulleted']);
    expect(ids('paragraph')).toEqual(['paragraph']);
  });

  it('ranks label prefixes before keyword prefixes', () => {
    // "T" starts the labels Text and To-do list, and only the keyword "title" of Heading 1.
    expect(ids('t')).toEqual(['paragraph', 'todo', 'heading1']);
    // "Head" starts the heading labels and the keyword "header" of all three.
    expect(ids('head')).toEqual(['heading1', 'heading2', 'heading3']);
    // "Su" only starts keywords.
    expect(ids('su')).toEqual(['heading2', 'heading3']);
  });

  it('ranks a later word of a label after a first word and before keywords', () => {
    // "list" starts the second word of two labels and is also a keyword of both.
    expect(ids('list')).toEqual(['todo', 'bulleted']);
    // "Do" starts the second word of To-do list.
    expect(ids('do')).toEqual(['todo']);
    // "B" starts the label Bulleted list and the keywords "body" (Text) and "big" (Heading 1).
    expect(ids('b')).toEqual(['bulleted', 'paragraph', 'heading1']);
  });

  it('falls back to substrings and then letters in order', () => {
    expect(ids('ead')).toEqual(['heading1', 'heading2', 'heading3']);
    expect(ids('hdg2')).toEqual(['heading2']);
    expect(ids('blst')).toEqual(['bulleted']);
  });

  it('needs three characters for loose matches', () => {
    // "checkbox" contains "h" and "he", but short queries only match prefixes.
    expect(ids('h')).toEqual(['heading1', 'heading2', 'heading3']);
    expect(ids('he')).toEqual(['heading1', 'heading2', 'heading3']);
  });

  it('finds commands with letters left out', () => {
    expect(ids('hding1')).toEqual(['heading1']);
    expect(ids('tdo')).toEqual(['todo']);
    expect(ids('bltd')).toEqual(['bulleted']);
  });

  it('returns nothing when nothing matches', () => {
    expect(ids('xyz')).toEqual([]);
    expect(ids('heading 4')).toEqual([]);
  });
});

describe('typedSlashAt', () => {
  it('opens for a "/" typed at the start of the block', () => {
    expect(typedSlashAt('', '/', caret(1))).toBe(0);
    expect(typedSlashAt('text', '/text', caret(1))).toBe(0);
  });

  it('opens for a "/" typed after whitespace', () => {
    expect(typedSlashAt('one ', 'one /', caret(5))).toBe(4);
    expect(typedSlashAt('one\n', 'one\n/', caret(5))).toBe(4);
    expect(typedSlashAt('a b', 'a /b', caret(3))).toBe(2);
  });

  it('opens for a "/" typed over a selection', () => {
    expect(typedSlashAt('hello', '/', caret(1))).toBe(0);
    expect(typedSlashAt('foo world', 'foo /', caret(5))).toBe(4);
    expect(typedSlashAt('one two six', 'one / six', caret(5))).toBe(4);
    expect(typedSlashAt('foo world', 'foo/', caret(4))).toBeNull();
    // Text changed elsewhere too.
    expect(typedSlashAt('one two', 'xxx /', caret(5))).toBeNull();
  });

  it('does not open for a "/" inside a word', () => {
    expect(typedSlashAt('and', 'and/', caret(4))).toBeNull();
    expect(typedSlashAt('http:', 'http:/', caret(6))).toBeNull();
  });

  it('opens only when the "/" was just inserted', () => {
    // Deleting back to an existing "/" does not open it.
    expect(typedSlashAt('/x', '/', caret(1))).toBeNull();
    // Any other input next to a "/".
    expect(typedSlashAt('/', '/', caret(1))).toBeNull();
    expect(typedSlashAt('', 'x/', caret(2))).toBeNull();
    // A selection after the input.
    expect(typedSlashAt('', '/', caret(1, 1))).toBeNull();
  });
});

describe('slashAfterInput', () => {
  it('opens a session at the typed "/"', () => {
    expect(slashAfterInput(null, 'a', 'one ', 'one /', caret(5))).toEqual(session(4, 5));
  });

  it('extends the query as the user types', () => {
    let s = slashAfterInput(null, 'a', '', '/', caret(1));
    s = slashAfterInput(s, 'a', '/', '/h', caret(2));
    s = slashAfterInput(s, 'a', '/h', '/he', caret(3));
    expect(s).toEqual(session(0, 3));
    expect(slashAfterInput(s, 'a', '/he', '/h', caret(2))).toEqual(session(0, 2));
  });

  it('keeps the query end in step with edits inside the query', () => {
    // "/head| more" with the caret after "he": typing "x" there.
    expect(slashAfterInput(session(0, 5), 'a', '/head more', '/hexad more', caret(4))).toEqual(session(0, 6));
  });

  it('resets the highlight when the query changes, and keeps it otherwise', () => {
    expect(slashAfterInput(session(0, 2, 2), 'a', '/h', '/he', caret(3))?.activeIndex).toBe(0);
    // An input that leaves the query as it was.
    expect(slashAfterInput(session(0, 2, 2), 'a', '/h', '/h', caret(2))?.activeIndex).toBe(2);
  });

  it('closes when the "/" is deleted', () => {
    expect(slashAfterInput(session(0, 1), 'a', '/', '', caret(0))).toBeNull();
    expect(slashAfterInput(session(4, 6), 'a', 'one /h', 'one h', caret(4))).toBeNull();
  });

  it('closes when the caret leaves the query', () => {
    expect(slashAfterInput(session(2, 4), 'a', 'x /h', 'xy /h', caret(2))).toBeNull();
    expect(slashAfterInput(session(0, 2), 'a', '/h tail', '/h tailz', caret(8))).toBeNull();
    expect(slashAfterInput(session(0, 2), 'a', '/h', '/he', caret(2, 1))).toBeNull();
  });

  it('closes after a space with no matches, and stays open while a spaced query matches', () => {
    expect(slashAfterInput(session(0, 8), 'a', '/heading', '/heading ', caret(9))).toEqual(session(0, 9));
    expect(slashAfterInput(session(0, 9), 'a', '/heading ', '/heading 1', caret(10))).toEqual(session(0, 10));
    expect(slashAfterInput(session(0, 4), 'a', '/xyz', '/xyz ', caret(5))).toBeNull();
    expect(slashAfterInput(session(0, 9), 'a', '/heading ', '/heading 4', caret(10))).toBeNull();
  });

  it('stays open with no matches until a space is typed', () => {
    expect(slashAfterInput(session(0, 3), 'a', '/xy', '/xyz', caret(4))).toEqual(session(0, 4));
  });

  it('closes when a space follows the "/" directly', () => {
    expect(slashAfterInput(session(0, 1), 'a', '/', '/ ', caret(2))).toBeNull();
  });

  it('reopens at a new "/" typed after the old query closed', () => {
    expect(slashAfterInput(session(0, 5), 'a', '/xyz ', '/xyz /', caret(6))).toEqual(session(5, 6));
  });

  it('opens at a new "/" typed after a space, also while the old query still matches', () => {
    expect(slashAfterInput(session(0, 3), 'a', '/h ', '/h /', caret(4))).toEqual(session(3, 4));
    expect(slashAfterInput(session(0, 2), 'a', '/h', '/h/', caret(3))).toEqual(session(0, 3));
  });

  it('closes after a space when the query has no letters or digits', () => {
    expect(slashAfterInput(session(0, 2), 'a', '/-', '/- ', caret(3))).toBeNull();
    expect(slashAfterInput(session(0, 1), 'a', '/', '/-', caret(2))).toEqual(session(0, 2));
  });

  it('opens nothing for a pasted "/", but still updates an open menu', () => {
    expect(slashAfterInput(null, 'a', '', '/', caret(1), 'paste')).toBeNull();
    expect(slashAfterInput(session(0, 1), 'a', '/', '/he', caret(3), 'paste')).toEqual(session(0, 3));
  });

  it('drops a session of another block', () => {
    expect(slashAfterInput(session(0, 1), 'b', '', 'x', caret(1))).toBeNull();
  });
});

describe('slashMenuView', () => {
  it('shows the query and its matches', () => {
    expect(slashMenuView(session(4, 7), 'one /h1 tail')).toEqual({
      open: true,
      blockId: 'a',
      query: 'h1',
      items: filterSlashCommands('h1'),
      activeIndex: 0,
    });
  });

  it('clamps the highlight to the items', () => {
    expect(slashMenuView(session(0, 5, 4), '/head')?.activeIndex).toBe(2);
    expect(slashMenuView(session(0, 4, 3), '/xyz')?.activeIndex).toBe(0);
  });

  it('closes when the block or its "/" is gone', () => {
    expect(slashMenuView(session(0, 2), null)).toBeNull();
    expect(slashMenuView(session(0, 2), 'xh')).toBeNull();
    expect(slashMenuView(session(0, 4), '/h')).toBeNull();
  });

  it('compares views by content', () => {
    const a = view(session(0, 2), '/h');
    expect(sameSlashMenuView(a, view(session(0, 2), '/h'))).toBe(true);
    expect(sameSlashMenuView(a, view(session(0, 2, 1), '/h'))).toBe(false);
    expect(sameSlashMenuView(a, view(session(0, 3), '/he'))).toBe(false);
    expect(sameSlashMenuView(a, CLOSED_SLASH_MENU)).toBe(false);
    expect(sameSlashMenuView(CLOSED_SLASH_MENU, { ...CLOSED_SLASH_MENU })).toBe(true);
  });
});

describe('slashKeyAction', () => {
  const s = session(0, 2, 0);
  const headings = view(s, '/h'); // three items

  it('closes on Escape', () => {
    expect(slashKeyAction(s, headings, key('Escape'), caret(2))).toEqual({ type: 'close', handled: true });
  });

  it('moves the highlight with ArrowUp and ArrowDown, wrapping around', () => {
    expect(slashKeyAction(s, headings, key('ArrowDown'), caret(2))).toEqual({ type: 'highlight', index: 1 });
    expect(slashKeyAction(s, headings, key('ArrowUp'), caret(2))).toEqual({ type: 'highlight', index: 2 });
    const last = view(session(0, 2, 2), '/h');
    expect(slashKeyAction(s, last, key('ArrowDown'), caret(2))).toEqual({ type: 'highlight', index: 0 });
  });

  it('takes the arrows without moving when nothing matches', () => {
    const q = session(0, 4);
    const none = view(q, '/xyz');
    expect(slashKeyAction(q, none, key('ArrowDown'), caret(4))).toEqual({ type: 'highlight', index: 0 });
  });

  it('selects the highlighted item with Enter or Tab', () => {
    const second = view(session(0, 2, 1), '/h');
    expect(slashKeyAction(s, second, key('Enter'), caret(2))).toEqual({ type: 'select', index: 1 });
    expect(slashKeyAction(s, second, key('Tab'), caret(2))).toEqual({ type: 'select', index: 1 });
  });

  it.each([
    'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete',
  ])('closes and passes %s on when the caret left the query', (k) => {
    const q = session(2, 5);
    const v = view(q, 'a /hea b');
    const closed = { type: 'close', handled: false };
    expect(slashKeyAction(q, v, key(k), caret(1))).toEqual(closed);
    expect(slashKeyAction(q, v, key(k), caret(2))).toEqual(closed);
    expect(slashKeyAction(q, v, key(k), caret(6))).toEqual(closed);
    expect(slashKeyAction(q, v, key(k), caret(3, 1))).toEqual(closed);
    // Ctrl and Alt combinations edit or move the caret there too.
    expect(slashKeyAction(q, v, key(k, { ctrlKey: true }), caret(1))).toEqual(closed);
    expect(slashKeyAction(q, v, key(k, { altKey: true }), caret(6))).toEqual(closed);
    expect(slashKeyAction(q, v, key(k, { shiftKey: true }), caret(6))).toEqual(closed);
    // At both ends of the query, except for the arrow that leaves it.
    if (k !== 'ArrowLeft') expect(slashKeyAction(q, v, key(k), caret(3))).not.toEqual(closed);
    if (k !== 'ArrowRight') expect(slashKeyAction(q, v, key(k), caret(5))).not.toEqual(closed);
  });

  it('closes and swallows Enter or Tab when nothing matches', () => {
    const q = session(0, 4);
    const none = view(q, '/xyz');
    expect(slashKeyAction(q, none, key('Enter'), caret(4))).toEqual({ type: 'close', handled: true });
    expect(slashKeyAction(q, none, key('Tab'), caret(4))).toEqual({ type: 'close', handled: true });
  });

  it('closes and passes Shift+Enter on to insert a line break', () => {
    expect(slashKeyAction(s, headings, key('Enter', { shiftKey: true }), caret(2))).toEqual({
      type: 'close',
      handled: false,
    });
  });

  it('closes when Ctrl+A or Cmd+A selects the whole block', () => {
    const q = session(2, 5);
    const v = view(q, 'a /hea b');
    expect(slashKeyAction(q, v, key('a', { ctrlKey: true }), caret(5))).toEqual({ type: 'close', handled: false });
    expect(slashKeyAction(q, v, key('A', { metaKey: true }), caret(5))).toEqual({ type: 'close', handled: false });
    expect(slashKeyAction(q, v, key('a'), caret(5))).toBeNull();
    // AltGr+A types a letter on some keyboards; browsers report it as Ctrl+Alt.
    expect(slashKeyAction(q, v, key('a', { ctrlKey: true, altKey: true }), caret(5))).toBeNull();
  });

  it('closes when Shift and an arrow key select text', () => {
    const q = session(2, 5);
    const v = view(q, 'a /hea b');
    expect(slashKeyAction(q, v, key('ArrowLeft', { shiftKey: true }), caret(4))).toEqual({ type: 'close', handled: false });
    expect(slashKeyAction(q, v, key('ArrowRight', { shiftKey: true }), caret(4, 1))).toEqual({ type: 'close', handled: false });
  });

  it.each([
    ['selects text', { shiftKey: true }],
    ['jumps with Ctrl', { ctrlKey: true }],
    ['jumps with Cmd', { metaKey: true }],
    ['jumps with Alt', { altKey: true }],
    ['moves the block', { altKey: true, shiftKey: true }],
  ])('closes when ArrowUp or ArrowDown %s', (_name, modifiers) => {
    expect(slashKeyAction(s, headings, key('ArrowUp', modifiers), caret(2))).toEqual({ type: 'close', handled: false });
    expect(slashKeyAction(s, headings, key('ArrowDown', modifiers), caret(2))).toEqual({ type: 'close', handled: false });
  });

  it('closes when ArrowLeft or ArrowRight would leave the query', () => {
    const q = session(2, 5); // "a /hea| b"
    const v = view(q, 'a /hea b');
    expect(slashKeyAction(q, v, key('ArrowLeft'), caret(4))).toBeNull();
    expect(slashKeyAction(q, v, key('ArrowLeft'), caret(3))).toEqual({ type: 'close', handled: false });
    expect(slashKeyAction(q, v, key('ArrowRight'), caret(4))).toBeNull();
    expect(slashKeyAction(q, v, key('ArrowRight'), caret(5))).toEqual({ type: 'close', handled: false });
    expect(slashKeyAction(q, v, key('Home'), caret(4))).toEqual({ type: 'close', handled: false });
  });

  it('leaves other keys alone', () => {
    expect(slashKeyAction(s, headings, key('a'), caret(2))).toBeNull();
    expect(slashKeyAction(s, headings, key('Backspace'), caret(2))).toBeNull();
    expect(slashKeyAction(s, headings, key('z', { ctrlKey: true }), caret(2))).toBeNull();
    expect(slashKeyAction(s, headings, key('Tab', { shiftKey: true }), caret(2))).toBeNull();
  });
});

describe('applySlashCommand', () => {
  const block: Block = { id: 'a', type: 'paragraph', text: 'one /h1 two' };
  const h1 = SLASH_COMMANDS[1];

  it('removes the "/query", converts the block and puts the caret at the "/"', () => {
    if (!h1) throw new Error('missing command');
    expect(applySlashCommand(session(4, 7), block, h1)).toEqual({
      operations: [
        { type: 'setText', id: 'a', text: 'one  two', caret: 4 },
        { type: 'setKind', id: 'a', kind: { type: 'heading', level: 1 } },
      ],
      caret: { type: 'block', id: 'a', offset: 4 },
    });
  });
});
