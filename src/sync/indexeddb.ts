/**
 * Persists a Y.Doc in IndexedDB with y-indexeddb. The database is named after
 * the room. Every update, local or remote, is stored; the stored updates are
 * applied to the doc when the provider starts.
 *
 * y-indexeddb doesn't report failures, so this watches the database itself.
 * After one, the status stays 'error' until the page is loaded again: later
 * updates can't be applied without the one that was lost.
 */
import { IndexeddbPersistence } from 'y-indexeddb';
import type * as Y from 'yjs';
import type { DocProvider, ProviderFactory, ProviderStatus } from './types';

export class IndexedDbProvider implements DocProvider {
  readonly kind = 'persistence';
  /** Resolves once the stored document has been applied; rejects if IndexedDB can't be opened or read. */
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
      this.whenSynced = this.load(persistence);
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

  private load(persistence: IndexeddbPersistence): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const fail = (cause?: unknown) => {
        this.setStatus('error');
        reject(new Error('The database stopped working', { cause }));
      };
      const stop = () => {
        fail();
        // Writing to a closed database would throw inside Yjs and stop the document from updating.
        persistence.destroy().catch(() => undefined);
      };
      persistence.whenSynced.then(() => {
        if (this.status === 'connecting') this.setStatus('connected');
        resolve();
      }, fail);
      // whenSynced never settles when the database fails to open.
      persistence._db.then((db) => {
        // A failed write, e.g. a full disk. Before the document has loaded, saving a new one could replace it.
        db.addEventListener('abort', () => (persistence.synced ? fail() : stop()));
        // The browser closed the database, or it is being deleted.
        db.addEventListener('close', stop);
        db.addEventListener('versionchange', stop);
      }, fail);
    });
  }

  private setStatus(status: ProviderStatus): void {
    if (this.destroyed || status === this.status) return;
    this.status = status;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Stores the document in this browser's IndexedDB. */
export const indexedDbProvider: ProviderFactory = (doc, room) => new IndexedDbProvider(doc, room);
