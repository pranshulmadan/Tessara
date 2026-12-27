import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditorApi } from '../../editor/contracts';
import SyncStatusBadge from './SyncStatusBadge';

const mockUseEditor = vi.fn<() => Pick<EditorApi, 'syncStatus'>>();

vi.mock('../../editor/hooks', () => ({
  useEditor: () => mockUseEditor(),
}));

afterEach(() => {
  cleanup();
  mockUseEditor.mockReset();
});

/** The badge's text without what is hidden from screen readers. */
function spokenText(badge: HTMLElement): string {
  const copy = badge.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent ?? '';
}

/** The part of the badge people see, which is hidden from screen readers. */
function visiblePart(badge: HTMLElement): HTMLElement {
  const visible = badge.querySelector<HTMLElement>(':scope > [aria-hidden="true"]');
  if (!visible) throw new Error('The badge shows nothing');
  return visible;
}

function renderWithStatus(syncStatus: EditorApi['syncStatus']) {
  mockUseEditor.mockReturnValue({ syncStatus });
  return render(<SyncStatusBadge />);
}

describe('SyncStatusBadge', () => {
  it('shows loading state without tab text when no other tabs are open', () => {
    renderWithStatus({ persistence: 'loading', peers: 0 });

    const badge = screen.getByRole('status');
    expect(visiblePart(badge)).toHaveTextContent(/^Loading…$/);
    expect(spokenText(badge)).toBe('Loading…');
    expect(badge).toHaveAttribute('aria-live', 'polite');
    expect(badge).toHaveAttribute('aria-atomic', 'true');
    expect(visiblePart(badge)).toHaveAttribute('title', 'Loading your saved document from this browser.');
    expect(badge.querySelector('svg')).not.toBeNull();
  });

  it('shows saved state without tab text when no other tabs are open', () => {
    renderWithStatus({ persistence: 'saved', peers: 0 });

    const badge = screen.getByRole('status');
    expect(visiblePart(badge)).toHaveTextContent(/^Saved locally$/);
    expect(spokenText(badge)).toBe('Saved locally');
    expect(visiblePart(badge)).toHaveAttribute('title', 'Changes are saved in this browser as you type.');
  });

  it('shows error state without tab text when no other tabs are open', () => {
    renderWithStatus({ persistence: 'error', peers: 0 });

    const badge = screen.getByRole('status');
    expect(visiblePart(badge)).toHaveTextContent(/^Save failed$/);
    expect(spokenText(badge)).toBe('Save failed');
    expect(visiblePart(badge)).toHaveAttribute('title', 'Changes could not be saved in this browser.');
  });

  it('uses singular wording when one other tab is open', () => {
    renderWithStatus({ persistence: 'saved', peers: 1 });

    const badge = screen.getByRole('status');
    expect(visiblePart(badge)).toHaveTextContent(/^Saved locally·\+1 other tab open$/);
    expect(spokenText(badge)).toBe('Saved locally, 1 other tab open');
    expect(visiblePart(badge)).toHaveAttribute('title', 'Changes are saved in this browser as you type, and synced with 1 other tab.');
  });

  it('uses plural wording when several other tabs are open', () => {
    renderWithStatus({ persistence: 'saved', peers: 3 });

    const badge = screen.getByRole('status');
    expect(visiblePart(badge)).toHaveTextContent(/^Saved locally·\+3 other tabs open$/);
    expect(spokenText(badge)).toBe('Saved locally, 3 other tabs open');
    expect(visiblePart(badge)).toHaveAttribute('title', 'Changes are saved in this browser as you type, and synced with 3 other tabs.');
  });

  it('combines peer count with loading and error states', () => {
    const { rerender } = renderWithStatus({ persistence: 'loading', peers: 2 });

    const badge = screen.getByRole('status');
    expect(spokenText(badge)).toBe('Loading…, 2 other tabs open');
    expect(visiblePart(badge)).toHaveAttribute('title', 'Loading your saved document from this browser while connected to 2 other tabs.');

    mockUseEditor.mockReturnValue({
      syncStatus: { persistence: 'error', peers: 1 },
    });
    rerender(<SyncStatusBadge />);

    expect(spokenText(badge)).toBe('Save failed, 1 other tab open');
    expect(visiblePart(badge)).toHaveAttribute('title', 'Changes could not be saved in this browser, though edits are synced with 1 other tab.');
  });

  it('uses distinct icons for each persistence state', () => {
    const { rerender } = renderWithStatus({ persistence: 'loading', peers: 0 });
    const loadingIcon = screen.getByRole('status').querySelector('svg')?.innerHTML;

    mockUseEditor.mockReturnValue({
      syncStatus: { persistence: 'saved', peers: 0 },
    });
    rerender(<SyncStatusBadge />);
    const savedIcon = screen.getByRole('status').querySelector('svg')?.innerHTML;

    mockUseEditor.mockReturnValue({
      syncStatus: { persistence: 'error', peers: 0 },
    });
    rerender(<SyncStatusBadge />);
    const errorIcon = screen.getByRole('status').querySelector('svg')?.innerHTML;

    expect(loadingIcon).toBeTruthy();
    expect(savedIcon).toBeTruthy();
    expect(errorIcon).toBeTruthy();
    expect(new Set([loadingIcon, savedIcon, errorIcon]).size).toBe(3);
  });

  it('renders cleanly inside a single status live region without duplicate labels', () => {
    renderWithStatus({ persistence: 'saved', peers: 2 });

    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(1);
    const badge = statuses[0]!;
    expect(badge.querySelector('[aria-live]')).toBeNull();
    // A title here would become the region's name and be read as well.
    expect(badge).not.toHaveAttribute('title');
    expect(badge.firstElementChild).toHaveClass('sr-only');
  });
});
