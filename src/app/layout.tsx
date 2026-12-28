import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '../styles/index.css';

export const metadata: Metadata = {
  title: 'Tessara',
  icons: { icon: { url: '/favicon.svg', type: 'image/svg+xml' } },
};

/** Runs while the browser reads the page, so the first paint already has the right theme. */
const themeScript = `(function () {
  var stored = null;
  try {
    stored = localStorage.getItem('tessara-theme');
  } catch (_) {
    // Storage is blocked: follow the system theme.
  }
  try {
    var isDark =
      stored === 'dark' ||
      (stored !== 'light' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  } catch (_) {
    // Keep the light theme.
  }
})();`;

export interface RootLayoutProps {
  readonly children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    // The theme script changes the class of <html> before React starts.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
