export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'tessara-theme';
export const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

/**
 * Reads an explicit theme preference from localStorage, returning null if none
 * is set or if storage is unavailable.
 */
export function getStoredTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (value === 'light' || value === 'dark') {
      return value;
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return null;
}

/**
 * Persists the user's explicit theme choice to localStorage.
 */
export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
}

/**
 * Returns the system preferred theme via prefers-color-scheme.
 */
export function getSystemTheme(): Theme {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia(DARK_MEDIA_QUERY).matches ? 'dark' : 'light';
  }
  return 'light';
}

/**
 * Resolves the active theme from stored preference, falling back to system.
 */
export function resolveInitialTheme(): Theme {
  return getStoredTheme() ?? getSystemTheme();
}

/**
 * Applies the theme class to the root <html> element for Tailwind dark mode.
 */
export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') {
    return;
  }
  document.documentElement.classList.toggle('dark', theme === 'dark');
}
