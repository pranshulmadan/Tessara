import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ThemeToggle from './ThemeToggle';
import { THEME_STORAGE_KEY } from './theme';

interface MockMediaQueryController {
  setMatches: (matches: boolean) => void;
}

function installMatchMediaMock(initialMatches: boolean): MockMediaQueryController {
  let currentMatches = initialMatches;
  const listeners = new Set<EventListener>();

  const mockMediaQueryList = {
    get matches() {
      return currentMatches;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.add(listener);
      }
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.delete(listener);
      }
    },
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } satisfies MediaQueryList;

  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => mockMediaQueryList),
  );

  return {
    setMatches(matches: boolean) {
      currentMatches = matches;
      const event = {
        matches,
        media: '(prefers-color-scheme: dark)',
      } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

describe('ThemeToggle', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.classList.remove('dark');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('defaults to light when prefers-color-scheme is light and no choice is stored', () => {
    installMatchMediaMock(false);
    render(<ThemeToggle />);

    const button = screen.getByRole('button', { name: 'Switch to dark theme' });
    expect(button).toBeInTheDocument();
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('follows prefers-color-scheme dark when no choice is stored', () => {
    installMatchMediaMock(true);
    render(<ThemeToggle />);

    const button = screen.getByRole('button', { name: 'Switch to light theme' });
    expect(button).toBeInTheDocument();
    expect(document.documentElement).toHaveClass('dark');
  });

  it('prefers stored localStorage theme over prefers-color-scheme', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    installMatchMediaMock(true);
    render(<ThemeToggle />);

    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeInTheDocument();
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('toggles theme, updates html .dark class, updates label, and persists to localStorage', async () => {
    const user = userEvent.setup();
    installMatchMediaMock(false);
    render(<ThemeToggle />);

    const toDarkButton = screen.getByRole('button', { name: 'Switch to dark theme' });
    await user.click(toDarkButton);

    expect(document.documentElement).toHaveClass('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    const toLightButton = screen.getByRole('button', { name: 'Switch to light theme' });
    expect(toLightButton).toBeInTheDocument();

    await user.click(toLightButton);

    expect(document.documentElement).not.toHaveClass('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeInTheDocument();
  });

  it('follows system theme changes until the user picks a theme', async () => {
    const user = userEvent.setup();
    const mediaController = installMatchMediaMock(false);
    render(<ThemeToggle />);

    expect(document.documentElement).not.toHaveClass('dark');

    act(() => {
      mediaController.setMatches(true);
    });

    expect(document.documentElement).toHaveClass('dark');
    expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeInTheDocument();

    // User explicitly picks light; subsequent system changes should be ignored.
    await user.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.documentElement).not.toHaveClass('dark');

    act(() => {
      mediaController.setMatches(true);
    });

    expect(document.documentElement).not.toHaveClass('dark');
  });
});
