/**
 * Drag-to-reorder rules, free of React and Yjs: where a dragged block may
 * land and the index it moves to. The store keeps the drag state and runs
 * the move.
 */
import type { BlockId } from '../model/types';
import type { DragController, DropPosition } from './contracts';

export type DropTarget = NonNullable<DragController['dropTarget']>;

/** What useBlockDrag reads. */
export interface DragView {
  readonly draggingId: BlockId | null;
  readonly dropTarget: DropTarget | null;
}

export const IDLE_DRAG: DragView = { draggingId: null, dropTarget: null };

/**
 * The index in the final order that dropping `draggingId` at `target` moves
 * it to, or null when either block is missing or the drop would leave the
 * block where it is (over itself, "after" the block just above it, "before"
 * the block just below it).
 */
export function dropIndex(ids: readonly BlockId[], draggingId: BlockId, target: DropTarget): number | null {
  const from = ids.indexOf(draggingId);
  const over = ids.indexOf(target.blockId);
  if (from < 0 || over < 0 || from === over) return null;
  // Where the target sits once the dragged block is taken out.
  const overInRest = over > from ? over - 1 : over;
  const to = target.position === 'before' ? overInRest : overInRest + 1;
  return to === from ? null : to;
}

/** Where the block would land with the pointer over `overId`, or null when that wouldn't move it. */
export function computeDropTarget(
  ids: readonly BlockId[],
  draggingId: BlockId,
  overId: BlockId,
  position: DropPosition,
): DropTarget | null {
  const target = { blockId: overId, position };
  return dropIndex(ids, draggingId, target) === null ? null : target;
}

export function sameDrag(a: DragView, b: DragView): boolean {
  return (
    a.draggingId === b.draggingId &&
    a.dropTarget?.blockId === b.dropTarget?.blockId &&
    a.dropTarget?.position === b.dropTarget?.position
  );
}

/**
 * Bring a drag up to date with the current order. The drag ends when the
 * dragged or the target block is gone (another tab or undo deleted it); a
 * target that became a no-op (a remote move) is dropped.
 */
export function reconcileDrag(ids: readonly BlockId[], drag: DragView): DragView {
  const { draggingId, dropTarget } = drag;
  if (draggingId === null) return drag;
  if (!ids.includes(draggingId)) return IDLE_DRAG;
  if (!dropTarget) return drag;
  if (!ids.includes(dropTarget.blockId)) return IDLE_DRAG;
  return dropIndex(ids, draggingId, dropTarget) === null ? { draggingId, dropTarget: null } : drag;
}
