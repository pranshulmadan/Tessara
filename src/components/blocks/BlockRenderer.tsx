import type { ReactNode } from 'react';
import type { BlockController } from '../../editor/contracts';
import type { HeadingLevel } from '../../model/types';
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

const TEXT_COLOR_CLASS = 'text-neutral-900 dark:text-neutral-100';

function getBlockLabel(block: BlockController['block']): string {
  switch (block.type) {
    case 'paragraph':
      return 'Text';
    case 'heading':
      return `Heading ${block.level}`;
    case 'todo':
      return 'To-do';
    case 'bulleted':
      return 'Bulleted list item';
  }
}

/** What sits before the text: a to-do's checkbox or a bullet. */
function renderMarker(controller: BlockController): ReactNode {
  const { block } = controller;
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return null;
    case 'todo':
      return (
        // Wider than the box, so it is easy to tap.
        <label className="-mx-1 flex h-[1.625rem] shrink-0 cursor-pointer items-center px-1">
          <input
            type="checkbox"
            checked={block.checked}
            onChange={() => controller.toggleChecked()}
            aria-label={block.text.trim() ? `Toggle to-do: ${block.text}` : 'Toggle to-do'}
            className="h-4 w-4 cursor-pointer rounded border-neutral-300 accent-neutral-800 dark:border-neutral-600 dark:accent-neutral-200"
          />
        </label>
      );
    case 'bulleted':
      return (
        <span
          aria-hidden="true"
          className="flex h-[1.625rem] w-4 shrink-0 select-none items-center justify-center text-neutral-500 dark:text-neutral-400"
        >
          •
        </span>
      );
  }
}

export interface BlockRendererProps {
  readonly controller: BlockController;
}

/**
 * Renders every block type with the same elements around one EditableText, so
 * it stays mounted, with its focus and selection, when the type changes.
 */
export function BlockRenderer({ controller }: BlockRendererProps) {
  const { block } = controller;
  const heading = block.type === 'heading' ? block : null;
  const isBulleted = block.type === 'bulleted';
  const colorClass =
    block.type === 'todo' && block.checked
      ? 'text-ink-muted line-through'
      : heading
        ? HEADING_COLOR_CLASSES[heading.level]
        : TEXT_COLOR_CLASS;

  return (
    <div
      role={isBulleted ? 'list' : undefined}
      className="flex w-full items-start gap-2.5"
    >
      {renderMarker(controller)}
      <div
        role={heading ? 'heading' : isBulleted ? 'listitem' : undefined}
        aria-level={heading?.level}
        className={`w-full min-w-0 ${colorClass}`}
      >
        <EditableText
          value={block.text}
          caretRequest={controller.caretRequest}
          label={getBlockLabel(block)}
          {...(heading && { placeholder: `Heading ${heading.level}` })}
          className={heading ? HEADING_CLASSES[heading.level] : 'text-base leading-relaxed'}
          onTextChange={(text, caret, source) => controller.onTextChange(text, caret, source)}
          onKeyDown={(event, caret) => controller.onKeyDown(event, caret)}
          onFocus={() => controller.onFocus()}
          onBlur={() => controller.onBlur()}
        />
      </div>
    </div>
  );
}
