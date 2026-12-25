/**
 * Persists a Y.Doc in IndexedDB with y-indexeddb. The database is named after
 * the room. Every update, local or remote, is stored; the stored updates are
 * applied to the doc when the provider starts.
 */
import { IndexeddbPersistence } from 'y-indexeddb';
import type * as Y from 'yjs';
import type { DocProvider, ProviderFactory, ProviderStatus } from './types';

export class IndexedDbProvider implements DocProvider {
  readonly kind = 'persistence';
  /** Resolves once the stored document has been applied; rejects if IndexedDB can't be opened. */
  readonly whenSynced: Promise<void>;

  private readonly persistence: IndexeddbPersistence | null;
  private readonly listeners = new Set<() => void>();
  private status: ProviderStatus = 'connecting';
  private destroyed = false;

  constructor(doc: Y.Doc, room: string) {
    let persistence: IndexeddbPersistence | null = null;
    try {
      if (typeof indexedDB === 'undefined') throw new Error('indexedDB is undefined');
      persistence = new IndexeddbPersistence(room, doc);
      this.whenSynced = whenLoaded(persistence);
      this.whenSynced.then(
        () => this.setStatus('connected'),
        () => this.setStatus('error'),
      );
    } catch (error) {
      // Missing, or blocked by the browser's privacy settings: edit without saving.
      this.status = 'error';
      this.whenSynced = Promise.reject(new Error('IndexedDB is not available', { cause: error }));
    }
    this.persistence = persistence;
    // Callers observe the rejection through whenSynced; don't report it as unhandled here.
    this.whenSynced.catch(() => undefined);
  }

  getStatus(): ProviderStatus {
    return this.status;
  }

  getPeerCount(): number {
    return 0;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  destroy(): void {
    if (this.destroyed) return;
    // Pending writes still complete: IndexedDB closes the database after them.
    // It rejects when the database never opened, which whenSynced has already reported.
    this.persistence?.destroy().catch(() => undefined);
    this.setStatus('disconnected');
    this.destroyed = true;
    this.listeners.clear();
  }

  private setStatus(status: ProviderStatus): void {
    if (this.destroyed || status === this.status) return;
    this.status = status;
    for (const listener of [...this.listeners]) listener();
  }
}

/**
 * y-indexeddb's whenSynced never settles when the database fails to open, so
 * also watch the open request (`_db`) for that failure.
 */
function whenLoaded(persistence: IndexeddbPersistence): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    persistence.whenSynced.then(() => resolve(), reject);
    persistence._db.catch(reject);
  });
}

/** Stores the document in this browser's IndexedDB. */
export const indexedDbProvider: ProviderFactory = (doc, room) => new IndexedDbProvider(doc, room);
