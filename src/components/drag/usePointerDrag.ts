import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type { DragController, DropPosition } from '../../editor/contracts';
import type { BlockId } from '../../model/types';

const SCROLL_EDGE_PX = 48;
const MAX_SCROLL_STEP_PX = 12;
const SIDE_MARGIN_PX = 48;

interface ActiveDragSession {
  pointerId: number | null;
  captureElement: HTMLElement | null;
  prevUserSelect: string;
  prevCursor: string;
  lastClientX: number;
  lastClientY: number;
  rafId: number | null;
  cleanupListeners: () => void;
}

function findDropTarget(
  clientX: number,
  clientY: number,
): { overId: BlockId; position: DropPosition } | null {
  if (typeof document.elementFromPoint !== 'function') {
    return null;
  }
  const hit = document.elementFromPoint(clientX, clientY);
  const row = hit?.closest<HTMLElement>('[data-block-id]') ?? null;
  if (!row) {
    return null;
  }
  const overId = row.dataset.blockId;
  if (!overId) {
    return null;
  }
  const rect = row.getBoundingClientRect();
  const position: DropPosition =
    clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  return { overId, position };
}

/**
 * True when the pointer is well to the side of the blocks, where a drop does
 * nothing. Between, above and below the blocks the last target still applies.
 */
function isBesideList(handle: HTMLElement, clientX: number): boolean {
  const list = handle.closest('[data-block-id]')?.parentElement;
  if (!list) {
    return false;
  }
  const { left, right } = list.getBoundingClientRect();
  return clientX < left - SIDE_MARGIN_PX || clientX > right + SIDE_MARGIN_PX;
}

function computeScrollDelta(clientY: number): number {
  const viewportHeight = window.innerHeight;
  if (viewportHeight <= 0) {
    return 0;
  }
  if (clientY < SCROLL_EDGE_PX) {
    const ratio = Math.min(1, Math.max(0, (SCROLL_EDGE_PX - clientY) / SCROLL_EDGE_PX));
    return -Math.max(1, Math.round(ratio * MAX_SCROLL_STEP_PX));
  }
  if (clientY > viewportHeight - SCROLL_EDGE_PX) {
    const ratio = Math.min(
      1,
      Math.max(0, (clientY - (viewportHeight - SCROLL_EDGE_PX)) / SCROLL_EDGE_PX),
    );
    return Math.max(1, Math.round(ratio * MAX_SCROLL_STEP_PX));
  }
  return 0;
}

function endDragSession(sessionRef: RefObject<ActiveDragSession | null>): boolean {
  const session = sessionRef.current;
  if (!session) {
    return false;
  }
  sessionRef.current = null;

  if (session.rafId !== null) {
    window.cancelAnimationFrame(session.rafId);
  }
  session.cleanupListeners();
  document.body.style.userSelect = session.prevUserSelect;
  document.body.style.cursor = session.prevCursor;

  if (
    session.captureElement &&
    session.pointerId !== null &&
    typeof session.captureElement.releasePointerCapture === 'function'
  ) {
    try {
      session.captureElement.releasePointerCapture(session.pointerId);
    } catch {
      // Ignore if capture was already released or unavailable.
    }
  }

  return true;
}

/**
 * Coordinates pointer capture, hover target resolution, Escape/cancel cleanup,
 * and viewport-edge auto-scrolling for a block drag handle.
 */
export function usePointerDrag(blockId: BlockId, drag: DragController) {
  const dragRef = useRef(drag);
  const blockIdRef = useRef(blockId);
  const sessionRef = useRef<ActiveDragSession | null>(null);

  // Before the next pointer event, which checks for a running drag.
  useLayoutEffect(() => {
    dragRef.current = drag;
    blockIdRef.current = blockId;
  });

  useEffect(() => {
    return () => {
      if (endDragSession(sessionRef)) {
        dragRef.current.cancel();
      }
    };
  }, []);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== undefined && event.button !== 0) {
      return;
    }

    // A second finger, on this handle or another one, must not take over the drag.
    const session = sessionRef.current;
    if (session ? session.pointerId !== event.pointerId : dragRef.current.draggingId !== null) {
      return;
    }

    if (endDragSession(sessionRef)) {
      dragRef.current.cancel();
    }

    event.preventDefault();

    const handle = event.currentTarget;
    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
    if (pointerId !== null && typeof handle.setPointerCapture === 'function') {
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        // Ignore if pointer capture is unavailable for synthetic events.
      }
    }

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'grabbing';

    const isMatchingPointer = (e: PointerEvent) => pointerId === null || e.pointerId === pointerId;

    const updateTarget = ({ lastClientX, lastClientY }: ActiveDragSession) => {
      const target = findDropTarget(lastClientX, lastClientY);
      if (target) {
        dragRef.current.dragOver(target.overId, target.position);
      } else if (isBesideList(handle, lastClientX)) {
        // Over the dragged block itself there is no target, so this clears the last one.
        dragRef.current.dragOver(blockIdRef.current, 'before');
      }
    };

    const stepAutoScroll = () => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      const deltaY = computeScrollDelta(session.lastClientY);
      if (deltaY === 0) {
        session.rafId = null;
        return;
      }
      window.scrollBy(0, deltaY);
      updateTarget(session);
      session.rafId = window.requestAnimationFrame(stepAutoScroll);
    };

    const syncAutoScroll = (session: ActiveDragSession) => {
      const deltaY = computeScrollDelta(session.lastClientY);
      if (deltaY !== 0 && session.rafId === null) {
        session.rafId = window.requestAnimationFrame(stepAutoScroll);
      } else if (deltaY === 0 && session.rafId !== null) {
        window.cancelAnimationFrame(session.rafId);
        session.rafId = null;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || !isMatchingPointer(e)) {
        return;
      }
      session.lastClientX = e.clientX;
      session.lastClientY = e.clientY;
      updateTarget(session);
      syncAutoScroll(session);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!isMatchingPointer(e)) {
        return;
      }
      if (endDragSession(sessionRef)) {
        dragRef.current.drop();
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      if (!isMatchingPointer(e)) {
        return;
      }
      if (endDragSession(sessionRef)) {
        dragRef.current.cancel();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (endDragSession(sessionRef)) {
          dragRef.current.cancel();
        }
      }
    };

    // After switching windows the release may never arrive, which would leave the drag running.
    const onWindowBlur = () => {
      if (endDragSession(sessionRef)) {
        dragRef.current.cancel();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);

    sessionRef.current = {
      pointerId,
      captureElement: handle,
      prevUserSelect,
      prevCursor,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      rafId: null,
      cleanupListeners: () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('blur', onWindowBlur);
      },
    };

    dragRef.current.startDrag(blockIdRef.current);
  }, []);

  return { onPointerDown };
}
