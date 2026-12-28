import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { SlashCommandId, SlashMenuState } from '../../editor/contracts';
import { useSlashMenu } from '../../editor/hooks';

const MENU_GAP = 6;
const VIEWPORT_MARGIN = 8;
const DEFAULT_MENU_WIDTH = 288;
const DEFAULT_MENU_HEIGHT = 240;
const MAX_MENU_HEIGHT = 320;
const MIN_SIDE_HEIGHT = 120;
const MENU_PADDING = 6;

type Placement = 'below' | 'above';

interface ViewportBounds {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

interface MenuPosition {
  readonly top: number;
  readonly left: number;
  readonly height: number;
  readonly maxHeight: number;
  readonly placement: Placement;
}

function getViewportBounds(): ViewportBounds {
  const vv = window.visualViewport;
  if (vv) {
    return {
      top: vv.offsetTop,
      left: vv.offsetLeft,
      width: vv.width,
      height: vv.height,
    };
  }
  return {
    top: 0,
    left: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

function escapeSelectorValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function computeMenuPosition(
  anchorRect: DOMRect,
  menuWidth: number,
  rawMenuHeight: number,
  viewport: ViewportBounds,
): MenuPosition {
  const viewportBottom = viewport.top + viewport.height;
  const viewportRight = viewport.left + viewport.width;
  const minTop = viewport.top + VIEWPORT_MARGIN;
  const minLeft = viewport.left + VIEWPORT_MARGIN;

  const spaceBelow = viewportBottom - anchorRect.bottom - MENU_GAP - VIEWPORT_MARGIN;
  const spaceAbove = anchorRect.top - viewport.top - MENU_GAP - VIEWPORT_MARGIN;
  const fitsBelow = rawMenuHeight <= spaceBelow;
  const placement: Placement = !fitsBelow && spaceAbove > spaceBelow ? 'above' : 'below';

  const viewportMaxHeight = Math.max(0, Math.min(MAX_MENU_HEIGHT, viewport.height - VIEWPORT_MARGIN * 2));
  const room = placement === 'above' ? spaceAbove : spaceBelow;
  // Cap height to the chosen side when there is enough room so the menu doesn't cover the line being typed.
  const maxHeight = Math.floor(
    room >= MIN_SIDE_HEIGHT ? Math.min(viewportMaxHeight, room) : viewportMaxHeight,
  );
  const menuHeight = Math.min(rawMenuHeight, maxHeight);

  const rawTop =
    placement === 'above'
      ? anchorRect.top - MENU_GAP - menuHeight
      : anchorRect.bottom + MENU_GAP;
  const maxTop = Math.max(minTop, viewportBottom - menuHeight - VIEWPORT_MARGIN);
  const top = Math.max(minTop, Math.min(rawTop, maxTop));

  const maxLeft = Math.max(minLeft, viewportRight - menuWidth - VIEWPORT_MARGIN);
  const left = Math.max(minLeft, Math.min(anchorRect.left, maxLeft));

  return { top, left, height: menuHeight, maxHeight, placement };
}

/** Scrolls only the menu. `scrollIntoView` would also pan a zoomed page, which moves the menu again. */
function showActiveOption(menuEl: HTMLElement): void {
  const option = menuEl.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
  if (!option) return;
  const top = option.offsetTop - MENU_PADDING;
  const bottom = option.offsetTop + option.offsetHeight + MENU_PADDING;
  if (top < menuEl.scrollTop) {
    menuEl.scrollTop = top;
  } else if (bottom > menuEl.scrollTop + menuEl.clientHeight) {
    menuEl.scrollTop = bottom - menuEl.clientHeight;
  }
}

function SlashCommandIcon({ id }: { readonly id: SlashCommandId }) {
  const commonProps = {
    xmlns: 'http://www.w3.org/2000/svg',
    viewBox: '0 0 24 24',
    width: 16,
    height: 16,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };

  switch (id) {
    case 'paragraph':
      return (
        <svg {...commonProps}>
          <path d="M4 6h16" />
          <path d="M4 12h16" />
          <path d="M4 18h10" />
        </svg>
      );
    case 'heading1':
      return (
        <svg {...commonProps}>
          <path d="M4 12h8" />
          <path d="M4 18V6" />
          <path d="M12 18V6" />
          <path d="m17 10 3-2v10" />
        </svg>
      );
    case 'heading2':
      return (
        <svg {...commonProps}>
          <path d="M4 12h8" />
          <path d="M4 18V6" />
          <path d="M12 18V6" />
          <path d="M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1" />
        </svg>
      );
    case 'heading3':
      return (
        <svg {...commonProps}>
          <path d="M4 12h8" />
          <path d="M4 18V6" />
          <path d="M12 18V6" />
          <path d="M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2" />
          <path d="M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2" />
        </svg>
      );
    case 'todo':
      return (
        <svg {...commonProps}>
          <rect width="16" height="16" x="4" y="4" rx="3" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case 'bulleted':
      return (
        <svg {...commonProps}>
          <path d="M8 6h12" />
          <path d="M8 12h12" />
          <path d="M8 18h12" />
          <circle cx="4" cy="6" r="1.25" fill="currentColor" stroke="none" />
          <circle cx="4" cy="12" r="1.25" fill="currentColor" stroke="none" />
          <circle cx="4" cy="18" r="1.25" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

export interface SlashMenuProps {
  /** Optional state override for isolated rendering and tests. */
  readonly state?: SlashMenuState;
}

/**
 * Floating command popover anchored to the block where "/" was typed.
 */
export function SlashMenuPopover({ state }: { readonly state: SlashMenuState }) {
  const { open, blockId, items, activeIndex } = state;
  const menuRef = useRef<HTMLDivElement | null>(null);
  /** The item the pointer just highlighted. Scrolling to it would move the menu under the pointer. */
  const pointerIndexRef = useRef<number | null>(null);
  const heightRef = useRef(0);

  const updatePosition = useCallback(() => {
    const menuEl = menuRef.current;
    if (!menuEl) return;

    if (!open || !blockId) {
      menuEl.style.visibility = 'hidden';
      return;
    }

    const anchorEl = document.querySelector<HTMLElement>(
      `[data-block-id="${escapeSelectorValue(blockId)}"]`,
    );
    if (!anchorEl) {
      menuEl.style.visibility = 'hidden';
      return;
    }

    const viewport = getViewportBounds();
    const maxWidth = viewport.width - VIEWPORT_MARGIN * 2;
    menuEl.style.maxWidth = `${maxWidth}px`;

    const anchorRect = anchorEl.getBoundingClientRect();
    const menuRect = menuEl.getBoundingClientRect();
    const menuWidth = Math.min(menuRect.width || menuEl.offsetWidth || DEFAULT_MENU_WIDTH, maxWidth);
    const rawMenuHeight = menuEl.scrollHeight
      ? menuEl.scrollHeight + (menuEl.offsetHeight - menuEl.clientHeight)
      : menuRect.height || menuEl.offsetHeight || DEFAULT_MENU_HEIGHT;

    const pos = computeMenuPosition(
      anchorRect,
      menuWidth,
      rawMenuHeight,
      viewport,
    );

    menuEl.style.maxHeight = `${pos.maxHeight}px`;
    menuEl.style.top = `${pos.top}px`;
    menuEl.style.left = `${pos.left}px`;
    menuEl.style.visibility = 'visible';
    menuEl.dataset.placement = pos.placement;

    // A menu that got shorter may hide the highlighted command. Otherwise keep it where it was scrolled by hand.
    if (pos.height < heightRef.current) {
      showActiveOption(menuEl);
    }
    heightRef.current = pos.height;
  }, [open, blockId]);

  // After every render: the document re-renders the menu when its block may have moved.
  useLayoutEffect(() => {
    updatePosition();
  });

  useEffect(() => {
    if (!open || !blockId) return;

    const vv = window.visualViewport;
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    vv?.addEventListener('resize', updatePosition);
    vv?.addEventListener('scroll', updatePosition);
    // Blocks above this one can change height without rendering the menu (typing in another tab).
    const list = document.querySelector(`[data-block-id="${escapeSelectorValue(blockId)}"]`)?.parentElement;
    const observer = list && typeof ResizeObserver === 'function' ? new ResizeObserver(updatePosition) : null;
    if (list) observer?.observe(list);
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
      vv?.removeEventListener('resize', updatePosition);
      vv?.removeEventListener('scroll', updatePosition);
    };
  }, [open, blockId, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target;
      if (menuRef.current && target instanceof Node && !menuRef.current.contains(target)) {
        state.close();
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [open, state]);

  useEffect(() => {
    if (!open || items.length === 0) return;
    const fromPointer = pointerIndexRef.current === activeIndex;
    pointerIndexRef.current = null;
    if (!fromPointer && menuRef.current) {
      showActiveOption(menuRef.current);
    }
  }, [open, activeIndex, items.length]);

  const listboxId = 'slash-command-listbox';
  const activeItem = items[activeIndex];
  const activeOptionId =
    open && blockId && activeItem ? `slash-option-${activeItem.id}` : null;

  // Keep combobox attributes on the anchor textbox without making blocks subscribe to the menu.
  useLayoutEffect(() => {
    if (!open || !blockId) return;
    const textbox = document.querySelector<HTMLElement>(
      `[data-block-id="${escapeSelectorValue(blockId)}"] [role="textbox"]`,
    );
    if (!textbox) return;

    textbox.setAttribute('aria-controls', listboxId);
    textbox.setAttribute('aria-autocomplete', 'list');
    if (activeOptionId) {
      textbox.setAttribute('aria-activedescendant', activeOptionId);
    } else {
      textbox.removeAttribute('aria-activedescendant');
    }

    return () => {
      textbox.removeAttribute('aria-controls');
      textbox.removeAttribute('aria-autocomplete');
      textbox.removeAttribute('aria-activedescendant');
    };
  }, [open, blockId, activeOptionId]);

  const announcement =
    !open || !blockId
      ? ''
      : items.length === 0
        ? 'No results'
        : items.length === 1
          ? '1 command'
          : `${items.length} commands`;

  return (
    <>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
      {open && blockId && (
        <div
          ref={menuRef}
          id={listboxId}
          role={items.length > 0 ? 'listbox' : undefined}
          aria-label={items.length > 0 ? 'Slash commands' : undefined}
          onMouseDown={(event) => {
            // Keep focus in the block: losing it closes the menu.
            event.preventDefault();
          }}
          className="fixed z-50 max-h-[min(20rem,calc(100dvh-16px))] w-72 [scrollbar-width:thin] max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-1.5 shadow-lg shadow-black/8 dark:shadow-black/40"
        >
          {items.length === 0 ? (
            <div className="px-3 py-2 text-sm text-ink-muted">No results</div>
          ) : (
            <div role="presentation" className="flex flex-col gap-0.5">
              {items.map((item, index) => {
                const isActive = index === activeIndex;
                return (
                  <button
                    key={item.id}
                    id={`slash-option-${item.id}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    tabIndex={-1}
                    // Not onMouseEnter: it also fires when an arrow key scrolls the menu under a resting pointer.
                    onMouseMove={() => {
                      if (activeIndex !== index) {
                        pointerIndexRef.current = index;
                        state.setActiveIndex(index);
                      }
                    }}
                    onClick={() => state.select(index)}
                    className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                      isActive
                        ? 'bg-accent/12 text-ink'
                        : 'text-ink hover:bg-surface-muted'
                    }`}
                  >
                    <span
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors ${
                        isActive
                          ? 'border-accent/30 bg-accent/15 text-accent'
                          : 'border-border bg-surface-muted text-ink-muted'
                      }`}
                    >
                      <SlashCommandIcon id={item.id} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {item.label}
                      </span>
                      <span className="block truncate text-xs text-ink-muted">
                        {item.description}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function ConnectedSlashMenu() {
  const state = useSlashMenu();
  return <SlashMenuPopover state={state} />;
}

export default function SlashMenu({ state }: SlashMenuProps) {
  if (state) {
    return <SlashMenuPopover state={state} />;
  }
  return <ConnectedSlashMenu />;
}
