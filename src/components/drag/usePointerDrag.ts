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
const RIGHT_EDGE_CANCEL_PX = 24;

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

interface DropPoint {
  readonly overId: BlockId;
  readonly position: DropPosition;
}

/** Rows scroll behind the header, so they are visible from here down. A whole pixel, as hit tests may round down. */
function visibleTop(): number {
  return Math.ceil(document.querySelector('header')?.getBoundingClientRect().bottom ?? 0);
}

function findDropTarget(clientX: number, clientY: number): DropPoint | null {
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
  // The line above a row that is partly behind the header wouldn't show.
  const position: DropPosition =
    clientY < rect.top + rect.height / 2 && rect.top >= visibleTop() ? 'before' : 'after';
  return { overId, position };
}

/** Where to look for a row: over the header or outside the window, at the nearest visible place. */
function toVisibleY(clientY: number): number {
  return Math.max(visibleTop(), Math.min(clientY, window.innerHeight - 1));
}

/** Above the first block or below the last one, a drop lands at that end. Between blocks there is none. */
function findListEnd(handle: HTMLElement, clientY: number): DropPoint | null {
  const rows = handle.closest('[data-block-id]')?.parentElement?.querySelectorAll<HTMLElement>('[data-block-id]');
  const first = rows?.[0];
  const last = rows?.[rows.length - 1];
  if (first?.dataset.blockId && clientY < first.getBoundingClientRect().top) {
    return { overId: first.dataset.blockId, position: 'before' };
  }
  if (last?.dataset.blockId && clientY >= last.getBoundingClientRect().bottom) {
    return { overId: last.dataset.blockId, position: 'after' };
  }
  return null;
}

/**
 * True when the pointer is well to the side of the blocks, where a drop does
 * nothing. When there is less than 48 px to the right of the list, the last
 * 24 px at the right edge of the window cancel instead, even over a row.
 */
function isBesideList(handle: HTMLElement, clientX: number, hasRow: boolean): boolean {
  const list = handle.closest('[data-block-id]')?.parentElement;
  if (!list) {
    return false;
  }
  const { left, right } = list.getBoundingClientRect();
  if (
    window.innerWidth - right < SIDE_MARGIN_PX &&
    clientX >= window.innerWidth - RIGHT_EDGE_CANCEL_PX
  ) {
    return true;
  }
  if (hasRow) {
    return false;
  }
  return clientX < left - SIDE_MARGIN_PX || clientX > right + SIDE_MARGIN_PX;
}

function computeScrollDelta(clientY: number): number {
  const viewportHeight = window.innerHeight;
  if (viewportHeight <= 0) {
    return 0;
  }
  const topEdge = visibleTop() + SCROLL_EDGE_PX;
  if (clientY < topEdge) {
    const ratio = Math.min(1, Math.max(0, (topEdge - clientY) / SCROLL_EDGE_PX));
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

/** Whether the page can't scroll further in the direction of `deltaY`. scrollY can be a fraction short at the bottom. */
function isAtPageEnd(deltaY: number): boolean {
  if (deltaY < 0) return window.scrollY <= 0;
  const { scrollHeight, clientHeight } = document.documentElement;
  return window.scrollY + clientHeight >= scrollHeight - 1;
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
      const y = toVisibleY(lastClientY);
      const row = findDropTarget(lastClientX, y);
      if (isBesideList(handle, lastClientX, row !== null)) {
        // Over the dragged block itself there is no target, so this clears the last one.
        dragRef.current.dragOver(blockIdRef.current, 'before');
        return;
      }
      const target = row ?? findListEnd(handle, y);
      if (target) {
        dragRef.current.dragOver(target.overId, target.position);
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
      // At the end of the page, wait for the next pointer move.
      session.rafId = isAtPageEnd(deltaY) ? null : window.requestAnimationFrame(stepAutoScroll);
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

    // The text keeps focus during a drag, but nothing else may change the document meanwhile.
    const onEdit = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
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
    window.addEventListener('beforeinput', onEdit, true);
    window.addEventListener('paste', onEdit, true);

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
        window.removeEventListener('beforeinput', onEdit, true);
        window.removeEventListener('paste', onEdit, true);
      },
    };

    dragRef.current.startDrag(blockIdRef.current);
  }, []);

  return { onPointerDown };
}
