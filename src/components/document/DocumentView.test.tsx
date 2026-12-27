import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorProvider } from '../../editor/mock';
import type { Block, BlockId } from '../../model/types';
import { BlockRenderer } from '../blocks/BlockRenderer';
import DocumentView from './DocumentView';

// Components read hooks from editor/hooks; back them with the in-memory mock.
vi.mock('../../editor/hooks', () => import('../../editor/mock'));

afterEach(cleanup);

function makeController(block: Block, overrides?: { toggleChecked?: () => void }) {
  return {
    block,
    index: 0,
    caretRequest: null,
    onTextChange: vi.fn(),
    onKeyDown: vi.fn(),
    onFocus: vi.fn(),
    onBlur: vi.fn(),
    toggleChecked: overrides?.toggleChecked ?? vi.fn(),
  };
}

describe('Block renderers', () => {
  it('renders paragraph, heading levels 1-3, todo, and bulleted blocks', () => {
    const toggleChecked = vi.fn();
    render(
      <div>
        <BlockRenderer
          controller={makeController({ id: 'p1', type: 'paragraph', text: 'Body text' })}
        />
        <BlockRenderer
          controller={makeController({ id: 'h1', type: 'heading', level: 1, text: 'Title 1' })}
        />
        <BlockRenderer
          controller={makeController({ id: 'h2', type: 'heading', level: 2, text: 'Title 2' })}
        />
        <BlockRenderer
          controller={makeController({ id: 'h3', type: 'heading', level: 3, text: 'Title 3' })}
        />
        <BlockRenderer
          controller={makeController(
            { id: 't1', type: 'todo', checked: true, text: 'Done task' },
            { toggleChecked },
          )}
        />
        <BlockRenderer
          controller={makeController({ id: 'b1', type: 'bulleted', text: 'List item' })}
        />
      </div>,
    );

    expect(screen.getByText('Body text')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Title 1');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Title 2');
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Title 3');
    expect(screen.getByText('•')).toBeInTheDocument();
    expect(screen.getByText('List item')).toBeInTheDocument();

    const checkbox = screen.getByRole('checkbox');
    expect(checkbox).toBeChecked();
    fireEvent.click(checkbox.closest('label')!);
    expect(toggleChecked).toHaveBeenCalledTimes(1);
  });

  it('shows heading-specific placeholder when focused and empty', () => {
    render(
      <BlockRenderer
        controller={makeController({ id: 'h2', type: 'heading', level: 2, text: '' })}
      />,
    );

    const textbox = screen.getByRole('textbox');
    expect(screen.queryByText('Heading 2')).not.toBeInTheDocument();
    fireEvent.focus(textbox);
    expect(screen.getByText('Heading 2')).toBeInTheDocument();
  });
});

describe('DocumentView', () => {
  it('renders mock blocks with data-block-id, toggles checkboxes, and calls focusEnd on empty space click', () => {
    const { container } = render(
      <EditorProvider>
        <DocumentView />
      </EditorProvider>,
    );

    const rows = container.querySelectorAll<HTMLElement>('[data-block-id]');
    expect(rows).toHaveLength(5);
    const ids: BlockId[] = Array.from(rows).map((row) => row.dataset.blockId ?? '');
    expect(ids).toEqual(['b1', 'b2', 'b3', 'b4', 'b5']);

    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes[0]).not.toBeChecked();
    expect(checkboxes[1]).toBeChecked();

    fireEvent.click(checkboxes[0]!);
    expect(checkboxes[0]).toBeChecked();

    fireEvent.click(screen.getByTestId('document-empty-space'));
    expect(container.querySelectorAll('[data-block-id]')).toHaveLength(6);
  });
});
