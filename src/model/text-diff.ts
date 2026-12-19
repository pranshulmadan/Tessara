/**
 * Minimal text diffs for Y.Text. A change is reduced to one replaced range
 * (common prefix and suffix kept), so concurrent typing elsewhere in the same
 * block is preserved instead of overwritten.
 *
 * Offsets are UTF-16 code units, like JavaScript string indexes. Boundaries
 * never fall between the two halves of a surrogate pair: splitting a pair
 * inside Y.Text would corrupt the character.
 */
import type * as Y from 'yjs';

/** Replace `deleteCount` code units at `index` with `insert`. */
export interface TextChange {
  readonly index: number;
  readonly deleteCount: number;
  readonly insert: string;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * True when `index` is a safe edit position in `text`: it does not follow a
 * high surrogate or precede a low surrogate. 0 and text.length are always
 * safe in well-formed text.
 */
export function isSafeOffset(text: string, index: number): boolean {
  return !isHighSurrogate(text.charCodeAt(index - 1)) && !isLowSurrogate(text.charCodeAt(index));
}

/** `index` as an integer in [0, text.length]; NaN becomes 0. */
export function clampOffset(text: string, index: number): number {
  if (Number.isNaN(index)) return 0;
  return Math.max(0, Math.min(Math.trunc(index), text.length));
}

/** Clamp `index` into [0, text.length] and move it backward off a surrogate pair. */
export function snapOffsetBackward(text: string, index: number): number {
  let i = clampOffset(text, index);
  while (i > 0 && !isSafeOffset(text, i)) i--;
  return i;
}

/** Clamp `index` into [0, text.length] and move it forward off a surrogate pair. */
export function snapOffsetForward(text: string, index: number): number {
  let i = clampOffset(text, index);
  while (i < text.length && !isSafeOffset(text, i)) i++;
  return i;
}

/**
 * Use the caret position to place a pure insertion or deletion exactly
 * where it happened ("aa" -> "aaa" with the caret at 1 inserts at 0, not 2).
 * Returns null when the caret does not explain the change.
 */
function changeAtCaret(oldText: string, newText: string, caret: number): TextChange | null {
  const delta = newText.length - oldText.length;
  if (!Number.isInteger(caret) || caret < 0 || caret > newText.length) return null;
  if (delta > 0) {
    // `delta` units were inserted, ending at the caret.
    const start = caret - delta;
    if (start < 0 || !isSafeOffset(oldText, start)) return null;
    if (newText.slice(0, start) !== oldText.slice(0, start) || newText.slice(caret) !== oldText.slice(start)) {
      return null;
    }
    return { index: start, deleteCount: 0, insert: newText.slice(start, caret) };
  }
  if (delta < 0) {
    // `-delta` units were deleted, starting at the caret.
    const end = caret - delta;
    if (!isSafeOffset(oldText, caret) || !isSafeOffset(oldText, end)) return null;
    if (oldText.slice(0, caret) !== newText.slice(0, caret) || oldText.slice(end) !== newText.slice(caret)) {
      return null;
    }
    return { index: caret, deleteCount: -delta, insert: '' };
  }
  return null;
}

/**
 * The smallest single-range change that turns `oldText` into `newText`, or
 * null when they are equal. Pass `caret` (the caret offset in `newText`
 * after the edit) to resolve ambiguous edits next to repeated characters.
 */
export function diffText(oldText: string, newText: string, caret?: number): TextChange | null {
  if (oldText === newText) return null;
  if (caret !== undefined) {
    const atCaret = changeAtCaret(oldText, newText, caret);
    if (atCaret) return atCaret;
  }

  const maxPrefix = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < maxPrefix && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) prefix++;
  // Never end the prefix on a high surrogate (the pair would be split).
  while (prefix > 0 && isHighSurrogate(oldText.charCodeAt(prefix - 1))) prefix--;

  const maxSuffix = maxPrefix - prefix;
  let suffix = 0;
  while (
    suffix < maxSuffix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix++;
  }
  // Never start the suffix on a low surrogate.
  while (suffix > 0 && isLowSurrogate(oldText.charCodeAt(oldText.length - suffix))) suffix--;

  return {
    index: prefix,
    deleteCount: oldText.length - prefix - suffix,
    insert: newText.slice(prefix, newText.length - suffix),
  };
}

/**
 * Apply a change to a Y.Text as one transaction. Inside an outer
 * transaction it joins that transaction (and its origin).
 */
export function applyTextChange(ytext: Y.Text, change: TextChange): void {
  const run = () => {
    if (change.deleteCount > 0) ytext.delete(change.index, change.deleteCount);
    if (change.insert.length > 0) ytext.insert(change.index, change.insert);
  };
  if (ytext.doc) ytext.doc.transact(run);
  else run();
}

/**
 * Bring `ytext` to `newText` with a minimal change. Returns true when the
 * text changed.
 */
export function applyTextDiff(ytext: Y.Text, newText: string, caret?: number): boolean {
  const change = diffText(ytext.toJSON(), newText, caret);
  if (!change) return false;
  applyTextChange(ytext, change);
  return true;
}
