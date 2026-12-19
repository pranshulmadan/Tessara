import type { BlockController } from '../../editor/contracts';
import { BulletedBlock } from './BulletedBlock';
import { HeadingBlock } from './HeadingBlock';
import { ParagraphBlock } from './ParagraphBlock';
import { TodoBlock } from './TodoBlock';

export interface BlockRendererProps {
  readonly controller: BlockController;
}

export function BlockRenderer({ controller }: BlockRendererProps) {
  const { block } = controller;
  switch (block.type) {
    case 'paragraph':
      return <ParagraphBlock controller={controller} />;
    case 'heading':
      return <HeadingBlock block={block} controller={controller} />;
    case 'todo':
      return <TodoBlock block={block} controller={controller} />;
    case 'bulleted':
      return <BulletedBlock controller={controller} />;
  }
}
