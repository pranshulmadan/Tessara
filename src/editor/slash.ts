/**
 * Slash commands as pure functions: the command registry, filtering, and the
 * rules for opening, updating, navigating and applying the menu. The store
 * (src/editor/store.ts) keeps a SlashSession and calls these on input, keys
 * and document changes.
 */
import type { Block, BlockId, BlockKind } from '../model';
import type { CaretInfo, SlashCommandItem, SlashMenuState, TextSource } from './contracts';
import type { CaretTarget, EditorOperation, KeyInput } from './keyboard';

export interface SlashCommand extends SlashCommandItem {
  /** Extra search terms, matched after the label. */
  readonly keywords: readonly string[];
  readonly kind: BlockKind;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    id: 'paragraph',
    label: 'Text',
    description: 'Plain paragraph text',
    keywords: ['paragraph', 'plain', 'body', 'p'],
    kind: { type: 'paragraph' },
  },
  {
    id: 'heading1',
    label: 'Heading 1',
    description: 'Big section heading',
    keywords: ['h1', 'title', 'header', 'big', 'large'],
    kind: { type: 'heading', level: 1 },
  },
  {
    id: 'heading2',
    label: 'Heading 2',
    description: 'Medium section heading',
    keywords: ['h2', 'subheading', 'header', 'medium'],
    kind: { type: 'heading', level: 2 },
  },
  {
    id: 'heading3',
    label: 'Heading 3',
    description: 'Small section heading',
    keywords: ['h3', 'subheading', 'header', 'small'],
    kind: { type: 'heading', level: 3 },
  },
  {
    id: 'todo',
    label: 'To-do list',
    description: 'Track a task with a checkbox',
    keywords: ['todo', 'task', 'checkbox', 'checklist', 'check', 'list'],
    kind: { type: 'todo' },
  },
  {
    id: 'bulleted',
    label: 'Bulleted list',
    description: 'A simple bulleted list',
    keywords: ['ul', 'bullet', 'unordered', 'list', 'point', 'dash'],
    kind: { type: 'bulleted' },
  },
];

/** Lowercase, with everything but letters and digits removed: "To-do" and "to do" both become "todo". */
export function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** True when every character of `query` appears in `text` in order. */
function isSubsequence(query: string, text: string): boolean {
  let i = 0;
  for (const char of text) {
    if (char === query[i]) i++;
    if (i === query.length) return true;
  }
  return false;
}

/** Substring and subsequence matches need this many characters, so "/he" doesn't match "checkbox". */
const MIN_LOOSE_QUERY = 3;

/**
 * How well `query` (already normalized, not empty) matches a command; lower
 * is better, null is no match.
 *
 * 0. The label starts with it ("head" → Heading 1).
 * 1. The label starts with it from a later word ("list" → To-do list).
 * 2. A keyword starts with it ("h1", "checkbox").
 * 3. The label or a keyword contains it ("ead").
 * 4. The label contains its letters in order ("hdg1" → Heading 1).
 */
function rank(command: SlashCommand, query: string): number | null {
  const words = command.label.split(/[^\p{L}\p{N}]+/u).map(normalize).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    if (words.slice(i).join('').startsWith(query)) return i === 0 ? 0 : 1;
  }
  const keywords = command.keywords.map(normalize);
  if (keywords.some((k) => k.startsWith(query))) return 2;
  if (query.length < MIN_LOOSE_QUERY) return null;
  const label = words.join('');
  if (label.includes(query) || keywords.some((k) => k.includes(query))) return 3;
  return isSubsequence(query, label) ? 4 : null;
}

/** Commands matching `query`, best first; registry order breaks ties. An empty query matches all. */
export function filterSlashCommands(query: string): readonly SlashCommand[] {
  const q = normalize(query);
  if (q === '') return SLASH_COMMANDS;
  return SLASH_COMMANDS.flatMap((command, order) => {
    const r = rank(command, q);
    return r === null ? [] : [{ command, r, order }];
  })
    .sort((a, b) => a.r - b.r || a.order - b.order)
    .map((m) => m.command);
}

/** An open menu: where its "/" is and which item is highlighted. */
export interface SlashSession {
  readonly blockId: BlockId;
  /** Offset of the "/" in the block text. */
  readonly start: number;
  /** End of the query (exclusive). The query is text.slice(start + 1, end). */
  readonly end: number;
  readonly activeIndex: number;
}

/** The data part of SlashMenuState; the store adds the actions. */
export type SlashMenuView = Omit<SlashMenuState, 'items' | 'setActiveIndex' | 'select' | 'close'> & {
  readonly items: readonly SlashCommand[];
};

export const CLOSED_SLASH_MENU: SlashMenuView = {
  open: false,
  blockId: null,
  query: '',
  items: [],
  activeIndex: 0,
};

function isWhitespace(char: string | undefined): boolean {
  return char !== undefined && /\s/.test(char);
}

/**
 * The offset of a "/" this input just typed at the start of the block or
 * after whitespace, or null. It may replace a selection. Only an inserted "/"
 * counts, so deleting back to an existing "/" doesn't open the menu.
 */
export function typedSlashAt(previousText: string, text: string, caret: CaretInfo): number | null {
  if (caret.selectionLength !== 0) return null;
  const slash = caret.offset - 1;
  if (text[slash] !== '/') return null;
  if (slash > 0 && !isWhitespace(text[slash - 1])) return null;
  const after = text.slice(caret.offset);
  if (text.slice(0, slash) + after === previousText) return slash;
  const replaced =
    previousText.length >= text.length &&
    previousText[slash] !== '/' &&
    previousText.startsWith(text.slice(0, slash)) &&
    previousText.endsWith(after);
  return replaced ? slash : null;
}

/**
 * Whether a query closes the menu: one that starts with whitespace (the "/"
 * was meant literally), one with a line break (pasted), or one with
 * whitespace that has nothing to search for or matches nothing.
 */
function queryCloses(query: string): boolean {
  if (!/\s/.test(query)) return false;
  return isWhitespace(query[0]) || query.includes('\n') || normalize(query) === '' || filterSlashCommands(query).length === 0;
}

/** Keep the session open after an input in its block, or return null to close it. */
function updateSession(
  session: SlashSession,
  previousText: string,
  text: string,
  caret: CaretInfo,
  source: TextSource,
): SlashSession | null {
  const { start } = session;
  // Edits happen at the caret, inside the query, so the query end moves by the change in length.
  let end = session.end + text.length - previousText.length;
  // Except that a forward delete in the query can also remove text after it.
  if (source === 'deleteForward' && caret.offset <= session.end) end = Math.max(end, caret.offset);
  if (text[start] !== '/' || caret.selectionLength !== 0) return null;
  if (caret.offset <= start || caret.offset > end) return null;
  const query = text.slice(start + 1, end);
  if (queryCloses(query)) return null;
  const queryChanged = query !== previousText.slice(start + 1, session.end);
  return { ...session, end, activeIndex: queryChanged ? 0 : session.activeIndex };
}

/**
 * The session after the user changed block `blockId` from `previousText` to
 * `text`. Opens a menu when a "/" was typed (not pasted), and otherwise
 * updates or closes an open one.
 */
export function slashAfterInput(
  session: SlashSession | null,
  blockId: BlockId,
  previousText: string,
  text: string,
  caret: CaretInfo,
  source: TextSource = 'typing',
): SlashSession | null {
  const start = source === 'typing' ? typedSlashAt(previousText, text, caret) : null;
  if (start !== null) return { blockId, start, end: start + 1, activeIndex: 0 };
  return session?.blockId === blockId ? updateSession(session, previousText, text, caret, source) : null;
}

/**
 * What the menu shows for a session over the block's current text, or null
 * when the session no longer fits it (the block or its "/" is gone, e.g.
 * after a remote edit or undo) and must close.
 */
export function slashMenuView(session: SlashSession, text: string | null): SlashMenuView | null {
  if (text?.[session.start] !== '/' || session.end > text.length) return null;
  const query = text.slice(session.start + 1, session.end);
  const items = filterSlashCommands(query);
  const activeIndex = Math.max(0, Math.min(session.activeIndex, items.length - 1));
  return { open: true, blockId: session.blockId, query, items, activeIndex };
}

export type SlashKeyAction =
  /** Highlight another item. */
  | { readonly type: 'highlight'; readonly index: number }
  /** Apply items[index]. */
  | { readonly type: 'select'; readonly index: number }
  /**
   * Close the menu. When `handled` is false, the key goes on to the keyboard
   * rules and the browser (e.g. an arrow key moving the caret out of the query).
   */
  | { readonly type: 'close'; readonly handled: boolean };

/** Keys that work on the menu or the query, and do their normal job once the caret is elsewhere. */
const QUERY_KEYS = new Set([
  'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete',
]);

function hasModifier(key: KeyInput): boolean {
  return key.shiftKey || key.altKey || key.ctrlKey || key.metaKey;
}

/**
 * What a key does while the menu is open, or null when the menu ignores it.
 * `view` is what the menu currently shows.
 */
export function slashKeyAction(
  session: SlashSession,
  view: SlashMenuView,
  key: KeyInput,
  caret: CaretInfo,
): SlashKeyAction | null {
  const count = view.items.length;
  const plain = !hasModifier(key);
  // The caret can leave the query without a key or a click, e.g. with a phone keyboard's cursor control.
  const inQuery = caret.selectionLength === 0 && caret.offset > session.start && caret.offset <= session.end;
  if (!inQuery && QUERY_KEYS.has(key.key)) return { type: 'close', handled: false };
  switch (key.key) {
    case 'Escape':
      return { type: 'close', handled: true };
    case 'ArrowUp':
    case 'ArrowDown': {
      // With a modifier these select text, move the caret away or move the block.
      if (!plain) return { type: 'close', handled: false };
      if (count === 0) return { type: 'highlight', index: 0 };
      const delta = key.key === 'ArrowDown' ? 1 : -1;
      return { type: 'highlight', index: (view.activeIndex + delta + count) % count };
    }
    case 'Enter':
      // Shift+Enter inserts a line break, which ends the query.
      if (key.shiftKey && !key.altKey && !key.ctrlKey && !key.metaKey) return { type: 'close', handled: false };
      if (!plain) return null;
      return count > 0 ? { type: 'select', index: view.activeIndex } : { type: 'close', handled: true };
    case 'Tab':
      if (!plain) return null;
      return count > 0 ? { type: 'select', index: view.activeIndex } : { type: 'close', handled: true };
    // With Shift these select text, so the user is no longer typing a command.
    case 'ArrowLeft': {
      if (!plain) return { type: 'close', handled: false };
      return caret.offset - 1 <= session.start ? { type: 'close', handled: false } : null;
    }
    case 'ArrowRight': {
      if (!plain) return { type: 'close', handled: false };
      return caret.offset + 1 > session.end ? { type: 'close', handled: false } : null;
    }
    case 'Home':
    case 'End':
    case 'PageUp':
    case 'PageDown':
      return { type: 'close', handled: false };
    // Ctrl+A or Cmd+A selects text too.
    case 'a':
    case 'A':
      return (key.ctrlKey || key.metaKey) && !key.altKey ? { type: 'close', handled: false } : null;
    default:
      return null;
  }
}

/**
 * Applying `command`: remove the "/query" text, convert the block, and put
 * the caret where the "/" was. The store runs the operations as one
 * transaction, so this is one undo step.
 */
export function applySlashCommand(
  session: SlashSession,
  block: Block,
  command: SlashCommand,
): { readonly operations: readonly EditorOperation[]; readonly caret: CaretTarget } {
  const { start } = session;
  const end = Math.min(session.end, block.text.length);
  const text = block.text.slice(0, start) + block.text.slice(end);
  return {
    operations: [
      { type: 'setText', id: block.id, text, caret: start },
      { type: 'setKind', id: block.id, kind: command.kind },
    ],
    caret: { type: 'block', id: block.id, offset: start },
  };
}

function sameItems(a: readonly SlashCommand[], b: readonly SlashCommand[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

/** True when two views show the same thing, so a snapshot can keep its identity. */
export function sameSlashMenuView(a: SlashMenuView, b: SlashMenuView): boolean {
  return (
    a.open === b.open &&
    a.blockId === b.blockId &&
    a.query === b.query &&
    a.activeIndex === b.activeIndex &&
    sameItems(a.items, b.items)
  );
}
