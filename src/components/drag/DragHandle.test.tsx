import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { BlockController, DragController } from '../../editor/contracts';
import type { Block, BlockId } from '../../model/types';
import { BlockRow } from '../document/BlockRow';
import { DragHandle } from './DragHandle';
import { DropIndicator } from './DropIndicator';

const mockUseBlock = vi.fn<(id: BlockId) => BlockController>();
const mockUseBlockDrag = vi.fn<() => DragController>();

vi.mock('../../editor/hooks', () => ({
  useBlock: (id: BlockId) => mockUseBlock(id),
  useBlockDrag: () => mockUseBlockDrag(),
}));

interface FakeDragController extends DragController {
  readonly startDrag: Mock<DragController['startDrag']>;
  readonly dragOver: Mock<DragController['dragOver']>;
  readonly drop: Mock<DragController['drop']>;
  readonly cancel: Mock<DragController['cancel']>;
}

function makeFakeDrag(overrides?: Partial<DragController>): FakeDragController {
  const startDrag = vi.fn<DragController['startDrag']>();
  const dragOver = vi.fn<DragController['dragOver']>();
  const drop = vi.fn<DragController['drop']>();
  const cancel = vi.fn<DragController['cancel']>();

  return {
    draggingId: overrides?.draggingId ?? null,
    dropTarget: overrides?.dropTarget ?? null,
    startDrag,
    dragOver,
    drop,
    cancel,
  };
}

function makeFakeBlockController(block: Block, index = 0): BlockController {
  return {
    block,
    index,
    caretRequest: null,
    onTextChange: vi.fn(),
    onKeyDown: vi.fn(),
    onFocus: vi.fn(),
    onBlur: vi.fn(),
    toggleChecked: vi.fn(),
  };
}

function mockElementRect(el: HTMLElement, top: number, height: number) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top,
      bottom: top + height,
      left: 0,
      right: 400,
      width: 400,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    }),
  });
}

afterEach(cleanup);

describe('DragHandle', () => {
  const originalElementFromPoint = Object.getOwnPropertyDescriptor(
    document,
    'elementFromPoint',
  );

  beforeEach(() => {
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (originalElementFromPoint) {
      Object.defineProperty(document, 'elementFromPoint', originalElementFromPoint);
    } else {
      Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });

  it('renders a six-dot button with accessible label and grab cursor, outside the Tab order', () => {
    const drag = makeFakeDrag();
    render(<DragHandle blockId="b1" drag={drag} />);

    const button = screen.getByRole('button', { name: 'Drag to reorder block' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveClass('touch-none', 'cursor-grab');
    expect(button.querySelectorAll('circle')).toHaveLength(6);

    // Tab moves between the texts; Alt+Shift+Arrow reorders from there.
    expect(button).toHaveAttribute('tabindex', '-1');
    // Touch target is at least 24x24 px and always visible without hover.
    expect(button).toHaveClass('h-[1.625rem]', 'w-6', '[@media(hover:none)]:opacity-100');
  });

  it('captures pointer, calls startDrag, tracks upper/lower half via elementFromPoint, and drops on pointerup', () => {
    const drag = makeFakeDrag();
    render(
      <div>
        <div data-block-id="b1">
          <DragHandle blockId="b1" drag={drag} />
        </div>
        <div data-block-id="b2">
          <span data-testid="b2-child">Second block</span>
        </div>
      </div>,
    );

    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });
    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    handle.setPointerCapture = setPointerCapture;
    handle.releasePointerCapture = releasePointerCapture;

    const b2Child = screen.getByTestId('b2-child');
    const b2Row = b2Child.closest<HTMLElement>('[data-block-id="b2"]')!;
    mockElementRect(b2Row, 100, 40);

    const elementFromPoint = vi.fn<(x: number, y: number) => Element | null>(() => b2Child);
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      writable: true,
      value: elementFromPoint,
    });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 3, clientX: 20, clientY: 50 });

    expect(setPointerCapture).toHaveBeenCalledWith(3);
    expect(drag.startDrag).toHaveBeenCalledWith('b1');
    expect(document.body.style.userSelect).toBe('none');
    expect(document.body.style.cursor).toBe('grabbing');

    // Upper half (100..120) -> before
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 100, clientY: 110 });
    expect(elementFromPoint).toHaveBeenCalledWith(100, 110);
    expect(drag.dragOver).toHaveBeenLastCalledWith('b2', 'before');

    // Lower half (120..140) -> after
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 100, clientY: 130 });
    expect(drag.dragOver).toHaveBeenLastCalledWith('b2', 'after');

    // Release -> drop + cleanup
    fireEvent.pointerUp(window, { pointerId: 3 });
    expect(drag.drop).toHaveBeenCalledTimes(1);
    expect(releasePointerCapture).toHaveBeenCalledWith(3);
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');

    // Listeners were removed; subsequent move does not call dragOver again
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 100, clientY: 115 });
    expect(drag.dragOver).toHaveBeenCalledTimes(2);
  });

  it('targets the row just below the header, and the first or last block beyond the list', () => {
    const drag = makeFakeDrag();
    render(
      <>
        <header data-testid="header" />
        <div>
          <div data-block-id="b1" data-testid="b1" />
          <div data-block-id="b2" data-testid="b2" />
          <div data-block-id="b3" data-testid="b3">
            <DragHandle blockId="b3" drag={drag} />
          </div>
        </div>
      </>,
    );
    const rows = ['b1', 'b2', 'b3'].map((id) => screen.getByTestId(id));
    mockElementRect(rows[0]!.parentElement!, 0, 400);
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) => {
      frames.push(step);
      return frames.length;
    });
    const frames: FrameRequestCallback[] = [];
    // Zoomed in, the header can end between two pixels.
    mockElementRect(screen.getByTestId('header'), 0, 55.8);
    const place = (top: number) => {
      rows.forEach((row, index) => {
        mockElementRect(row, top + index * 40, 40);
      });
    };
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      writable: true,
      value: (_x: number, y: number) => {
        if (y < 0 || y >= window.innerHeight) return null;
        if (Math.floor(y) < 56) return screen.getByTestId('header');
        return rows.find((row) => y >= row.getBoundingClientRect().top && y < row.getBoundingClientRect().bottom) ?? null;
      },
    });
    const over = (clientY: number) => {
      drag.dragOver.mockClear();
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY });
      return drag.dragOver.mock.lastCall;
    };

    // Scrolled: b1 is behind the header, and b2 ends just below it.
    place(-20);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Drag to reorder block' }), { button: 0, pointerId: 1 });
    expect(over(30)).toEqual(['b2', 'after']);
    // Above the window, which still scrolls.
    expect(over(-10)).toEqual(['b2', 'after']);

    // The top edge of b2 is behind the header, where its line wouldn't show.
    place(0);
    expect(over(30)).toEqual(['b2', 'after']);
    expect(over(58)).toEqual(['b2', 'after']);

    place(100);
    expect(over(30)).toEqual(['b1', 'before']);
    expect(over(500)).toEqual(['b3', 'after']);
    expect(over(window.innerHeight + 50)).toEqual(['b3', 'after']);
    // Below the window, over a list that goes on: the last visible row.
    place(window.innerHeight - 60);
    expect(over(window.innerHeight + 50)).toEqual(['b2', 'before']);

    fireEvent.pointerUp(window, { pointerId: 1 });

    // Scrolling starts 48 px below the header, and is at full speed over all of it.
    const scrollStep = (clientY: number) => {
      frames.length = 0;
      scrollBy.mockClear();
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Drag to reorder block' }), { button: 0, pointerId: 1 });
      over(clientY);
      frames.at(-1)?.(0);
      fireEvent.pointerUp(window, { pointerId: 1 });
      return scrollBy.mock.lastCall;
    };
    expect(scrollStep(105)).toBeUndefined();
    expect(scrollStep(103)).toEqual([0, -1]);
    expect(scrollStep(80)).toEqual([0, -6]);
    expect(scrollStep(55)).toEqual([0, -12]);
    expect(scrollStep(-10)).toEqual([0, -12]);
  });

  it('blocks typing and pasting until the drag ends', () => {
    const drag = makeFakeDrag();
    render(
      <div data-testid="page">
        <DragHandle blockId="b1" drag={drag} />
      </div>,
    );
    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });
    const page = screen.getByTestId('page');
    const reached = vi.fn();
    page.addEventListener('beforeinput', reached);
    page.addEventListener('paste', reached);
    const edit = (name: string) => fireEvent(handle, new Event(name, { bubbles: true, cancelable: true }));

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1 });
    expect(edit('beforeinput')).toBe(false);
    expect(edit('paste')).toBe(false);
    expect(reached).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { pointerId: 1 });
    expect(edit('beforeinput')).toBe(true);
    expect(edit('paste')).toBe(true);
    expect(reached).toHaveBeenCalledTimes(2);
  });

  it('ignores non-primary mouse buttons', () => {
    const drag = makeFakeDrag();
    render(<DragHandle blockId="b1" drag={drag} />);

    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });
    fireEvent.pointerDown(handle, { button: 2, pointerId: 1 });

    expect(drag.startDrag).not.toHaveBeenCalled();
    expect(document.body.style.userSelect).toBe('');
  });

  it('cancels on Escape and releases capture and styles', () => {
    const drag = makeFakeDrag();
    render(<DragHandle blockId="b1" drag={drag} />);

    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });
    const releasePointerCapture = vi.fn();
    handle.setPointerCapture = vi.fn();
    handle.releasePointerCapture = releasePointerCapture;

    fireEvent.pointerDown(handle, { button: 0, pointerId: 5 });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(drag.cancel).toHaveBeenCalledTimes(1);
    expect(drag.drop).not.toHaveBeenCalled();
    expect(releasePointerCapture).toHaveBeenCalledWith(5);
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');
  });

  it('cancels when the window loses focus, because the release may never arrive', () => {
    const drag = makeFakeDrag();
    render(<DragHandle blockId="b1" drag={drag} />);

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Drag to reorder block' }), { button: 0, pointerId: 5 });
    fireEvent.blur(window);

    expect(drag.cancel).toHaveBeenCalledTimes(1);
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');
    fireEvent.blur(window);
    fireEvent.pointerUp(window, { pointerId: 5 });
    expect(drag.cancel).toHaveBeenCalledTimes(1);
    expect(drag.drop).not.toHaveBeenCalled();
  });

  it('ignores a second finger on the handle that is dragged', () => {
    const drag = makeFakeDrag();
    render(<DragHandle blockId="b1" drag={drag} />);
    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 5 });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 6 });
    fireEvent.pointerUp(window, { pointerId: 6 });
    expect(drag.startDrag).toHaveBeenCalledTimes(1);
    expect(drag.cancel).not.toHaveBeenCalled();
    expect(drag.drop).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { pointerId: 5 });
    expect(drag.drop).toHaveBeenCalledTimes(1);
  });

  // Firefox gives the mouse the id 0.
  it.each([
    [0, 5],
    [5, 0],
  ])('only follows the pointer that started the drag (%i, not %i)', (own, other) => {
    const drag = makeFakeDrag();
    render(
      <div>
        <DragHandle blockId="b1" drag={drag} />
        <div data-block-id="b2" data-testid="b2" />
      </div>,
    );
    const target = screen.getByTestId('b2');
    mockElementRect(target, 100, 40);
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, writable: true, value: () => target });

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Drag to reorder block' }), { button: 0, pointerId: own });
    fireEvent.pointerMove(window, { pointerId: other, clientX: 100, clientY: 110 });
    expect(drag.dragOver).not.toHaveBeenCalled();
    fireEvent.pointerMove(window, { pointerId: own, clientX: 100, clientY: 110 });
    expect(drag.dragOver).toHaveBeenCalledWith('b2', 'before');
    fireEvent.pointerUp(window, { pointerId: other });
    fireEvent.pointerCancel(window, { pointerId: other });
    expect(drag.drop).not.toHaveBeenCalled();
    expect(drag.cancel).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { pointerId: own });
    expect(drag.drop).toHaveBeenCalledTimes(1);
  });

  it('ignores a second finger while another block is dragged', () => {
    const drag = makeFakeDrag({ draggingId: 'other' });
    render(<DragHandle blockId="b1" drag={drag} />);

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Drag to reorder block' }), { button: 0, pointerId: 6 });
    fireEvent.pointerUp(window, { pointerId: 6 });

    expect(drag.startDrag).not.toHaveBeenCalled();
    expect(drag.drop).not.toHaveBeenCalled();
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');
  });

  it('cancels on pointercancel and releases capture and styles', () => {
    const drag = makeFakeDrag();
    render(<DragHandle blockId="b1" drag={drag} />);

    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });
    const releasePointerCapture = vi.fn();
    handle.setPointerCapture = vi.fn();
    handle.releasePointerCapture = releasePointerCapture;

    fireEvent.pointerDown(handle, { button: 0, pointerId: 7 });
    fireEvent.pointerCancel(window, { pointerId: 7 });

    expect(drag.cancel).toHaveBeenCalledTimes(1);
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');
  });

  it('cleans up listeners, capture, and cancels on unmount during active drag', () => {
    const drag = makeFakeDrag();
    const { unmount } = render(<DragHandle blockId="b1" drag={drag} />);

    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });
    const releasePointerCapture = vi.fn();
    handle.setPointerCapture = vi.fn();
    handle.releasePointerCapture = releasePointerCapture;

    fireEvent.pointerDown(handle, { button: 0, pointerId: 9 });
    unmount();

    expect(drag.cancel).toHaveBeenCalledTimes(1);
    expect(releasePointerCapture).toHaveBeenCalledWith(9);
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');

    fireEvent.pointerUp(window, { pointerId: 9 });
    expect(drag.drop).not.toHaveBeenCalled();
  });

  it('cancels in the last 24 px on narrow screens and keeps the 48 px margin on wide screens', () => {
    const drag = makeFakeDrag();
    render(
      <div data-testid="list">
        <div data-block-id="b1" data-testid="b1">
          <DragHandle blockId="b1" drag={drag} />
        </div>
        <div data-block-id="b2" data-testid="b2" />
      </div>,
    );

    const list = screen.getByTestId('list');
    const b2 = screen.getByTestId('b2');
    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });

    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      writable: true,
      value: () => b2,
    });
    mockElementRect(b2, 100, 40);

    // Narrow screen: less than 48 px room to the right of the list.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
    Object.defineProperty(list, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: 0,
        bottom: 200,
        left: 16,
        right: 344,
        width: 328,
        height: 200,
        x: 16,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 20, clientY: 50 });

    // Inside the list before the last 24 px (360 - 24 = 336) targets b2.
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 335, clientY: 110 });
    expect(drag.dragOver).toHaveBeenLastCalledWith('b2', 'before');

    // In the last 24 px, cancels even though elementFromPoint still hits b2.
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 336, clientY: 110 });
    expect(drag.dragOver).toHaveBeenLastCalledWith('b1', 'before');

    // A scrollbar isn't part of the page: with 15 px of it, the last 24 px start at 321.
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(345);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 320, clientY: 110 });
    expect(drag.dragOver).toHaveBeenLastCalledWith('b2', 'before');
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 321, clientY: 110 });
    expect(drag.dragOver).toHaveBeenLastCalledWith('b1', 'before');
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);

    // Wide screen: >= 48 px room to the right keeps the 48 px margin.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(list, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: 0,
        bottom: 200,
        left: 152,
        right: 872,
        width: 720,
        height: 200,
        x: 152,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    // The right edge cancels nothing here: a row under the pointer is the target.
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 1014, clientY: 110 });
    expect(drag.dragOver).toHaveBeenLastCalledWith('b2', 'before');

    // Less than 48 px beside the list, the last target still applies.
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      writable: true,
      value: () => null,
    });
    drag.dragOver.mockClear();
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 910, clientY: 110 });
    expect(drag.dragOver).not.toHaveBeenCalled();

    // Beyond right + 48 cancels.
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 921, clientY: 110 });
    expect(drag.dragOver).toHaveBeenLastCalledWith('b1', 'before');

    // Left side stays at left - 48.
    drag.dragOver.mockClear();
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 110, clientY: 110 });
    expect(drag.dragOver).not.toHaveBeenCalled();

    fireEvent.pointerMove(window, { pointerId: 1, clientX: 103, clientY: 110 });
    expect(drag.dragOver).toHaveBeenLastCalledWith('b1', 'before');

    fireEvent.pointerUp(window, { pointerId: 1 });
  });

  describe('with an on-screen keyboard', () => {
    /** A page of 3000 px in a window of 800 px, scrolled to `scrollY`. Returns what the drag does. */
    function startDrag(scrollY: number, viewport: { offsetTop: number; height: number }) {
      render(
        <div data-block-id="b2">
          <DragHandle blockId="b1" drag={makeFakeDrag()} />
        </div>,
      );
      const handle = screen.getByRole('button', { name: 'Drag to reorder block' });
      const elementFromPoint = vi.fn<(x: number, y: number) => Element | null>(() => null);
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, writable: true, value: elementFromPoint });
      vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(3000);
      vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
      vi.stubGlobal('scrollY', scrollY);
      const scrollBy = vi.fn<(x: number, y: number) => void>();
      vi.stubGlobal('scrollBy', scrollBy);
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      const visual = { offsetLeft: 0, ...viewport };
      vi.stubGlobal('visualViewport', visual);
      const probes: number[] = [];
      Object.defineProperty(Element.prototype, 'scrollIntoView', {
        configurable: true,
        value(this: HTMLElement) {
          probes.push(parseFloat(this.style.top));
        },
      });
      fireEvent.pointerDown(handle, { button: 0, pointerId: 4, clientX: 50, clientY: 300 });
      return {
        visual,
        probes,
        frames,
        scrolled: () => scrollBy.mock.lastCall?.[1] ?? 0,
        hitY: () => elementFromPoint.mock.lastCall?.[1],
        move: (clientY: number) => fireEvent.pointerMove(window, { pointerId: 4, clientX: 50, clientY }),
        /** Runs the next frame. Returns whether another one follows. */
        frame: () => {
          const count = frames.length;
          frames.at(-1)?.(16);
          return frames.length > count;
        },
      };
    }

    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });

    it('scrolls at the edges of the visible part, and looks for rows only there', () => {
      // The keyboard covers 250 px, and the view is shifted down by 50 px: 50 to 550 is visible.
      const drag = startDrag(100, { offsetTop: 50, height: 500 });
      drag.move(500);
      expect(drag.frames).toHaveLength(0);
      drag.move(540);
      drag.frame();
      expect(drag.scrolled()).toBeGreaterThan(0);
      drag.move(600);
      expect(drag.hitY()).toBe(549);
      drag.move(20);
      expect(drag.hitY()).toBe(50);
      drag.move(90);
      drag.frame();
      expect(drag.scrolled()).toBeLessThan(0);
      expect(drag.probes).toEqual([]);
    });

    it('leaves a third in the middle that does not scroll when little is visible', () => {
      const drag = startDrag(100, { offsetTop: 0, height: 60 });
      drag.move(30);
      expect(drag.frames).toHaveLength(0);
      drag.move(45);
      drag.frame();
      expect(drag.scrolled()).toBeGreaterThan(0);
    });

    it('still scrolls when the header covers all that is visible', () => {
      const header = document.createElement('header');
      header.getBoundingClientRect = () => new DOMRect(0, 0, 300, 57);
      document.body.append(header);
      const drag = startDrag(100, { offsetTop: 0, height: 50 });
      drag.move(48);
      drag.frame();
      expect(drag.scrolled()).toBeGreaterThan(0);
      header.remove();
    });

    it('brings up what the keyboard hides at the bottom of the page', () => {
      const drag = startDrag(2200, { offsetTop: 0, height: 500 });
      drag.move(490);
      expect(drag.frame()).toBe(true);
      expect(drag.scrolled()).toBe(0);
      expect(drag.probes).toHaveLength(1);
      expect(drag.probes[0]).toBeGreaterThan(500);
      expect(drag.probes[0]).toBeLessThan(515);
      expect(document.querySelector('[style*="fixed"]')).toBeNull();

      // The finger rests while the view moves under it.
      drag.visual.offsetTop = 100;
      expect(drag.frame()).toBe(true);
      expect(drag.hitY()).toBe(590);

      // Also in a browser that moves it only after the frame.
      for (let offsetTop = 105; offsetTop < 200; offsetTop += 5) {
        drag.visual.offsetTop = offsetTop;
        expect(drag.frame()).toBe(true);
      }

      drag.visual.offsetTop = 300;
      expect(drag.frame()).toBe(false);
    });

    it('brings back what is above the view at the top of the page', () => {
      const drag = startDrag(0, { offsetTop: 200, height: 500 });
      drag.move(210);
      expect(drag.frame()).toBe(true);
      expect(drag.probes).toHaveLength(1);
      expect(drag.probes[0]).toBeLessThan(200);
      expect(drag.probes[0]).toBeGreaterThan(185);
      drag.visual.offsetTop = 0;
      expect(drag.frame()).toBe(false);
    });

    it('stops trying when the browser does not move the view, until the pointer moves', () => {
      const drag = startDrag(2200, { offsetTop: 0, height: 500 });
      drag.move(490);
      let count = 1;
      while (drag.frame() && count < 100) count++;
      expect(count).toBeGreaterThan(2);
      expect(count).toBeLessThan(20);
      const { length } = drag.frames;
      drag.move(491);
      expect(drag.frames).toHaveLength(length + 1);
    });
  });

  it('auto-scrolls when pointer moves near top or bottom viewport edge', () => {
    const drag = makeFakeDrag();
    render(
      <div data-block-id="b2">
        <DragHandle blockId="b1" drag={drag} />
      </div>,
    );

    const handle = screen.getByRole('button', { name: 'Drag to reorder block' });
    const row = handle.closest<HTMLElement>('[data-block-id="b2"]')!;
    mockElementRect(row, 0, 40);

    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      writable: true,
      value: vi.fn<(x: number, y: number) => Element | null>(() => row),
    });

    // A page of 1000 px in a window of 600 px: scrollY goes from 0 to 400.
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1000);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600);
    vi.stubGlobal('scrollY', 100);
    const scrollBySpy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBySpy);

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      }),
    );
    const cancelRafSpy = vi.fn();
    vi.stubGlobal('cancelAnimationFrame', cancelRafSpy);

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 50, clientY: 300 });
    // Near bottom edge (590 > 600 - 48)
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 50, clientY: 590 });

    expect(rafCallbacks).toHaveLength(1);
    rafCallbacks[0]?.(16);
    expect(scrollBySpy).toHaveBeenCalledWith(0, expect.any(Number));
    expect(scrollBySpy.mock.calls[0]?.[1]).toBeGreaterThan(0);

    // Near top edge (10 < 48)
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 50, clientY: 10 });
    rafCallbacks[1]?.(32);
    expect(scrollBySpy.mock.calls[1]?.[1]).toBeLessThan(0);
    // A step can round to nothing when zoomed out, so it goes on while there is room
    expect(rafCallbacks).toHaveLength(3);

    // At the top of the page it stops, until the pointer moves again
    vi.stubGlobal('scrollY', 0);
    rafCallbacks[2]?.(48);
    expect(rafCallbacks).toHaveLength(3);
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 50, clientY: 590 });
    expect(rafCallbacks).toHaveLength(4);

    // The same at the bottom, where scrollY can be a fraction short
    vi.stubGlobal('scrollY', 398);
    rafCallbacks[3]?.(64);
    expect(rafCallbacks).toHaveLength(5);
    vi.stubGlobal('scrollY', 399.33);
    rafCallbacks[4]?.(80);
    expect(rafCallbacks).toHaveLength(5);
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 50, clientY: 10 });
    expect(rafCallbacks).toHaveLength(6);

    // Release cancels pending animation frame
    fireEvent.pointerUp(window, { pointerId: 2 });
    expect(cancelRafSpy).toHaveBeenCalled();
  });
});

describe('DropIndicator', () => {
  it('renders before and after insertion lines', () => {
    const { rerender } = render(<DropIndicator position="before" />);
    const indicator = screen.getByTestId('drop-indicator');
    expect(indicator).toHaveAttribute('data-drop-position', 'before');
    expect(indicator).toHaveClass('pointer-events-none', '-top-[3px]');

    rerender(<DropIndicator position="after" />);
    expect(indicator).toHaveAttribute('data-drop-position', 'after');
    expect(indicator).toHaveClass('pointer-events-none', '-bottom-[3px]');
  });
});

describe('BlockRow drag and highlight states', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('applies hover/focus highlight when idle, and disables highlight while fading dragged row and showing drop indicator', () => {
    const b1: Block = { id: 'b1', type: 'paragraph', text: 'First' };
    const b2: Block = { id: 'b2', type: 'paragraph', text: 'Second' };

    mockUseBlock.mockImplementation((id) =>
      id === 'b1' ? makeFakeBlockController(b1, 0) : makeFakeBlockController(b2, 1),
    );

    const idleDrag = makeFakeDrag();
    mockUseBlockDrag.mockReturnValue(idleDrag);

    const { container, rerender } = render(
      <div>
        <BlockRow id="b1" />
        <BlockRow id="b2" />
      </div>,
    );

    const row1 = container.querySelector('[data-block-id="b1"]')!;
    const row2 = container.querySelector('[data-block-id="b2"]')!;

    expect(row1).toHaveClass('hover:bg-block-hover', 'focus-within:bg-block-hover');
    expect(row1).not.toHaveClass('opacity-40');
    expect(row2).toHaveClass('hover:bg-block-hover', 'focus-within:bg-block-hover');
    expect(screen.queryByTestId('drop-indicator')).not.toBeInTheDocument();

    const activeDrag = makeFakeDrag({
      draggingId: 'b1',
      dropTarget: { blockId: 'b2', position: 'after' },
    });
    mockUseBlockDrag.mockReturnValue(activeDrag);

    rerender(
      <div>
        <BlockRow id="b1" />
        <BlockRow id="b2" />
      </div>,
    );

    expect(row1).toHaveClass('opacity-40');
    expect(row1).not.toHaveClass('hover:bg-block-hover', 'focus-within:bg-block-hover');
    expect(row2).not.toHaveClass('opacity-40');
    expect(row2).not.toHaveClass('hover:bg-block-hover', 'focus-within:bg-block-hover');

    const indicator = screen.getByTestId('drop-indicator');
    expect(row2).toContainElement(indicator);
    expect(indicator).toHaveAttribute('data-drop-position', 'after');
  });
});
