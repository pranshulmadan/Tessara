import { useEffect, useId, useRef, useState } from 'react';
import type { EditorApi } from '../../editor/contracts';
import { useEditor } from '../../editor/hooks';

type SyncStatus = EditorApi['syncStatus'];
type Persistence = SyncStatus['persistence'];

const STATE_STYLES: Readonly<Record<Persistence, string>> = {
  loading: 'border-dashed border-border bg-surface-muted text-ink-muted',
  saved: 'border-border bg-surface-muted text-ink-muted',
  error: 'border-ink/40 bg-surface-muted font-semibold text-ink',
};

function StatusIcon({ persistence }: { readonly persistence: Persistence }) {
  switch (persistence) {
    case 'loading':
      return (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          width={14}
          height={14}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          aria-hidden="true"
          className="shrink-0 motion-safe:animate-spin"
        >
          <path d="M21 12a9 9 0 1 1-6.219-8.56" />
        </svg>
      );
    case 'saved':
      return (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          width={14}
          height={14}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="shrink-0 text-accent"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="m8.5 12.5 2.5 2.5 4.5-5" />
        </svg>
      );
    case 'error':
      return (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          width={14}
          height={14}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="shrink-0 text-ink"
        >
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
      );
  }
}

function getPersistenceLabel(persistence: Persistence): string {
  switch (persistence) {
    case 'loading':
      return 'Loading…';
    case 'saved':
      return 'Saved locally';
    case 'error':
      return 'Save failed';
  }
}

function getPeerLabel(peers: number): string | null {
  if (peers <= 0) return null;
  return peers === 1 ? '1 other tab open' : `${peers} other tabs open`;
}

function getTooltip(status: SyncStatus): string {
  const otherTabs =
    status.peers === 1 ? '1 other tab' : `${status.peers} other tabs`;

  switch (status.persistence) {
    case 'loading':
      return status.peers > 0
        ? `Loading your saved document from this browser while connected to ${otherTabs}.`
        : 'Loading your saved document from this browser.';
    case 'saved':
      return status.peers > 0
        ? `Changes are saved in this browser as you type, and synced with ${otherTabs}.`
        : 'Changes are saved in this browser as you type.';
    case 'error':
      return status.peers > 0
        ? `Changes could not be saved in this browser, though edits are synced with ${otherTabs}.`
        : 'Changes could not be saved in this browser.';
  }
}

function PersistenceText({ persistence }: { readonly persistence: Persistence }) {
  switch (persistence) {
    case 'loading':
      return <span>Loading…</span>;
    case 'saved':
      return (
        <span>
          Saved<span className="hidden sm:inline"> locally</span>
        </span>
      );
    case 'error':
      return (
        <span>
          <span className="hidden sm:inline">Save </span>
          <span className="max-sm:capitalize">failed</span>
        </span>
      );
  }
}

/**
 * Header badge showing local persistence state and connected tab count.
 * Shortens visible wording below the `sm` breakpoint so it fits beside the
 * logo and theme button on narrow viewports while keeping full labels for
 * assistive tech.
 */
export default function SyncStatusBadge() {
  const { syncStatus } = useEditor();
  const { persistence, peers } = syncStatus;
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const peerLabel = getPeerLabel(peers);
  const fullLabel = peerLabel
    ? `${getPersistenceLabel(persistence)}, ${peerLabel}`
    : getPersistenceLabel(persistence);
  const explanation = getTooltip(syncStatus);
  // The open panel announces changes itself, so the status region keeps what it said before.
  const [labelAtOpen, setLabelAtOpen] = useState(fullLabel);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };

    const closeIfOutside = ({ target }: Event) => {
      if (target instanceof Node && !containerRef.current?.contains(target)) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    // Not mousedown: a drag handle cancels it, and an open panel would cover rows during the drag.
    document.addEventListener('pointerdown', closeIfOutside);
    // Not blur: Safari doesn't focus a clicked button, and clicking the panel's text blurs it.
    document.addEventListener('focusin', closeIfOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', closeIfOutside);
      document.removeEventListener('focusin', closeIfOutside);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-flex min-w-0">
      {/* Screen readers announce changed text, not a changed aria-label. */}
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {open ? labelAtOpen : fullLabel}
      </span>
      <button
        ref={buttonRef}
        type="button"
        aria-label={fullLabel}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          setLabelAtOpen(fullLabel);
          setOpen((prev) => !prev);
        }}
        className={`inline-flex min-w-0 cursor-pointer items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full border px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:px-2.5 ${STATE_STYLES[persistence]}`}
      >
        <StatusIcon persistence={persistence} />
        <PersistenceText persistence={persistence} />
        {peers > 0 && (
          // The dot goes with the count when there is no room for them.
          <span className="truncate">
            <span aria-hidden="true" className="mr-1.5 text-ink-muted/60">·</span>
            <span className="sm:hidden">+</span>
            {peers}
            <span className="hidden sm:inline"> other</span>{' '}
            {peers === 1 ? 'tab' : 'tabs'}
            <span className="hidden sm:inline"> open</span>
          </span>
        )}
      </button>
      {/* Always there, so that screen readers announce the panel when it opens. */}
      <div aria-live="polite">
        {open && (
          <div
            id={panelId}
            className="z-30 rounded-lg border border-border bg-surface p-3 text-left text-xs leading-relaxed text-ink shadow-lg shadow-black/8 max-sm:fixed max-sm:inset-x-4 max-sm:top-16 sm:absolute sm:right-0 sm:top-full sm:mt-2 sm:w-64 dark:shadow-black/40"
          >
            {explanation}
          </div>
        )}
      </div>
    </div>
  );
}
