/**
 * The composition root of the editor: one Y.Doc, connected to its sync
 * providers, edited through one EditorStore. Created once per page, outside
 * React, so StrictMode's double mount never opens a second connection.
 */
import * as Y from 'yjs';
import { DEFAULT_ROOM, connectDoc, defaultProviders } from '../sync';
import type { ProviderFactory } from '../sync';
import { EditorStore } from './store';

export interface EditorSessionOptions {
  /** The document to open. Defaults to DEFAULT_ROOM. */
  readonly room?: string;
  /** Defaults to IndexedDB persistence plus tab sync. */
  readonly providers?: readonly ProviderFactory[];
}

export interface EditorSession {
  readonly store: EditorStore;
  /**
   * Resolves once local storage has loaded (or failed to) and the store has
   * its first block. Stays pending if the session is destroyed first.
   */
  readonly whenLoaded: Promise<void>;
  /** Disconnect every provider and release the store and the doc. Safe to call twice. */
  destroy(): void;
}

export function createEditorSession(options: EditorSessionOptions = {}): EditorSession {
  const doc = new Y.Doc();
  const connection = connectDoc(doc, options.room ?? DEFAULT_ROOM, options.providers ?? defaultProviders);
  // Until storage has loaded, the store doesn't create the first block, so it can't conflict
  // with the stored document. Blocks from another open tab may show before that.
  const store = new EditorStore({ doc, waitForLoad: true, syncStatus: connection.status });
  const unsubscribe = connection.onStatusChange((status) => {
    store.setSyncStatus(status);
  });
  let destroyed = false;
  const whenLoaded = new Promise<void>((resolve) => {
    void connection.whenLoaded.then(() => {
      if (destroyed) return;
      store.markLoaded();
      resolve();
    });
  });

  return {
    store,
    whenLoaded,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe();
      connection.destroy();
      store.destroy();
      doc.destroy();
    },
  };
}
