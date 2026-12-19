import type { BlockController } from '../../editor/contracts';
import type { TodoBlock as TodoBlockModel } from '../../model/types';
import { EditableText } from './EditableText';

export interface TodoBlockProps {
  readonly block: TodoBlockModel;
  readonly controller: BlockController;
}

export function TodoBlock({ block, controller }: TodoBlockProps) {
  return (
    <div className="flex w-full items-start gap-2.5">
      <div className="flex h-[1.625rem] shrink-0 items-center">
        <input
          type="checkbox"
          checked={block.checked}
          onChange={() => controller.toggleChecked()}
          aria-label="Toggle to-do"
          className="h-4 w-4 cursor-pointer rounded border-neutral-300 accent-neutral-800 dark:border-neutral-600 dark:accent-neutral-200"
        />
      </div>
      <div
        className={`w-full ${
          block.checked
            ? 'text-neutral-400 line-through dark:text-neutral-500'
            : 'text-neutral-900 dark:text-neutral-100'
        }`}
      >
        <EditableText
          value={block.text}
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
