/**
 * Persists a Y.Doc in IndexedDB with y-indexeddb. The database is named after
 * the room. Every update, local or remote, is stored; the stored updates are
 * applied to the doc when the provider starts.
 *
 * y-indexeddb doesn't report failures, so this watches the database itself.
 * After one, the status stays 'error' until the page is loaded again: later
 * updates can't be applied without the one that was lost.
 */
import { IndexeddbPersistence, PREFERRED_TRIM_SIZE, fetchUpdates, storeState } from 'y-indexeddb';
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
  /** Rejects whenSynced; does nothing once the document has loaded. */
  private failLoading: (cause?: unknown) => void = () => undefined;

  constructor(doc: Y.Doc, room: string) {
    let persistence: IndexeddbPersistence | null = null;
    try {
      if (typeof indexedDB === 'undefined') throw new Error('indexedDB is undefined');
      persistence = new IndexeddbPersistence(room, doc);
      this.commitRightAway(persistence);
      this.whenSynced = this.load(persistence);
    } catch (error) {
      // Missing, or blocked by the browser's privacy settings: edit without saving.
      this.status = 'error';
      this.whenSynced = Promise.reject(new Error('IndexedDB is not available', { cause: error }));
    }
    this.persistence = persistence;
    window.addEventListener('pageshow', this.handlePageShow);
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
    window.removeEventListener('pageshow', this.handlePageShow);
    // Pending writes still complete: IndexedDB closes the database after them.
    // It rejects when the database never opened, which whenSynced has already reported.
    this.persistence?.destroy().catch(() => undefined);
    this.setStatus('disconnected');
    this.destroyed = true;
    this.listeners.clear();
  }

  private load(persistence: IndexeddbPersistence): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.failLoading = (cause) => {
        reject(new Error('The database stopped working', { cause }));
      };
      const fail = (cause?: unknown) => {
        this.setStatus('error');
        this.failLoading(cause);
      };
      const stop = () => {
        this.stopSaving(persistence);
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

  /**
   * Replace the way y-indexeddb stores an update. It leaves the commit to the
   * browser, which drops the write when the page closes right after an edit.
   * This relies on private fields, so package.json pins the exact version.
   */
  private commitRightAway(persistence: IndexeddbPersistence): void {
    const { doc } = persistence;
    doc.off('update', persistence._storeUpdate);
    persistence._storeUpdate = (update, origin) => {
      // What was read from the database is already in it. Before it is open, nothing can be stored: loading stores it all.
      if (!persistence.db || origin === persistence) return;
      try {
        const transaction = persistence.db.transaction('updates', 'readwrite');
        transaction.objectStore('updates').add(update);
        transaction.commit();
      } catch {
        // The browser closed the database but hasn't said so yet. Throwing here, inside Yjs, would also stop the
        // providers after this one from getting the update.
        this.stopSaving(persistence);
        return;
      }
      // As y-indexeddb does: once there are many updates, merge them after a pause.
      if (++persistence._dbsize < PREFERRED_TRIM_SIZE) return;
      clearTimeout(persistence._storeTimeoutId as number | undefined);
      persistence._storeTimeoutId = window.setTimeout(() => {
        persistence._storeTimeoutId = null;
        void this.merge(persistence);
      }, persistence._storeTimeout);
    };
    doc.on('update', persistence._storeUpdate);
  }

  /** A page restored from the back/forward cache reads what other tabs stored meanwhile; they may be closed by now. */
  private readonly handlePageShow = (event: PageTransitionEvent): void => {
    // Before 'connected' the document is still loading; after an error the database may be closed.
    if (event.persisted && this.status === 'connected' && this.persistence) void this.readAgain(this.persistence);
  };

  private async readAgain(persistence: IndexeddbPersistence): Promise<void> {
    try {
      await fetchUpdates(persistence);
    } catch {
      this.setStatus('error');
    }
  }

  private async merge(persistence: IndexeddbPersistence): Promise<void> {
    try {
      // Covers reading the updates. When writing the merged one fails, the database reports an abort.
      await storeState(persistence, false);
    } catch {
      this.setStatus('error');
    }
  }

  private stopSaving(persistence: IndexeddbPersistence): void {
    this.setStatus('error');
    // Once destroyed, y-indexeddb never says that it has loaded.
    this.failLoading();
    persistence.destroy().catch(() => undefined);
  }

  private setStatus(status: ProviderStatus): void {
    if (this.destroyed || status === this.status) return;
    this.status = status;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Stores the document in this browser's IndexedDB. */
export const indexedDbProvider: ProviderFactory = (doc, room) => new IndexedDbProvider(doc, room);
