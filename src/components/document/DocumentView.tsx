import type { BlockId } from '../../model/types';
import { useBlock, useEditor } from '../../editor/hooks';

function BlockRow({ id }: { readonly id: BlockId }) {
  const { block } = useBlock(id);
  const prefix =
    block.type === 'todo' ? (block.checked ? '[x] ' : '[ ] ') : block.type === 'bulleted' ? '- ' : '';
  return (
    <p data-block-id={id}>
      {prefix}
      {block.text}
    </p>
  );
}

export default function DocumentView() {
  const { blockIds } = useEditor();
  return (
    <main>
      {blockIds.map((id) => (
        <BlockRow key={id} id={id} />
      ))}
    </main>
  );
}
