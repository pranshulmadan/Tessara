import type { BlockController } from '../../editor/contracts';
import { EditableText } from './EditableText';

export interface ParagraphBlockProps {
  readonly controller: BlockController;
}

export function ParagraphBlock({ controller }: ParagraphBlockProps) {
  return (
    <div className="w-full text-neutral-900 dark:text-neutral-100">
      <EditableText
        value={controller.block.text}
        caretRequest={controller.caretRequest}
        className="text-base leading-relaxed"
        onTextChange={(text, caret) => controller.onTextChange(text, caret)}
        onKeyDown={(event, caret) => controller.onKeyDown(event, caret)}
        onFocus={() => controller.onFocus()}
        onBlur={() => controller.onBlur()}
      />
    </div>
  );
}
