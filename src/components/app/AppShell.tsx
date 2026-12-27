import type { ReactNode } from 'react';
import Header from './Header';

export interface AppShellProps {
  readonly children: ReactNode;
  readonly syncBadge?: ReactNode;
}

/**
 * Top-level page layout providing the persistent header and centered document
 * column.
 */
export default function AppShell({ children, syncBadge }: AppShellProps) {
  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-canvas text-ink">
      <Header syncBadge={syncBadge} />
      <div className="mx-auto w-full max-w-[720px] flex-1 px-4 py-8 sm:px-6 sm:py-12">
        {children}
      </div>
    </div>
  );
}
