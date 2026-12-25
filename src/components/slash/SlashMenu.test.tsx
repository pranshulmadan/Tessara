import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlashCommandItem, SlashMenuState } from '../../editor/contracts';
import SlashMenu from './SlashMenu';

const SAMPLE_ITEMS: readonly SlashCommandItem[] = [
  { id: 'paragraph', label: 'Text', description: 'Plain paragraph' },
  { id: 'heading1', label: 'Heading 1', description: 'Big section heading' },
  { id: 'todo', label: 'To-do', description: 'Track a task with a checkbox' },
];

function makeSlashState(overrides?: Partial<SlashMenuState>): SlashMenuState {
  return {
    open: true,
    blockId: 'b1',
    query: '',
    items: SAMPLE_ITEMS,
    activeIndex: 0,
    setActiveIndex: vi.fn(),
    select: vi.fn(),
    close: vi.fn(),
    ...overrides,
  };
}

function makeRect(rect: Partial<DOMRect> & { top: number; left: number; width: number; height: number }): DOMRect {
  const right = rect.right ?? rect.left + rect.width;
  const bottom = rect.bottom ?? rect.top + rect.height;
  return {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
    right,
    bottom,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  };
}

describe('SlashMenu', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders nothing when closed or missing blockId', () => {
    const { rerender } = render(<SlashMenu state={makeSlashState({ open: false })} />);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    rerender(<SlashMenu state={makeSlashState({ blockId: null })} />);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('renders accessible options with icon, label, description, and active state', () => {
    render(
      <div>
        <div data-block-id="b1" />
        <SlashMenu state={makeSlashState({ activeIndex: 1 })} />
      </div>,
    );

    const listbox = screen.getByRole('listbox', { name: 'Slash commands' });
    expect(listbox).toBeInTheDocument();

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveAttribute('aria-selected', 'false');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[2]).toHaveAttribute('aria-selected', 'false');

    for (const item of SAMPLE_ITEMS) {
      expect(screen.getByText(item.label)).toBeInTheDocument();
      expect(screen.getByText(item.description)).toBeInTheDocument();
    }

    for (const option of options) {
      expect(option.querySelector('svg')).not.toBeNull();
    }
  });

  it('shows "No results" when items is empty', () => {
    render(
      <div>
        <div data-block-id="b1" />
        <SlashMenu state={makeSlashState({ items: [], query: 'zzz' })} />
      </div>,
    );

    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getByText('No results')).toBeInTheDocument();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('positions below the anchored block when there is room', () => {
    const anchor = document.createElement('div');
    anchor.setAttribute('data-block-id', 'b1');
    anchor.getBoundingClientRect = () => makeRect({ top: 100, left: 120, width: 600, height: 32 });
    document.body.appendChild(anchor);

    render(<SlashMenu state={makeSlashState()} />);

    const listbox = screen.getByRole('listbox');
    expect(listbox).toHaveAttribute('data-placement', 'below');
    expect(listbox.style.top).toBe('138px');
    expect(listbox.style.left).toBe('120px');

    anchor.remove();
  });

  it('flips above the block when there is no room below and clamps inside viewport', () => {
    const anchor = document.createElement('div');
    anchor.setAttribute('data-block-id', 'b1');
    anchor.getBoundingClientRect = () => makeRect({ top: 680, left: 950, width: 300, height: 32 });
    document.body.appendChild(anchor);

    render(<SlashMenu state={makeSlashState()} />);

    const listbox = screen.getByRole('listbox');
    expect(listbox).toHaveAttribute('data-placement', 'above');
    // Default fallback height is 240px: 680 - 6 - 240 = 434px
    expect(listbox.style.top).toBe('434px');
    // Default fallback width is 288px: clamped to 1024 - 288 - 8 = 728px
    expect(listbox.style.left).toBe('728px');

    anchor.remove();
  });

  it('repositions on scroll and resize', () => {
    let anchorTop = 100;
    const anchor = document.createElement('div');
    anchor.setAttribute('data-block-id', 'b1');
    anchor.getBoundingClientRect = () =>
      makeRect({ top: anchorTop, left: 80, width: 500, height: 30 });
    document.body.appendChild(anchor);

    render(<SlashMenu state={makeSlashState()} />);

    const listbox = screen.getByRole('listbox');
    expect(listbox.style.top).toBe('136px');
    expect(listbox).toHaveAttribute('data-placement', 'below');

    anchorTop = 700;
    fireEvent.scroll(window);
    expect(listbox).toHaveAttribute('data-placement', 'above');
    expect(listbox.style.top).toBe('454px');

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1200 });
    fireEvent.resize(window);
    expect(listbox).toHaveAttribute('data-placement', 'below');
    expect(listbox.style.top).toBe('736px');

    anchor.remove();
  });

  it('follows its block when the blocks above change height', () => {
    const observed: Element[] = [];
    let notify: (() => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe(el: Element) {
          observed.push(el);
        }
        disconnect = disconnect;
      },
    );
    const page = (open: boolean) => (
      <>
        <div data-testid="list">
          <div data-block-id="b1">Block</div>
        </div>
        <SlashMenu state={makeSlashState({ open })} />
      </>
    );
    const { rerender } = render(page(true));
    expect(observed).toEqual([screen.getByTestId('list')]);
    const anchor = document.querySelector<HTMLElement>('[data-block-id="b1"]')!;
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(makeRect({ top: 300, left: 50, width: 500, height: 24 }));
    notify?.();
    expect(screen.getByRole('listbox').style.top).toBe('330px');
    rerender(page(false));
    expect(disconnect).toHaveBeenCalled();
  });

  it('keeps focus in the block when its empty area is pressed', () => {
    const page = (items: SlashMenuState['items']) => (
      <>
        <div data-block-id="b1" />
        <SlashMenu state={makeSlashState({ items })} />
      </>
    );
    const { rerender } = render(page([]));
    expect(fireEvent.mouseDown(screen.getByText('No results'))).toBe(false);
    rerender(page(SAMPLE_ITEMS));
    expect(fireEvent.mouseDown(screen.getByRole('listbox'))).toBe(false);
  });

  it('sets active index on hover, prevents blur on mousedown, and selects on click', () => {
    const setActiveIndex = vi.fn();
    const select = vi.fn();
    const close = vi.fn();

    render(
      <div>
        <div data-block-id="b1" />
        <SlashMenu state={makeSlashState({ activeIndex: 0, setActiveIndex, select, close })} />
      </div>,
    );

    const options = screen.getAllByRole('option');

    fireEvent.mouseEnter(options[2]!);
    expect(setActiveIndex).toHaveBeenCalledWith(2);

    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    options[1]!.dispatchEvent(mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);
    expect(close).not.toHaveBeenCalled();

    fireEvent.click(options[1]!);
    expect(select).toHaveBeenCalledWith(1);
  });

  it('keeps the highlighted command in view when the window shrinks', () => {
    const scrollIntoView = vi.fn();
    render(
      <div>
        <div data-block-id="b1" />
        <SlashMenu state={makeSlashState({ activeIndex: 1 })} />
      </div>,
    );
    const active = screen.getByRole('option', { selected: true });
    active.scrollIntoView = scrollIntoView;

    // Scrolling the menu by hand must not pull it back.
    fireEvent.scroll(screen.getByRole('listbox'));
    expect(scrollIntoView).not.toHaveBeenCalled();
    fireEvent.resize(window);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('is never taller than the window, so its last items can be scrolled to', () => {
    render(
      <div>
        <div data-block-id="b1" />
        <SlashMenu state={makeSlashState()} />
      </div>,
    );
    expect(screen.getByRole('listbox')).toHaveClass('max-h-[min(20rem,calc(100dvh-16px))]', 'overflow-y-auto');
  });

  it('closes when clicking outside the menu', () => {
    const close = vi.fn();

    render(
      <div>
        <div data-block-id="b1" />
        <div data-testid="outside">Outside</div>
        <SlashMenu state={makeSlashState({ close })} />
      </div>,
    );

    fireEvent.mouseDown(screen.getByTestId('outside'));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('scrolls the active option into view', () => {
    const scrollIntoView = vi.fn();
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView',
    );
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });

    try {
      const { rerender } = render(
        <div>
          <div data-block-id="b1" />
          <SlashMenu state={makeSlashState({ activeIndex: 0 })} />
        </div>,
      );

      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
      scrollIntoView.mockClear();

      rerender(
        <div>
          <div data-block-id="b1" />
          <SlashMenu state={makeSlashState({ activeIndex: 2 })} />
        </div>,
      );

      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalDescriptor);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      }
    }
  });
});
