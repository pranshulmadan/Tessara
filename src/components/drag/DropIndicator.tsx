import type { DropPosition } from '../../editor/contracts';

export interface DropIndicatorProps {
  readonly position: DropPosition;
}

/** Horizontal insertion line showing where a dragged block will land. */
export function DropIndicator({ position }: DropIndicatorProps) {
  const edgeClass = position === 'before' ? '-top-[3px]' : '-bottom-[3px]';

  return (
    <div
      aria-hidden="true"
      data-testid="drop-indicator"
      data-drop-position={position}
      className={`pointer-events-none absolute inset-x-0 z-10 flex items-center ${edgeClass}`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
      <span className="h-0.5 flex-1 rounded-full bg-accent" />
    </div>
  );
}
