import { describe, expect, it } from 'vitest';
import { IDLE_DRAG, computeDropTarget, dropIndex, reconcileDrag, sameDrag } from './drag';
import type { DropTarget } from './drag';

const ids = ['a', 'b', 'c', 'd'];

function at(blockId: string, position: DropTarget['position']): DropTarget {
  return { blockId, position };
}

/** The order after moving `id` to `toIndex`, like model.moveBlock. */
function moved(id: string, toIndex: number): string[] {
  const rest = ids.filter((x) => x !== id);
  rest.splice(toIndex, 0, id);
  return rest;
}

describe('computeDropTarget', () => {
  it('is null over the dragged block itself', () => {
    expect(computeDropTarget(ids, 'b', 'b', 'before')).toBeNull();
    expect(computeDropTarget(ids, 'b', 'b', 'after')).toBeNull();
  });

  it('is null after the block just above and before the block just below', () => {
    expect(computeDropTarget(ids, 'b', 'a', 'after')).toBeNull();
    expect(computeDropTarget(ids, 'b', 'c', 'before')).toBeNull();
  });

  it('is the hovered half for any drop that moves the block', () => {
    expect(computeDropTarget(ids, 'b', 'a', 'before')).toEqual(at('a', 'before'));
    expect(computeDropTarget(ids, 'b', 'c', 'after')).toEqual(at('c', 'after'));
    expect(computeDropTarget(ids, 'b', 'd', 'before')).toEqual(at('d', 'before'));
    expect(computeDropTarget(ids, 'a', 'd', 'after')).toEqual(at('d', 'after'));
  });

  it('is null when either block is not in the document', () => {
    expect(computeDropTarget(ids, 'x', 'a', 'before')).toBeNull();
    expect(computeDropTarget(ids, 'a', 'x', 'after')).toBeNull();
  });
});

describe('dropIndex', () => {
  it('moves a block down', () => {
    expect(dropIndex(ids, 'a', at('c', 'before'))).toBe(1);
    expect(moved('a', 1)).toEqual(['b', 'a', 'c', 'd']);
    expect(dropIndex(ids, 'a', at('c', 'after'))).toBe(2);
    expect(moved('a', 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(dropIndex(ids, 'b', at('d', 'after'))).toBe(3);
    expect(moved('b', 3)).toEqual(['a', 'c', 'd', 'b']);
  });

  it('moves a block up', () => {
    expect(dropIndex(ids, 'd', at('b', 'before'))).toBe(1);
    expect(moved('d', 1)).toEqual(['a', 'd', 'b', 'c']);
    expect(dropIndex(ids, 'd', at('b', 'after'))).toBe(2);
    expect(moved('d', 2)).toEqual(['a', 'b', 'd', 'c']);
    expect(dropIndex(ids, 'c', at('a', 'before'))).toBe(0);
    expect(moved('c', 0)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('swaps neighbors through their far half', () => {
    expect(moved('b', dropIndex(ids, 'b', at('c', 'after')) ?? -1)).toEqual(['a', 'c', 'b', 'd']);
    expect(moved('c', dropIndex(ids, 'c', at('b', 'before')) ?? -1)).toEqual(['a', 'c', 'b', 'd']);
  });

  it('is null for drops that would not move the block', () => {
    expect(dropIndex(ids, 'c', at('c', 'after'))).toBeNull();
    expect(dropIndex(ids, 'c', at('b', 'after'))).toBeNull();
    expect(dropIndex(ids, 'c', at('d', 'before'))).toBeNull();
  });

  it('is null when either block is gone', () => {
    expect(dropIndex(['a', 'c'], 'b', at('c', 'after'))).toBeNull();
    expect(dropIndex(['a', 'b'], 'a', at('c', 'after'))).toBeNull();
  });
});

describe('reconcileDrag', () => {
  const dragging = { draggingId: 'a', dropTarget: at('c', 'after') };

  it('keeps an idle drag and a drag that still applies, with their identity', () => {
    expect(reconcileDrag(ids, IDLE_DRAG)).toBe(IDLE_DRAG);
    expect(reconcileDrag(ids, dragging)).toBe(dragging);
    const noTarget = { draggingId: 'a', dropTarget: null };
    expect(reconcileDrag(ids, noTarget)).toBe(noTarget);
  });

  it('ends the drag when the dragged block is gone', () => {
    expect(reconcileDrag(['b', 'c', 'd'], dragging)).toBe(IDLE_DRAG);
    expect(reconcileDrag(['b'], { draggingId: 'a', dropTarget: null })).toBe(IDLE_DRAG);
  });

  it('clears the target when its block is gone', () => {
    expect(reconcileDrag(['a', 'b', 'd'], dragging)).toEqual({ draggingId: 'a', dropTarget: null });
  });

  it('clears a target that no longer moves the block', () => {
    // Another tab moved 'a' right after 'c'.
    expect(reconcileDrag(['b', 'c', 'a', 'd'], dragging)).toEqual({ draggingId: 'a', dropTarget: null });
  });
});

describe('sameDrag', () => {
  it('compares by value', () => {
    const over = (position: DropTarget['position']) => ({ draggingId: 'a', dropTarget: at('c', position) });
    expect(sameDrag(IDLE_DRAG, { draggingId: null, dropTarget: null })).toBe(true);
    expect(sameDrag(over('after'), over('after'))).toBe(true);
    expect(sameDrag(over('after'), over('before'))).toBe(false);
    expect(sameDrag({ draggingId: 'a', dropTarget: null }, { draggingId: 'b', dropTarget: null })).toBe(false);
  });
});
