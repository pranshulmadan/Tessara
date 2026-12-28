import type { DragController } from '../../editor/contracts';
import type { BlockId } from '../../model/types';
import { usePointerDrag } from './usePointerDrag';

export interface DragHandleProps {
  readonly blockId: BlockId;
  readonly drag: DragController;
}

function GripDotsIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 16 16"
      width={14}
      height={14}
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="5.5" cy="3.5" r="1.15" />
      <circle cx="10.5" cy="3.5" r="1.15" />
      <circle cx="5.5" cy="8" r="1.15" />
      <circle cx="10.5" cy="8" r="1.15" />
      <circle cx="5.5" cy="12.5" r="1.15" />
      <circle cx="10.5" cy="12.5" r="1.15" />
    </svg>
  );
}

/**
 * Six-dot gutter button that initiates pointer-based block reordering. It is
 * outside the Tab order because only a pointer can use it: with the keyboard,
 * Alt+Shift+ArrowUp/ArrowDown in the text moves the block.
 */
export function DragHandle({ blockId, drag }: DragHandleProps) {
  const { onPointerDown } = usePointerDrag(blockId, drag);
  const isDragging = drag.draggingId === blockId;
  const isAnyDragging = drag.draggingId !== null;

  const visibilityClass = isDragging
    ? 'opacity-100'
    : isAnyDragging
      ? 'pointer-events-none opacity-0'
      : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100';

  const cursorClass = isDragging
    ? 'cursor-grabbing'
    : 'cursor-grab active:cursor-grabbing';

  return (
    <button
      type="button"
      tabIndex={-1}
      onPointerDown={onPointerDown}
      aria-label="Drag to reorder block"
      title="Drag to move, or press Alt+Shift+Up or Down in the text"
      className={`flex h-[1.625rem] w-6 shrink-0 touch-none select-none items-center justify-center rounded text-ink-muted/70 transition-[opacity,color,background-color] hover:bg-surface-muted/80 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${visibilityClass} ${cursorClass}`}
    >
      <GripDotsIcon />
    </button>
  );
}
