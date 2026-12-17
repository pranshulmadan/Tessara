import type { EditorHooks } from '../contracts';
import { EditorProvider } from './EditorProvider';
import { useBlock, useBlockDrag, useEditor, useSlashMenu } from './useMock';

export { EditorProvider, useBlock, useBlockDrag, useEditor, useSlashMenu };

export const mockEditor = {
  EditorProvider,
  useEditor,
  useBlock,
  useSlashMenu,
  useBlockDrag,
} satisfies EditorHooks;
