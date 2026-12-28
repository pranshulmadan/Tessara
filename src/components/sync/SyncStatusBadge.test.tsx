import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

/** The words on the button, without the separator dot. */
function visibleText(button: HTMLElement): string {
  const copy = button.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent ?? '';
}

function renderWithStatus(syncStatus: EditorApi['syncStatus']) {
  mockUseEditor.mockReturnValue({ syncStatus });
  return render(<SyncStatusBadge />);
}

describe('SyncStatusBadge', () => {
  it('shows loading state without tab text when no other tabs are open', () => {
    renderWithStatus({ persistence: 'loading', peers: 0 });

    const status = screen.getByRole('status');
    const button = screen.getByRole('button', { name: 'Loading…' });
    expect(visibleText(button)).toBe('Loading…');
    expect(status).toHaveTextContent(/^Loading…$/);
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveAttribute('aria-atomic', 'true');
    expect(button).not.toHaveAttribute('title');
    expect(button.querySelector('svg')).not.toBeNull();

    fireEvent.click(button);
    expect(screen.getByText('Loading your saved document from this browser.')).toBeInTheDocument();
  });

  it('shows saved state without tab text when no other tabs are open', () => {
    renderWithStatus({ persistence: 'saved', peers: 0 });

    const status = screen.getByRole('status');
    const button = screen.getByRole('button', { name: 'Saved locally' });
    expect(visibleText(button)).toBe('Saved locally');
    expect(status).toHaveTextContent(/^Saved locally$/);

    fireEvent.click(button);
    expect(screen.getByText('Changes are saved in this browser as you type.')).toBeInTheDocument();
  });

  it('shows error state without tab text when no other tabs are open', () => {
    renderWithStatus({ persistence: 'error', peers: 0 });

    const status = screen.getByRole('status');
    const button = screen.getByRole('button', { name: 'Save failed' });
    expect(visibleText(button)).toBe('Save failed');
    expect(status).toHaveTextContent(/^Save failed$/);

    fireEvent.click(button);
    expect(screen.getByText('Changes could not be saved in this browser.')).toBeInTheDocument();
  });

  it('uses singular wording when one other tab is open', () => {
    renderWithStatus({ persistence: 'saved', peers: 1 });

    const status = screen.getByRole('status');
    const button = screen.getByRole('button', { name: 'Saved locally, 1 other tab open' });
    expect(visibleText(button)).toBe('Saved locally+1 other tab open');
    expect(status).toHaveTextContent(/^Saved locally, 1 other tab open$/);

    fireEvent.click(button);
    expect(
      screen.getByText('Changes are saved in this browser as you type, and synced with 1 other tab.'),
    ).toBeInTheDocument();
  });

  it('uses plural wording when several other tabs are open', () => {
    renderWithStatus({ persistence: 'saved', peers: 3 });

    const status = screen.getByRole('status');
    const button = screen.getByRole('button', { name: 'Saved locally, 3 other tabs open' });
    expect(visibleText(button)).toBe('Saved locally+3 other tabs open');
    expect(status).toHaveTextContent(/^Saved locally, 3 other tabs open$/);

    fireEvent.click(button);
    expect(
      screen.getByText('Changes are saved in this browser as you type, and synced with 3 other tabs.'),
    ).toBeInTheDocument();
  });

  it('combines peer count with loading and error states', () => {
    const { rerender } = renderWithStatus({ persistence: 'loading', peers: 2 });

    const status = screen.getByRole('status');
    const button = screen.getByRole('button', { name: 'Loading…, 2 other tabs open' });
    expect(status).toHaveTextContent(/^Loading…, 2 other tabs open$/);
    fireEvent.click(button);
    expect(
      screen.getByText('Loading your saved document from this browser while connected to 2 other tabs.'),
    ).toBeInTheDocument();

    mockUseEditor.mockReturnValue({
      syncStatus: { persistence: 'error', peers: 1 },
    });
    rerender(<SyncStatusBadge />);

    expect(
      screen.getByText('Changes could not be saved in this browser, though edits are synced with 1 other tab.'),
    ).toBeInTheDocument();
    fireEvent.click(button);
    expect(status).toHaveTextContent(/^Save failed, 1 other tab open$/);
  });

  it('uses distinct icons for each persistence state', () => {
    const { rerender } = renderWithStatus({ persistence: 'loading', peers: 0 });
    const loadingIcon = screen.getByRole('button').querySelector('svg')?.innerHTML;

    mockUseEditor.mockReturnValue({
      syncStatus: { persistence: 'saved', peers: 0 },
    });
    rerender(<SyncStatusBadge />);
    const savedIcon = screen.getByRole('button').querySelector('svg')?.innerHTML;

    mockUseEditor.mockReturnValue({
      syncStatus: { persistence: 'error', peers: 0 },
    });
    rerender(<SyncStatusBadge />);
    const errorIcon = screen.getByRole('button').querySelector('svg')?.innerHTML;

    expect(loadingIcon).toBeTruthy();
    expect(savedIcon).toBeTruthy();
    expect(errorIcon).toBeTruthy();
    expect(new Set([loadingIcon, savedIcon, errorIcon]).size).toBe(3);
  });

  it('keeps one visually hidden status live region separate from the button', () => {
    renderWithStatus({ persistence: 'saved', peers: 2 });

    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(1);
    const status = statuses[0]!;
    const button = screen.getByRole('button', { name: 'Saved locally, 2 other tabs open' });
    expect(status).toHaveClass('sr-only');
    expect(status).not.toContainElement(button);
    expect(button).not.toContainElement(status);
    expect(button).not.toHaveAttribute('title');
  });

  it('announces a change once while the explanation is open', () => {
    const { rerender } = renderWithStatus({ persistence: 'saved', peers: 0 });
    const status = screen.getByRole('status');
    const button = screen.getByRole('button');
    fireEvent.click(button);

    mockUseEditor.mockReturnValue({ syncStatus: { persistence: 'saved', peers: 1 } });
    rerender(<SyncStatusBadge />);
    // The panel is in a live region itself.
    expect(screen.getByText(/synced with 1 other tab/).closest('[aria-live="polite"]')).not.toBeNull();
    expect(status).toHaveTextContent(/^Saved locally$/);
    expect(button).toHaveAccessibleName('Saved locally, 1 other tab open');

    fireEvent.click(button);
    expect(status).toHaveTextContent(/^Saved locally, 1 other tab open$/);

    // Opened again, it starts from what was announced last.
    fireEvent.click(button);
    expect(status).toHaveTextContent(/^Saved locally, 1 other tab open$/);
  });
});
