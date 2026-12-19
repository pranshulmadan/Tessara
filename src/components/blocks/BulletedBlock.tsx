import type { BlockController } from '../../editor/contracts';
import { EditableText } from './EditableText';

export interface BulletedBlockProps {
  readonly controller: BlockController;
}

export function BulletedBlock({ controller }: BulletedBlockProps) {
  return (
    <div className="flex w-full items-start gap-2.5">
      <span
        aria-hidden="true"
        className="flex h-[1.625rem] w-4 shrink-0 select-none items-center justify-center text-neutral-500 dark:text-neutral-400"
      >
        •
      </span>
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
    </div>
  );
}
