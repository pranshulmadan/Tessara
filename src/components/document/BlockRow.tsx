import { useBlock } from '../../editor/hooks';
import type { BlockId } from '../../model/types';
import { BlockRenderer } from '../blocks/BlockRenderer';

export interface BlockRowProps {
  readonly id: BlockId;
}

export function BlockRow({ id }: BlockRowProps) {
  const controller = useBlock(id);

  return (
    <div
      data-block-id={id}
      className="group relative flex items-start gap-2 rounded-md py-1 transition-colors"
    >
      <div className="w-6 shrink-0 select-none" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <BlockRenderer controller={controller} />
      </div>
    </div>
  );
}
