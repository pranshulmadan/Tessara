import { useBlock, useBlockDrag } from '../../editor/hooks';
import type { BlockId } from '../../model/types';
import { BlockRenderer } from '../blocks/BlockRenderer';
import { DragHandle } from '../drag/DragHandle';
import { DropIndicator } from '../drag/DropIndicator';

export interface BlockRowProps {
  readonly id: BlockId;
}

export function BlockRow({ id }: BlockRowProps) {
  const controller = useBlock(id);
  const drag = useBlockDrag();

  const isDragging = drag.draggingId === id;
  const isAnyDragging = drag.draggingId !== null;
  const dropPosition =
    drag.dropTarget?.blockId === id ? drag.dropTarget.position : null;

  return (
    <div
      data-block-id={id}
      className={`group relative -mx-1.5 flex items-start gap-2 rounded-md px-1.5 py-1 transition-[background-color,opacity] ${
        isAnyDragging ? '' : 'hover:bg-block-hover focus-within:bg-block-hover'
      } ${isDragging ? 'opacity-40' : ''}`}
    >
      {dropPosition !== null && <DropIndicator position={dropPosition} />}
      <DragHandle blockId={id} drag={drag} />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <BlockRenderer controller={controller} />
      </div>
    </div>
  );
}
