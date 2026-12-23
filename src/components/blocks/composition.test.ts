import { describe, expect, it } from 'vitest';
import { editShown, receiveSaved, savedOffset, savedText, shownText, startComposition } from './composition';

describe('composition', () => {
  it('follows the DOM while the document has no other edits', () => {
    const edited = editShown(startComposition('ab'), 'aéb', 2);
    expect(shownText(edited)).toBe('aéb');
    expect(savedText(edited)).toBe('aéb');
    expect(receiveSaved(edited, 'aéb')).toBe(edited);
  });

  it('keeps edits on both sides of the composed text', () => {
    let c = editShown(startComposition('ab'), 'akb', 2);
    c = receiveSaved(c, '1akb');
    c = receiveSaved(c, '1akb2');
    expect(shownText(c)).toBe('akb');
    c = editShown(c, 'aかb', 2);
    expect(shownText(c)).toBe('aかb');
    expect(savedText(c)).toBe('1aかb2');
    expect([0, 1, 2, 3].map((offset) => savedOffset(c, offset))).toEqual([0, 2, 3, 4]);
  });

  it('keeps the composed text together when another edit lands right next to it', () => {
    let c = editShown(startComposition('a'), 'ak', 2);
    c = receiveSaved(c, 'akY');
    c = editShown(editShown(c, 'aか', 2), 'aかな', 3);
    expect(savedText(c)).toBe('aかなY');
    expect(savedOffset(c, 3)).toBe(3);
  });

  it('loses no text when edits on both sides arrive as one', () => {
    let c = editShown(startComposition('a'), 'ak', 2);
    c = receiveSaved(c, 'XakY');
    expect(savedText(c)).toBe('XakY');
    // Seen as one replaced range, so the "k" composed so far counts as the other tab's and stays.
    c = editShown(c, 'aか', 2);
    expect(savedText(c)).toBe('XakYか');
  });

  it('keeps remote deletions and loses no composed text to them', () => {
    let c = editShown(startComposition('one two'), 'onek two', 4);
    c = receiveSaved(c, 'two');
    expect(savedText(editShown(c, 'oneか two', 4))).toBe('かtwo');
    c = receiveSaved(c, '');
    expect(savedText(editShown(c, 'oneか two', 4))).toBe('か');
  });

  it('places an edit next to repeated characters by the caret', () => {
    const c = receiveSaved(startComposition('aa'), 'aXa');
    expect(savedText(editShown(c, 'aaa', 1))).toBe('aaXa');
    expect(savedText(editShown(c, 'aaa', 3))).toBe('aXaa');
    expect(savedText(editShown(c, 'a', 0))).toBe('Xa');
  });

  it('never splits a surrogate pair', () => {
    // The two emoji share their first code unit.
    let c = receiveSaved(startComposition('a😀b'), 'a😁b');
    expect(savedOffset(c, 3)).toBe(3);
    c = editShown(c, 'ab', 1);
    expect(savedText(c)).toBe('a😁b');
  });
});
