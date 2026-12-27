import { useEditor } from '../../editor/hooks';
import SlashMenu from '../slash/SlashMenu';
import { BlockRow } from './BlockRow';
import { SelectionKeeper } from './SelectionKeeper';

export default function DocumentView() {
  const editor = useEditor();

  return (
    <main aria-label="Document" className="flex w-full flex-col">
      <div className="flex flex-col gap-1">
        <SelectionKeeper />
        {editor.blockIds.map((id) => (
          <BlockRow key={id} id={id} />
        ))}
      </div>
      <div
        className="min-h-40 flex-1 cursor-text"
        onClick={() => editor.focusEnd()}
        data-testid="document-empty-space"
      />
      <SlashMenu />
    </main>
  );
}
