import type { EditorHooks } from '../contracts';
import { EditorProvider } from './EditorProvider';
import { useBlock, useBlockDrag, useEditor, useSlashMenu } from './hooks';

export { EditorProvider, useBlock, useBlockDrag, useEditor, useSlashMenu };
export type { EditorProviderProps } from './EditorProvider';

export const realEditor = {
  EditorProvider,
  useEditor,
  useBlock,
  useSlashMenu,
  useBlockDrag,
} satisfies EditorHooks;
