import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlashCommandItem, SlashMenuState } from '../../editor/contracts';
import SlashMenu from './SlashMenu';

const SAMPLE_ITEMS: readonly SlashCommandItem[] = [
  { id: 'paragraph', label: 'Text', description: 'Plain paragraph' },
  { id: 'heading1', label: 'Heading 1', description: 'Big section heading' },
  { id: 'todo', label: 'To-do', description: 'Track a task with a checkbox' },
];

const SIX_ITEMS: readonly SlashCommandItem[] = [
  { id: 'paragraph', label: 'Text', description: '' },
  { id: 'heading1', label: 'Heading 1', description: '' },
  { id: 'heading2', label: 'Heading 2', description: '' },
  { id: 'heading3', label: 'Heading 3', description: '' },
  { id: 'todo', label: 'To-do', description: '' },
  { id: 'bulleted', label: 'Bulleted list', description: '' },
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

/** Gives the menu its sizes in a browser: options of 48 px, 2 px apart, 6 px of padding and a 1 px border. */
function mockMenuLayout() {
  const options = (el: Element) => [...el.querySelectorAll('[role="option"]')];
  const contentHeight = (el: Element) => options(el).length * 50 + 10;
  const shownHeight = (el: Element) => {
    const max = el instanceof HTMLElement ? parseFloat(el.style.maxHeight) : NaN;
    return Math.min(contentHeight(el) + 2, Number.isNaN(max) ? Infinity : max);
  };
  const isMenu = (el: Element) => el.getAttribute('role') === 'listbox';
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return isMenu(this) ? contentHeight(this) : 0;
  });
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return isMenu(this) ? shownHeight(this) - 2 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return isMenu(this) ? shownHeight(this) : 48;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    const menu = this.closest('[role="listbox"]');
    return menu ? 6 + options(menu).indexOf(this) * 50 : 0;
  });
}

/** Puts block b1 at `top`, 30 px high. `roomBelow` sizes the window to leave that much for the menu. */
function placeBlock(top: number, roomBelow?: number): HTMLElement {
  const block = document.querySelector<HTMLElement>('[data-block-id="b1"]') ?? document.createElement('div');
  block.dataset.blockId = 'b1';
  block.getBoundingClientRect = () => makeRect({ top, left: 20, width: 300, height: 30 });
  document.body.append(block);
  if (roomBelow !== undefined) {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: top + 44 + roomBelow });
  }
  return block;
}

describe('SlashMenu', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
    document.body.replaceChildren();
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

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByText('No results', { selector: ':not(.sr-only)' })).toBeInTheDocument();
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
    expect(fireEvent.mouseDown(screen.getByText('No results', { selector: ':not(.sr-only)' }))).toBe(false);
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

    fireEvent.mouseMove(options[2]!);
    expect(setActiveIndex).toHaveBeenCalledWith(2);

    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    options[1]!.dispatchEvent(mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);
    expect(close).not.toHaveBeenCalled();

    fireEvent.click(options[1]!);
    expect(select).toHaveBeenCalledWith(1);
  });

  it('scrolls to the highlighted command only when the menu gets shorter', () => {
    mockMenuLayout();
    placeBlock(0, 400);
    render(<SlashMenu state={makeSlashState({ items: SIX_ITEMS, activeIndex: 5 })} />);
    const listbox = screen.getByRole('listbox');

    placeBlock(0, 160);
    fireEvent.resize(window);
    expect(listbox.style.maxHeight).toBe('160px');
    expect(listbox.scrollTop).toBe(152);

    // Scrolling by hand, or a menu that grows or keeps its height, must not pull it back.
    listbox.scrollTop = 40;
    fireEvent.scroll(listbox);
    placeBlock(0, 200);
    fireEvent.resize(window);
    fireEvent.resize(window);
    expect(listbox.style.maxHeight).toBe('200px');
    expect(listbox.scrollTop).toBe(40);
  });

  it('gets its full height back when there is room again', () => {
    mockMenuLayout();
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 220 });
    const block = placeBlock(180);
    render(<SlashMenu state={makeSlashState({ items: SIX_ITEMS })} />);
    const listbox = screen.getByRole('listbox');
    expect(listbox.style.maxHeight).toBe('166px');
    expect(listbox.style.top).toBe('8px');

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
    block.getBoundingClientRect = () => makeRect({ top: 600, left: 20, width: 300, height: 30 });
    fireEvent.resize(window);
    // 600 - 6 - 312, the height of all six commands.
    expect(listbox.style.top).toBe('282px');
  });

  it('uses visualViewport bounds and events to stay above the on-screen keyboard', () => {
    const listeners = new Map<string, Set<EventListener>>();
    const vv = {
      width: 360,
      height: 400,
      offsetTop: 100,
      offsetLeft: 10,
      addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
        if (typeof fn !== 'function') return;
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
        if (typeof fn !== 'function') return;
        listeners.get(type)?.delete(fn);
      },
    };
    const emit = (type: string) => {
      for (const fn of listeners.get(type) ?? []) {
        fn(new Event(type));
      }
    };
    vi.stubGlobal('visualViewport', vv);

    const anchor = document.createElement('div');
    anchor.setAttribute('data-block-id', 'b1');
    // Near the bottom of the visual viewport (100 + 400 = 500) and past its right edge (10 + 360 = 370).
    anchor.getBoundingClientRect = () => makeRect({ top: 440, left: 200, width: 200, height: 30 });
    document.body.appendChild(anchor);

    const { unmount } = render(<SlashMenu state={makeSlashState({ activeIndex: 1 })} />);
    const listbox = screen.getByRole('listbox');

    // spaceAbove = 440 - 100 - 6 - 8 = 326 >= 120 -> placed above, maxHeight capped at 320.
    expect(listbox).toHaveAttribute('data-placement', 'above');
    expect(listbox.style.maxHeight).toBe('320px');
    expect(listbox.style.top).toBe('194px');
    // maxLeft = 10 + 360 - 288 - 8 = 74.
    expect(listbox.style.left).toBe('74px');

    // Keyboard shrinks visualViewport and shifts offsetTop.
    vv.height = 300;
    vv.offsetTop = 200;
    emit('resize');
    // spaceAbove = 440 - 200 - 6 - 8 = 226 -> maxHeight capped to room so block stays visible.
    expect(listbox.style.maxHeight).toBe('226px');
    // top = 440 - 6 - 226 = 208px (clamped to minTop = 208).
    expect(listbox.style.top).toBe('208px');

    vv.offsetLeft = 30;
    emit('scroll');
    expect(listbox.style.left).toBe('94px');

    // Zoomed in, it gets no wider than what is visible: 30 + 160 - 144 - 8 = 38.
    vv.width = 160;
    emit('resize');
    expect(listbox.style.maxWidth).toBe('144px');
    expect(listbox.style.left).toBe('38px');

    unmount();
    expect(listeners.get('resize')?.size ?? 0).toBe(0);
    expect(listeners.get('scroll')?.size ?? 0).toBe(0);
    anchor.remove();
  });

  it('caps height to the room on the chosen side when at least 120 px, and falls back to viewport height otherwise', () => {
    const anchor = document.createElement('div');
    anchor.setAttribute('data-block-id', 'b1');
    anchor.getBoundingClientRect = () => makeRect({ top: 100, left: 20, width: 300, height: 30 });
    document.body.appendChild(anchor);

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 320 });
    const { unmount } = render(<SlashMenu state={makeSlashState()} />);
    const listbox = screen.getByRole('listbox');
    // spaceBelow = 320 - 130 - 6 - 8 = 176 >= 120 -> capped to 176.
    expect(listbox).toHaveAttribute('data-placement', 'below');
    expect(listbox.style.maxHeight).toBe('176px');
    unmount();

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 264 });
    render(<SlashMenu state={makeSlashState()} />);
    // Exactly 120 px below.
    expect(screen.getByRole('listbox').style.maxHeight).toBe('120px');

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 263 });
    fireEvent.resize(window);
    // Fallback to viewport height minus 16 px margins = 247 px.
    expect(screen.getByRole('listbox').style.maxHeight).toBe('247px');

    anchor.remove();
  });

  it('highlights a command when the pointer moves over it, without scrolling to it', () => {
    mockMenuLayout();
    placeBlock(0, 160);
    const setActiveIndex = vi.fn();
    const menu = (activeIndex: number) => (
      <SlashMenu state={makeSlashState({ items: SIX_ITEMS, activeIndex, setActiveIndex })} />
    );
    const { rerender } = render(menu(0));
    const listbox = screen.getByRole('listbox');
    const partlyHidden = screen.getAllByRole('option')[3]!;

    // The menu can also move under a pointer that rests, for example when an arrow key scrolls it.
    fireEvent.mouseEnter(partlyHidden);
    expect(setActiveIndex).not.toHaveBeenCalled();

    fireEvent.mouseMove(partlyHidden);
    expect(setActiveIndex).toHaveBeenCalledExactlyOnceWith(3);
    rerender(menu(3));
    expect(listbox.scrollTop).toBe(0);

    // Coming back to it by key does scroll.
    rerender(menu(2));
    expect(listbox.scrollTop).toBe(2);
    listbox.scrollTop = 0;
    rerender(menu(3));
    expect(listbox.scrollTop).toBe(52);
  });

  it('is never taller than the window, so its last items can be scrolled to', () => {
    render(
      <div>
        <div data-block-id="b1" />
        <SlashMenu state={makeSlashState()} />
      </div>,
    );
    // Scrolling past its end must not scroll the page, which would move and resize it.
    expect(screen.getByRole('listbox')).toHaveClass(
      'max-h-[min(20rem,calc(100dvh-16px))]',
      'overflow-y-auto',
      'overscroll-contain',
    );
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

  it('scrolls itself, not the page, to the command highlighted by key', () => {
    mockMenuLayout();
    placeBlock(0, 160);
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    const menu = (activeIndex: number) => (
      <SlashMenu state={makeSlashState({ items: SIX_ITEMS, activeIndex })} />
    );
    const { rerender } = render(menu(0));
    const listbox = screen.getByRole('listbox');
    expect(listbox.scrollTop).toBe(0);
    rerender(menu(5));
    expect(listbox.scrollTop).toBe(152);
    // Already in view.
    rerender(menu(4));
    expect(listbox.scrollTop).toBe(152);
    rerender(menu(0));
    expect(listbox.scrollTop).toBe(0);
    // It would also pan a zoomed page sideways.
    expect(scrollIntoView).not.toHaveBeenCalled();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });
});
