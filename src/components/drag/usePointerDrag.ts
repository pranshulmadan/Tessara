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
const MAX_STILL_FRAMES = 10;

interface ActiveDragSession {
  pointerId: number | null;
  captureElement: HTMLElement | null;
  prevUserSelect: string;
  prevCursor: string;
  lastClientX: number;
  lastClientY: number;
  /** visualViewport.offsetTop when lastClientY was measured. */
  lastOffsetTop: number;
  /** visualViewport.offsetTop at the last attempt to shift the view, and how many in a row had no effect. */
  shiftedFrom: number | null;
  stillFrames: number;
  rafId: number | null;
  cleanupListeners: () => void;
}

interface DropPoint {
  readonly overId: BlockId;
  readonly position: DropPosition;
}

/** Rows scroll behind the header, so they are visible from here down. A whole pixel, as hit tests may round down. */
function visibleTop(): number {
  const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
  return Math.ceil(Math.max(headerBottom, window.visualViewport?.offsetTop ?? 0));
}

/** Where the visible part of the page ends: at the top of an on-screen keyboard, or at the bottom of the window. */
function visibleBottom(): number {
  const viewport = window.visualViewport;
  return Math.floor(viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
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
  return Math.max(visibleTop(), Math.min(clientY, visibleBottom() - 1));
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
  // Without the scrollbar, which innerWidth includes.
  const pageWidth = document.documentElement.clientWidth || window.innerWidth;
  if (pageWidth - right < SIDE_MARGIN_PX && clientX >= pageWidth - RIGHT_EDGE_CANCEL_PX) {
    return true;
  }
  if (hasRow) {
    return false;
  }
  return clientX < left - SIDE_MARGIN_PX || clientX > right + SIDE_MARGIN_PX;
}

function computeScrollDelta(clientY: number): number {
  const bottom = visibleBottom();
  let top = visibleTop();
  if (bottom <= top) {
    // Zoomed in on the header.
    top = window.visualViewport?.offsetTop ?? 0;
  }
  if (bottom <= top) {
    return 0;
  }
  // When little is visible, a third in the middle still doesn't scroll.
  const edge = Math.min(SCROLL_EDGE_PX, (bottom - top) / 3);
  if (clientY < top + edge) {
    const ratio = Math.min(1, (top + edge - clientY) / edge);
    return -Math.max(1, Math.round(ratio * MAX_SCROLL_STEP_PX));
  }
  if (clientY > bottom - edge) {
    const ratio = Math.min(1, (clientY - (bottom - edge)) / edge);
    return Math.max(1, Math.round(ratio * MAX_SCROLL_STEP_PX));
  }
  return 0;
}

/** The pointer's position now: it rests on the screen while the page shifts under it. */
function currentClientY(session: ActiveDragSession): number {
  return session.lastClientY + (window.visualViewport?.offsetTop ?? 0) - session.lastOffsetTop;
}

/**
 * Whether part of the window is hidden in the direction of `deltaY`, behind an
 * on-screen keyboard or by zooming in. Scrolling the page can't show that.
 */
function canShiftView(deltaY: number): boolean {
  const viewport = window.visualViewport;
  if (!viewport) return false;
  return deltaY < 0
    ? viewport.offsetTop >= 1
    : viewport.offsetTop + viewport.height <= document.documentElement.clientHeight - 1;
}

/** Shifts the visible part of the window. Browsers only do that to show an element, so this uses a tiny one. */
function shiftView(deltaY: number): void {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const top = deltaY < 0 ? viewport.offsetTop + deltaY : viewport.offsetTop + viewport.height + deltaY - 1;
  const probe = document.createElement('div');
  probe.style.cssText = `position:fixed;top:${top}px;left:${viewport.offsetLeft + 1}px;width:1px;height:1px`;
  document.body.append(probe);
  probe.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  probe.remove();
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

    const updateTarget = (session: ActiveDragSession) => {
      const { lastClientX } = session;
      const y = toVisibleY(currentClientY(session));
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
      const deltaY = computeScrollDelta(currentClientY(session));
      if (deltaY === 0) {
        session.rafId = null;
        return;
      }
      if (isAtPageEnd(deltaY) && canShiftView(deltaY)) {
        // Some browsers may shift it only after this frame, or not at all.
        const offsetTop = window.visualViewport?.offsetTop ?? 0;
        session.stillFrames = offsetTop === session.shiftedFrom ? session.stillFrames + 1 : 0;
        session.shiftedFrom = offsetTop;
        shiftView(deltaY);
      } else {
        window.scrollBy(0, deltaY);
      }
      updateTarget(session);
      // At the end of the page, wait for the next pointer move.
      const canContinue =
        !isAtPageEnd(deltaY) || (canShiftView(deltaY) && session.stillFrames < MAX_STILL_FRAMES);
      session.rafId = canContinue ? window.requestAnimationFrame(stepAutoScroll) : null;
    };

    const syncAutoScroll = (session: ActiveDragSession) => {
      const deltaY = computeScrollDelta(currentClientY(session));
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
      session.lastOffsetTop = window.visualViewport?.offsetTop ?? 0;
      session.shiftedFrom = null;
      session.stillFrames = 0;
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
      lastOffsetTop: window.visualViewport?.offsetTop ?? 0,
      shiftedFrom: null,
      stillFrames: 0,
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
