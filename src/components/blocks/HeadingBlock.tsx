import type { BlockController } from '../../editor/contracts';
import type { HeadingBlock as HeadingBlockModel, HeadingLevel } from '../../model/types';
import { EditableText } from './EditableText';

const HEADING_CLASSES: Record<HeadingLevel, string> = {
  1: 'text-3xl font-bold tracking-tight leading-tight',
  2: 'text-2xl font-semibold tracking-tight leading-snug',
  3: 'text-xl font-semibold leading-snug',
};

const HEADING_COLOR_CLASSES: Record<HeadingLevel, string> = {
  1: 'text-neutral-950 dark:text-neutral-50',
  2: 'text-neutral-950 dark:text-neutral-50',
  3: 'text-neutral-900 dark:text-neutral-100',
};

export interface HeadingBlockProps {
  readonly block: HeadingBlockModel;
  readonly controller: BlockController;
}

export function HeadingBlock({ block, controller }: HeadingBlockProps) {
  return (
    <div
      role="heading"
      aria-level={block.level}
      className={`w-full ${HEADING_COLOR_CLASSES[block.level]}`}
    >
      <EditableText
        value={block.text}
        caretRequest={controller.caretRequest}
        placeholder={`Heading ${block.level}`}
        className={HEADING_CLASSES[block.level]}
        onTextChange={(text, caret) => controller.onTextChange(text, caret)}
        onKeyDown={(event, caret) => controller.onKeyDown(event, caret)}
        onFocus={() => controller.onFocus()}
        onBlur={() => controller.onBlur()}
      />
    </div>
  );
}
