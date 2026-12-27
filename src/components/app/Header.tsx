import type { ReactNode } from 'react';
import Logo from '../brand/Logo';
import ThemeToggle from './ThemeToggle';

export interface HeaderProps {
  readonly syncBadge?: ReactNode;
}

/**
 * Top application bar with the Tessara brand mark on the left and status/theme
 * controls on the right.
 */
export default function Header({ syncBadge }: HeaderProps) {
  return (
    <header className="sticky top-0 z-20 border-b border-border bg-surface/90 backdrop-blur-sm">
      <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between gap-2 px-3 sm:px-6">
        <div className="flex min-w-0 shrink-0 items-center gap-2 sm:gap-2.5">
          <Logo size={28} />
          <span className="text-base font-semibold tracking-tight text-ink">
            Tessara
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {syncBadge}
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
