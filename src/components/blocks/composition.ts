/**
 * Merges a block's text while an input method composes in it (IME, dead keys).
 * Rewriting the DOM would abort the composition, so edits from another tab
 * wait, and the DOM and the document differ until it ends. Each character
 * records which of the two has it. An edit on either side finds its place next
 * to the characters around it, so it never undoes an edit from the other side.
 */
interface Char {
  /** One code point, so an edit never splits a surrogate pair. */
  readonly char: string;
  /** In the DOM. */
  readonly shown: boolean;
  /** In the document. */
  readonly saved: boolean;
}

export type Composition = readonly Char[];

type Side = 'shown' | 'saved';

/** A composition starting in a block whose DOM and document both have `text`. */
export function startComposition(text: string): Composition {
  return Array.from(text, (char) => ({ char, shown: true, saved: true }));
}

function textOf(composition: Composition, side: Side): string {
  return composition.map((c) => (c[side] ? c.char : '')).join('');
}

/** The text in the DOM. */
export function shownText(composition: Composition): string {
  return textOf(composition, 'shown');
}

/** The text in the document. */
export function savedText(composition: Composition): string {
  return textOf(composition, 'saved');
}

/**
 * Change one side's text to `text`, replacing the one range that differs. The
 * last `untouched` characters are matched first, to place an edit next to
 * repeated characters.
 */
function edit(composition: Composition, side: Side, text: string, untouched: number): Composition {
  const old = composition.flatMap((c, index) => (c[side] ? [{ char: c.char, index }] : []));
  const next = Array.from(text);
  const shorter = Math.min(old.length, next.length);
  let start = 0;
  let end = 0;
  const matchEnd = (limit: number) => {
    while (end < limit && old.at(-1 - end)?.char === next.at(-1 - end)) end++;
  };
  matchEnd(Math.min(shorter, untouched));
  while (start < shorter - end && old[start]?.char === next[start]) start++;
  matchEnd(shorter - start);

  const removed = new Set(old.slice(start, old.length - end).map((c) => c.index));
  // Insert where the removed text was, or right after the character before the edit.
  const at = (removed.size > 0 ? old[start]?.index : undefined) ?? (old[start - 1]?.index ?? -1) + 1;
  const inserted = next
    .slice(start, next.length - end)
    .map((char): Char => ({ char, shown: side === 'shown', saved: true }));
  const keep = (c: Char, index: number): Char[] => {
    if (!removed.has(index)) return [c];
    // What another tab deleted stays in the DOM for now; what was deleted here goes from both.
    return side === 'saved' && c.shown ? [{ ...c, saved: false }] : [];
  };
  return [
    ...composition.slice(0, at).flatMap((c, i) => keep(c, i)),
    ...inserted,
    ...composition.slice(at).flatMap((c, i) => keep(c, at + i)),
  ];
}

/** The user changed the DOM text to `text`; the edit ended at `caret`. The document gets the same edit. */
export function editShown(composition: Composition, text: string, caret: number): Composition {
  return edit(composition, 'shown', text, Array.from(text.slice(caret)).length);
}

/** The document's text is now `text`. Does nothing when that is what the last editShown led to. */
export function receiveSaved(composition: Composition, text: string): Composition {
  return savedText(composition) === text ? composition : edit(composition, 'saved', text, 0);
}

/** Where a DOM text offset is in the document's text: right after the same character. */
export function savedOffset(composition: Composition, offset: number): number {
  let shown = 0;
  let saved = 0;
  for (const c of composition) {
    if (shown >= offset) break;
    if (c.shown) shown += c.char.length;
    if (c.saved) saved += c.char.length;
  }
  return saved;
}
