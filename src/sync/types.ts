/**
 * SHARED CONTRACT: sync and persistence.
 *
 * Providers attach a Y.Doc to storage (IndexedDB) or to other peers
 * (BroadcastChannel today, WebSocket later). The editor only depends on
 * DocProvider, so a new transport is a new ProviderFactory and nothing else.
 * Do not change this file without an entry in docs/DECISIONS.md.
 */
import type * as Y from 'yjs';

export type ProviderStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface DocProvider {
  /** 'persistence' stores the doc locally; 'network' syncs it with peers. */
  readonly kind: 'persistence' | 'network';
  /** Resolves once the provider has loaded or exchanged its initial state. */
  readonly whenSynced: Promise<void>;
  getStatus(): ProviderStatus;
  /** Number of connected remote peers. Always 0 for persistence providers. */
  getPeerCount(): number;
  /** Called whenever status or peer count changes. Returns an unsubscribe function. */
  onChange(listener: () => void): () => void;
  destroy(): void;
}

/** Creates a provider for one document. `room` identifies the document. */
export type ProviderFactory = (doc: Y.Doc, room: string) => DocProvider;

/** Document-level sync state, shown in the UI. */
export interface SyncStatus {
  /** 'loading' until local storage has been read; 'error' if it failed. */
  readonly persistence: 'loading' | 'saved' | 'error';
  /** Other tabs (later: other users) currently connected to this document. */
  readonly peers: number;
}
