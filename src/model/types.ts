/**
 * SHARED CONTRACT: block data types.
 *
 * Used by src/model, src/editor and src/components.
 * Do not change this file without an entry in docs/DECISIONS.md.
 */

export type BlockId = string;

export type BlockType = 'paragraph' | 'heading' | 'todo' | 'bulleted';

export type HeadingLevel = 1 | 2 | 3;

interface BlockBase {
  readonly id: BlockId;
  /** Plain text content. May contain '\n' (soft line break, Shift+Enter). */
  readonly text: string;
}

export interface ParagraphBlock extends BlockBase {
  readonly type: 'paragraph';
}

export interface HeadingBlock extends BlockBase {
  readonly type: 'heading';
  readonly level: HeadingLevel;
}

export interface TodoBlock extends BlockBase {
  readonly type: 'todo';
  readonly checked: boolean;
}

export interface BulletedBlock extends BlockBase {
  readonly type: 'bulleted';
}

/** A read-only snapshot of one block. Documents are a flat, ordered list of blocks. */
export type Block = ParagraphBlock | HeadingBlock | TodoBlock | BulletedBlock;

/** A block's type plus its type-specific settings, without id or text. Used when converting a block. */
export type BlockKind =
  | { readonly type: 'paragraph' }
  | { readonly type: 'heading'; readonly level: HeadingLevel }
  | { readonly type: 'todo' }
  | { readonly type: 'bulleted' };
