import { describe, expect, it } from 'vitest';
import { mapOffset, mapSelection } from './caret';

function isSplitSurrogate(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const prev = text.charCodeAt(index - 1);
  const curr = text.charCodeAt(index);
  return prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff;
}

describe('mapOffset', () => {
  it('shifts offsets after an insertion and leaves offsets before it', () => {
    expect(mapOffset('world', 'hello world', 3)).toBe(9);
    expect(mapOffset('hello', 'hello world', 3)).toBe(3);
  });

  it('keeps an offset before text inserted at the exact same spot', () => {
    expect(mapOffset('hd', 'hello world', 1)).toBe(1);
    expect(mapOffset('hello', 'XYhello', 0)).toBe(0);
    expect(mapOffset('hello', 'hello!', 5)).toBe(5);
    expect(mapOffset('', 'hello', 0)).toBe(0);
  });

  it('shifts offsets after a deletion and collapses offsets inside it', () => {
    expect(mapOffset('hello world', 'world', 9)).toBe(3);
    expect(mapOffset('hello world', 'world', 6)).toBe(0);
    expect(mapOffset('hello world', 'hd', 5)).toBe(1);
    expect(mapOffset('hello world', 'hello', 3)).toBe(3);
    expect(mapOffset('ab', '', 1)).toBe(0);
    expect(mapOffset('ab', '', 2)).toBe(0);
  });

  it('maps repeated-character changes within bounds', () => {
    const mapped = mapOffset('aaa', 'aaaa', 2);
    expect(mapped).toBeGreaterThanOrEqual(0);
    expect(mapped).toBeLessThanOrEqual(4);
    expect(mapped).toBe(2);
  });

  it('never splits a surrogate pair across inserts, deletes, or replacements', () => {
    // Shared high surrogate: U+1F600 (D83D DE00) -> U+1F601 (D83D DE01)
    expect(mapOffset('a😀b', 'a😁b', 0)).toBe(0);
    expect(mapOffset('a😀b', 'a😁b', 1)).toBe(1);
    expect(mapOffset('a😀b', 'a😁b', 2)).toBe(1);
    expect(mapOffset('a😀b', 'a😁b', 3)).toBe(3);
    expect(mapOffset('a😀b', 'a😁b', 4)).toBe(4);

    // Shared low surrogate: U+1F600 (D83D DE00) -> U+1D600 (D835 DE00)
    expect(mapOffset('a😀b', 'a𝘀b', 1)).toBe(1);
    expect(mapOffset('a😀b', 'a𝘀b', 2)).toBe(1);
    expect(mapOffset('a😀b', 'a𝘀b', 3)).toBe(3);

    // Emoji inserted before and deleted around offset
    expect(mapOffset('a😀b', 'a🎉😀b', 3)).toBe(5);
    expect(mapOffset('a😀b', 'ab', 3)).toBe(1);
    expect(mapOffset('a😀b', 'ab', 4)).toBe(2);

    // Input offset that lands inside a surrogate pair snaps back
    const after = 'a😁b';
    const mapped = mapOffset('a😀b', after, 2);
    expect(isSplitSurrogate(after, mapped)).toBe(false);
    expect(mapOffset('a😀b', 'a😀b', 2)).toBe(1);
  });

  it('never selects text inserted at either edge of a selection', () => {
    const [before, after] = ['say hello now', 'say big hello now'];
    expect(mapSelection(before, after, { anchor: 4, focus: 9 })).toEqual({ anchor: 8, focus: 13 });
    expect(mapSelection(before, after, { anchor: 9, focus: 4 })).toEqual({ anchor: 13, focus: 8 });
    expect(mapSelection(before, 'say hello, now', { anchor: 4, focus: 9 })).toEqual({ anchor: 4, focus: 9 });
    // Also when it starts with the same letter as the selection.
    expect(mapSelection(before, 'say hhello now', { anchor: 4, focus: 9 })).toEqual({ anchor: 5, focus: 10 });
    expect(mapSelection(before, 'say hi hello now', { anchor: 9, focus: 4 })).toEqual({ anchor: 12, focus: 7 });
    // Inserted inside the selection, it stays selected.
    expect(mapSelection(before, 'say heXllo now', { anchor: 4, focus: 9 })).toEqual({ anchor: 4, focus: 10 });
  });

  it('keeps a caret in one place, before text inserted at it', () => {
    expect(mapSelection('hd', 'hello world', { anchor: 1, focus: 1 })).toEqual({ anchor: 1, focus: 1 });
  });

  it('clamps out-of-range offsets before mapping', () => {
    expect(mapOffset('hello', 'hi hello', -3)).toBe(0);
    expect(mapOffset('hello', 'hi hello', 99)).toBe(8);
  });
});
