/**
 * SHARED CONTRACT: the interface between the editor logic (src/editor)
 * and the UI (src/components).
 *
 * Components get everything they need from these hooks, imported only from
 * src/editor/hooks.ts. They never import yjs, src/model internals or
 * src/sync. All editing behavior (keys, slash menu navigation, drag
 * reordering, undo) is decided here; components render state and report
 * events.
 *
 * Do not change this file without an entry in docs/DECISIONS.md.
 */
import type { KeyboardEvent, ReactNode } from 'react';
import type { Block, BlockId } from '../model/types';
import type { SyncStatus } from '../sync/types';

/**
 * What a block component reports about the caret. Offsets count UTF-16 code
 * units of block.text (the same as JavaScript string indexes).
 */
export interface CaretInfo {
  /** Start of the selection (the caret position when collapsed). */
  readonly offset: number;
  /** Selection length; 0 when the selection is collapsed. */
  readonly selectionLength: number;
  /** True when the caret is on the first visual line of the block. */
  readonly onFirstLine: boolean;
  /** True when the caret is on the last visual line of the block. */
  readonly onLastLine: boolean;
}

/**
 * A request from the editor to focus a block and place the caret at
 * `offset`. `seq` increases with every request, so a repeated offset is
 * still a new request. Components apply each new seq once.
 */
export interface CaretRequest {
  readonly offset: number;
  readonly seq: number;
}

/** Document-level state and actions. */
export interface EditorApi {
  /** Block ids in document order. */
  readonly blockIds: readonly BlockId[];
  readonly syncStatus: SyncStatus;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  undo(): void;
  redo(): void;
  /**
   * Put the caret at the end of the document, appending an empty paragraph
   * first unless the last block already is one. For clicks on the empty
   * area below the blocks.
   */
  focusEnd(): void;
}

/**
 * How text was changed. Fast typing is undone together; a paste is always
 * undone on its own. 'deleteForward' is typing that removed text after the caret.
 */
export type TextSource = 'typing' | 'paste' | 'deleteForward';

/** State and event handlers for one block. */
export interface BlockController {
  readonly block: Block;
  /** 0-based position in the document. */
  readonly index: number;
  /** Latest caret request for this block, or null. See CaretRequest. */
  readonly caretRequest: CaretRequest | null;
  /** Call after every input event with the block's full plain text and caret. `source` defaults to typing. */
  onTextChange(text: string, caret: CaretInfo, source?: TextSource): void;
  /**
   * Call on every keydown inside the block. The editor calls
   * event.preventDefault() for keys it handles (Enter, Backspace at start,
   * arrows across blocks, undo/redo, slash menu keys, block move keys).
   */
  onKeyDown(event: KeyboardEvent<HTMLElement>, caret: CaretInfo): void;
  onFocus(): void;
  onBlur(): void;
  /** Toggle a to-do's checkbox. Does nothing for other block types. */
  toggleChecked(): void;
}

export type SlashCommandId =
  | 'paragraph'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'todo'
  | 'bulleted';

export interface SlashCommandItem {
  readonly id: SlashCommandId;
  /** e.g. "Heading 1". */
  readonly label: string;
  /** e.g. "Big section heading". */
  readonly description: string;
}

/**
 * Slash menu state. The editor opens and filters it from typed text and
 * handles ArrowUp/ArrowDown/Enter/Escape through BlockController.onKeyDown,
 * so the menu component only renders and handles the mouse.
 */
export interface SlashMenuState {
  readonly open: boolean;
  /** Block the menu belongs to; render the menu below that block. */
  readonly blockId: BlockId | null;
  /** Text typed after "/". */
  readonly query: string;
  /** Matching commands, best match first. Empty when nothing matches. */
  readonly items: readonly SlashCommandItem[];
  /** Highlighted item index into `items`. */
  readonly activeIndex: number;
  setActiveIndex(index: number): void;
  /** Apply items[index] to the block and close the menu. */
  select(index: number): void;
  close(): void;
}

export type DropPosition = 'before' | 'after';

/**
 * Drag-to-reorder state. Components map pointer events to these calls; the
 * editor decides where the block may land and performs the move as one
 * undo step.
 */
export interface DragController {
  /** Block being dragged, or null. */
  readonly draggingId: BlockId | null;
  /**
   * Where the block would land: draw an indicator before or after this
   * block. null when there is no valid target (e.g. over its own position).
   */
  readonly dropTarget: { readonly blockId: BlockId; readonly position: DropPosition } | null;
  startDrag(id: BlockId): void;
  /** Call while the pointer is over a block, with the half it is over. */
  dragOver(overId: BlockId, position: DropPosition): void;
  /** Move the block to the current dropTarget and end the drag. */
  drop(): void;
  /** End the drag without moving anything. */
  cancel(): void;
}

/**
 * What src/editor/hooks.ts exports, implemented in src/editor/real/. The mock
 * in src/editor/mock/ implements it too, for component tests.
 */
export interface EditorHooks {
  /** Wraps the app and gives the hooks their editor store. createEditorSession() owns the document and sync. */
  EditorProvider(props: { readonly children?: ReactNode }): ReactNode;
  useEditor(): EditorApi;
  useBlock(id: BlockId): BlockController;
  useSlashMenu(): SlashMenuState;
  useBlockDrag(): DragController;
}
