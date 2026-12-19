import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  applyTextChange,
  applyTextDiff,
  clampOffset,
  diffText,
  isSafeOffset,
  snapOffsetBackward,
  snapOffsetForward,
} from './text-diff';
import type { TextChange } from './text-diff';

const GRIN = '\u{1F600}'; // \uD83D\uDE00
const BEAM = '\u{1F601}'; // \uD83D\uDE01
const ROFL = '\u{1F923}'; // \uD83E\uDD23

function apply(text: string, change: TextChange | null): string {
  if (!change) return text;
  return text.slice(0, change.index) + change.insert + text.slice(change.index + change.deleteCount);
}

/** Every boundary of a change must be a safe offset in both strings. */
function expectSafe(oldText: string, newText: string, change: TextChange | null): void {
  expect(change).not.toBeNull();
  if (!change) return;
  expect(isSafeOffset(oldText, change.index)).toBe(true);
  expect(isSafeOffset(oldText, change.index + change.deleteCount)).toBe(true);
  expect(isSafeOffset(newText, change.index)).toBe(true);
  expect(isSafeOffset(newText, change.index + change.insert.length)).toBe(true);
  expect(apply(oldText, change)).toBe(newText);
}

describe('diffText', () => {
  it('returns null for equal texts', () => {
    expect(diffText('same', 'same')).toBeNull();
    expect(diffText('', '')).toBeNull();
  });

  it('finds an insertion', () => {
    expect(diffText('helo', 'hello')).toEqual({ index: 3, deleteCount: 0, insert: 'l' });
    expect(diffText('', 'abc')).toEqual({ index: 0, deleteCount: 0, insert: 'abc' });
    expect(diffText('world', 'hello world')).toEqual({ index: 0, deleteCount: 0, insert: 'hello ' });
  });

  it('finds a deletion', () => {
    expect(diffText('hello', 'helo')).toEqual({ index: 3, deleteCount: 1, insert: '' });
    expect(diffText('abc', '')).toEqual({ index: 0, deleteCount: 3, insert: '' });
  });

  it('finds a replacement', () => {
    expect(diffText('the cat sat', 'the dog sat')).toEqual({ index: 4, deleteCount: 3, insert: 'dog' });
    expect(diffText('abc', 'xyz')).toEqual({ index: 0, deleteCount: 3, insert: 'xyz' });
  });

  it('keeps prefix and suffix from overlapping in repeated text', () => {
    const change = diffText('aaa', 'aaaa');
    expect(change).toEqual({ index: 3, deleteCount: 0, insert: 'a' });
    expect(apply('abab', diffText('abab', 'ab'))).toBe('ab');
  });

  it('handles newlines like any other character', () => {
    expect(diffText('line 1line 2', 'line 1\nline 2')).toEqual({ index: 6, deleteCount: 0, insert: '\n' });
    expect(diffText('a\n\nb', 'a\nb')).toEqual({ index: 2, deleteCount: 1, insert: '' });
  });

  it('does not split a surrogate pair when emoji share a high surrogate', () => {
    // Both emoji start with \uD83D, so a naive prefix would end mid-pair.
    const change = diffText(`a${GRIN}b`, `a${BEAM}b`);
    expect(change).toEqual({ index: 1, deleteCount: 2, insert: BEAM });
    expectSafe(`a${GRIN}b`, `a${BEAM}b`, change);
  });

  it('does not split a surrogate pair when emoji share a low surrogate', () => {
    const left = '\uD83D\uDD23'; // U+1F523, same low half as U+1F923
    const change = diffText(`x${left}y`, `x${ROFL}y`);
    expect(change).toEqual({ index: 1, deleteCount: 2, insert: ROFL });
    expectSafe(`x${left}y`, `x${ROFL}y`, change);
  });

  it('inserts and deletes whole emoji', () => {
    expectSafe('ab', `a${GRIN}b`, diffText('ab', `a${GRIN}b`));
    expectSafe(`a${GRIN}b`, 'ab', diffText(`a${GRIN}b`, 'ab'));
    expectSafe(`${GRIN}${GRIN}`, `${GRIN}${BEAM}${GRIN}`, diffText(`${GRIN}${GRIN}`, `${GRIN}${BEAM}${GRIN}`));
    expectSafe(GRIN, BEAM, diffText(GRIN, BEAM));
    expectSafe(`${GRIN}`, `${GRIN}${GRIN}`, diffText(GRIN, `${GRIN}${GRIN}`));
  });

  it('always produces safe boundaries for many emoji edits', () => {
    const pieces = ['a', GRIN, BEAM, ROFL, '\n', 'b'];
    const strings: string[] = [''];
    for (const p of pieces) for (const q of pieces) strings.push(p + q, p + q + p);
    for (const a of strings) {
      for (const b of strings) {
        const change = diffText(a, b);
        if (a === b) expect(change).toBeNull();
        else expectSafe(a, b, change);
      }
    }
  });

  describe('with a caret hint', () => {
    it('places an insertion next to repeated characters at the caret', () => {
      // Typing "a" at offset 0 of "aa": caret ends at 1.
      expect(diffText('aa', 'aaa', 1)).toEqual({ index: 0, deleteCount: 0, insert: 'a' });
      expect(diffText('aa', 'aaa')).toEqual({ index: 2, deleteCount: 0, insert: 'a' });
    });

    it('places a deletion next to repeated characters at the caret', () => {
      // Backspace on the first "a" of "aaa": caret ends at 0.
      expect(diffText('aaa', 'aa', 0)).toEqual({ index: 0, deleteCount: 1, insert: '' });
    });

    it('falls back to prefix and suffix when the caret does not explain the change', () => {
      expect(diffText('abc', 'abxc', 0)).toEqual({ index: 2, deleteCount: 0, insert: 'x' });
      expect(diffText('abc', 'ac', 3)).toEqual({ index: 1, deleteCount: 1, insert: '' });
      expect(diffText('abc', 'axc', 2)).toEqual({ index: 1, deleteCount: 1, insert: 'x' });
      expect(diffText('abc', 'abcd', 99)).toEqual({ index: 3, deleteCount: 0, insert: 'd' });
      expect(diffText('abc', 'abcd', -1)).toEqual({ index: 3, deleteCount: 0, insert: 'd' });
      expect(diffText('abc', 'abcd', 1.5)).toEqual({ index: 3, deleteCount: 0, insert: 'd' });
      // Lengths fit, but the text around the caret does not match.
      expect(diffText('abc', 'abXc', 4)).toEqual({ index: 2, deleteCount: 0, insert: 'X' });
      expect(diffText('abc', 'ac', 0)).toEqual({ index: 1, deleteCount: 1, insert: '' });
    });

    it('rejects a caret that would split a surrogate pair', () => {
      // Pasting a whole emoji after an emoji with the caret reported mid-pair.
      const change = diffText(GRIN, GRIN + GRIN, 3);
      expectSafe(GRIN, GRIN + GRIN, change);
      const removal = diffText(GRIN + GRIN, GRIN, 1);
      expectSafe(GRIN + GRIN, GRIN, removal);
    });

    it('uses the caret for emoji typed between equal emoji', () => {
      expect(diffText(GRIN + GRIN, GRIN + GRIN + GRIN, 2)).toEqual({ index: 0, deleteCount: 0, insert: GRIN });
    });
  });
});

describe('offset helpers', () => {
  it('detects offsets inside a surrogate pair', () => {
    const text = `a${GRIN}b`;
    expect(isSafeOffset(text, 0)).toBe(true);
    expect(isSafeOffset(text, 1)).toBe(true);
    expect(isSafeOffset(text, 2)).toBe(false);
    expect(isSafeOffset(text, 3)).toBe(true);
    expect(isSafeOffset(text, 4)).toBe(true);
  });

  it('clamps offsets', () => {
    expect(clampOffset('abc', -5)).toBe(0);
    expect(clampOffset('abc', 10)).toBe(3);
    expect(clampOffset('abc', 1.7)).toBe(1);
    expect(clampOffset('abc', Number.NaN)).toBe(0);
  });

  it('snaps offsets off surrogate pairs', () => {
    const text = `a${GRIN}b`;
    expect(snapOffsetBackward(text, 2)).toBe(1);
    expect(snapOffsetForward(text, 2)).toBe(3);
    expect(snapOffsetBackward(text, 3)).toBe(3);
    expect(snapOffsetForward(text, 1)).toBe(1);
    expect(snapOffsetForward(text, 99)).toBe(4);
  });
});

describe('applyTextDiff', () => {
  function ytextWith(text: string): Y.Text {
    const doc = new Y.Doc();
    const ytext = doc.getText('t');
    ytext.insert(0, text);
    return ytext;
  }

  it('brings a Y.Text to the new value', () => {
    const ytext = ytextWith('hello world');
    expect(applyTextDiff(ytext, 'hello brave world')).toBe(true);
    expect(ytext.toJSON()).toBe('hello brave world');
    expect(applyTextDiff(ytext, 'hello')).toBe(true);
    expect(ytext.toJSON()).toBe('hello');
  });

  it('returns false when nothing changed', () => {
    const ytext = ytextWith('same');
    let updates = 0;
    ytext.doc?.on('update', () => updates++);
    expect(applyTextDiff(ytext, 'same')).toBe(false);
    expect(updates).toBe(0);
  });

  it('only touches the changed range', () => {
    const ytext = ytextWith('abcdef');
    const deltas: unknown[] = [];
    ytext.observe((event) => deltas.push(event.delta));
    applyTextDiff(ytext, 'abXYef');
    expect(deltas).toEqual([[{ retain: 2 }, { delete: 2 }, { insert: 'XY' }]]);
  });

  it('keeps emoji intact in Y.Text', () => {
    const ytext = ytextWith(`a${GRIN}b`);
    applyTextDiff(ytext, `a${BEAM}b`);
    expect(ytext.toJSON()).toBe(`a${BEAM}b`);
    applyTextDiff(ytext, `a${BEAM}${GRIN}b`);
    expect(ytext.toJSON()).toBe(`a${BEAM}${GRIN}b`);
    applyTextDiff(ytext, `${GRIN}b`);
    expect(ytext.toJSON()).toBe(`${GRIN}b`);
  });

  it('applies a change to a Y.Text that is not in a document yet', () => {
    const ytext = new Y.Text();
    applyTextChange(ytext, { index: 0, deleteCount: 0, insert: 'later' });
    const doc = new Y.Doc();
    doc.getMap('m').set('t', ytext);
    expect(ytext.toJSON()).toBe('later');
  });

  it('applies a change with both a deletion and an insertion', () => {
    const ytext = ytextWith('abc');
    applyTextChange(ytext, { index: 1, deleteCount: 1, insert: 'XY' });
    expect(ytext.toJSON()).toBe('aXYc');
  });
});
