import type { CaretInfo } from '../../editor/contracts';

const DEFAULT_CARET: CaretInfo = {
  offset: 0,
  selectionLength: 0,
  onFirstLine: true,
  onLastLine: true,
};

function createCollapsedRangeAt(el: HTMLElement, targetOffset: number): Range {
  const range = document.createRange();
  const totalLength = el.textContent?.length ?? 0;
  let remaining = Math.max(0, Math.min(targetOffset, totalLength));

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const len = node.textContent?.length ?? 0;
    if (remaining <= len) {
      range.setStart(node, remaining);
      range.collapse(true);
      return range;
    }
    remaining -= len;
    node = walker.nextNode();
  }

  range.setStart(el, 0);
  range.collapse(true);
  return range;
}

function getRangeRect(range: Range): DOMRect | null {
  if (typeof range.getClientRects === 'function') {
    const clientRect = range.getClientRects()[0];
    if (clientRect && clientRect.height > 0) {
      return clientRect;
    }
  }
  if (typeof range.getBoundingClientRect === 'function') {
    const boundingRect = range.getBoundingClientRect();
    return boundingRect.height > 0 ? boundingRect : null;
  }
  return null;
}

/** Compute CaretInfo from the current DOM selection within `el`. */
export function getCaretInfo(el: HTMLElement): CaretInfo {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return DEFAULT_CARET;
  }

  const range = selection.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) {
    return DEFAULT_CARET;
  }

  const preRange = document.createRange();
  preRange.selectNodeContents(el);
  preRange.setEnd(range.startContainer, range.startOffset);
  const offset = preRange.toString().length;

  const endRange = document.createRange();
  endRange.selectNodeContents(el);
  endRange.setEnd(range.endContainer, range.endOffset);
  const endOffset = endRange.toString().length;
  const selectionLength = Math.max(0, endOffset - offset);

  const text = el.textContent ?? '';
  if (text.length === 0) {
    return { offset, selectionLength, onFirstLine: true, onLastLine: true };
  }

  const hasNewlineBefore = text.slice(0, offset).includes('\n');
  const hasNewlineAfter = text.slice(offset + selectionLength).includes('\n');

  const caretRange = range.cloneRange();
  caretRange.collapse(true);
  const caretRect = getRangeRect(caretRange);
  const firstRect = getRangeRect(createCollapsedRangeAt(el, 0));
  const lastRect = getRangeRect(createCollapsedRangeAt(el, text.length));

  if (caretRect && firstRect && lastRect) {
    const tolerance = caretRect.height / 2;
    return {
      offset,
      selectionLength,
      onFirstLine: !hasNewlineBefore && Math.abs(caretRect.top - firstRect.top) < tolerance,
      onLastLine: !hasNewlineAfter && Math.abs(caretRect.bottom - lastRect.bottom) < tolerance,
    };
  }

  return {
    offset,
    selectionLength,
    onFirstLine: !hasNewlineBefore,
    onLastLine: !hasNewlineAfter,
  };
}

export interface SelectionOffsets {
  /** Where the selection started. After `focus` when it was made backwards. */
  readonly anchor: number;
  readonly focus: number;
}

/** The selection as text offsets in `el`, or null when it isn't inside `el`. */
export function getSelectionOffsets(el: HTMLElement): SelectionOffsets | null {
  const selection = window.getSelection();
  if (!selection?.anchorNode || !selection.focusNode) return null;
  if (!el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) return null;
  const offsetOf = (node: Node, offset: number) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.setEnd(node, offset);
    return range.toString().length;
  };
  return {
    anchor: offsetOf(selection.anchorNode, selection.anchorOffset),
    focus: offsetOf(selection.focusNode, selection.focusOffset),
  };
}

/** Select between two text offsets in `el`, keeping the direction. */
export function setSelectionOffsets(el: HTMLElement, { anchor, focus }: SelectionOffsets): void {
  const from = createCollapsedRangeAt(el, anchor);
  const to = createCollapsedRangeAt(el, focus);
  window.getSelection()?.setBaseAndExtent(from.startContainer, from.startOffset, to.startContainer, to.startOffset);
}

function isInsideSurrogatePair(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const prev = text.charCodeAt(index - 1);
  const curr = text.charCodeAt(index);
  return prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff;
}

/**
 * Map a UTF-16 offset from `before` into `after` across a single changed
 * range. Text inserted at the offset leaves it before the insertion, and an
 * offset inside removed text lands where that text was. Never splits a
 * surrogate pair.
 */
export function mapOffset(before: string, after: string, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, before.length));

  let start = 0;
  const shorter = Math.min(before.length, after.length);
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) {
    start++;
  }
  if (isInsideSurrogatePair(before, start) || isInsideSurrogatePair(after, start)) {
    start--;
  }

  let oldEnd = before.length;
  let newEnd = after.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    before.charCodeAt(oldEnd - 1) === after.charCodeAt(newEnd - 1)
  ) {
    oldEnd--;
    newEnd--;
  }
  if (isInsideSurrogatePair(before, oldEnd) || isInsideSurrogatePair(after, newEnd)) {
    oldEnd++;
    newEnd++;
  }

  let mapped: number;
  if (clamped <= start) {
    mapped = clamped;
  } else if (clamped >= oldEnd) {
    mapped = clamped + (newEnd - oldEnd);
  } else {
    mapped = start;
  }

  if (isInsideSurrogatePair(after, mapped)) {
    mapped--;
  }
  return mapped;
}

/** Map a selection so that text inserted at either edge stays outside it. */
export function mapSelection(before: string, after: string, { anchor, focus }: SelectionOffsets): SelectionOffsets {
  const start = Math.min(anchor, focus);
  const added = after.length - before.length;
  // If the text can have been inserted at the start, assume it was: typing over the selection must not delete it.
  if (anchor !== focus && added > 0 && after.startsWith(before.slice(0, start)) && after.endsWith(before.slice(start))) {
    return { anchor: anchor + added, focus: focus + added };
  }
  return { anchor: mapOffset(before, after, anchor), focus: mapOffset(before, after, focus) };
}

/** Place a collapsed caret at the given UTF-16 offset inside `el`. */
export function setCaretOffset(el: HTMLElement, offset: number): void {
  const selection = window.getSelection();
  if (!selection) {
    return;
  }
  const range = createCollapsedRangeAt(el, offset);
  selection.removeAllRanges();
  selection.addRange(range);
}
