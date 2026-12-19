/**
 * Attaches a set of providers to one document and combines their state into
 * a single SyncStatus. Providers are created by factories, so a new transport
 * (for example WebSocket) is one more factory in the list passed here.
 */
import type * as Y from 'yjs';
import type { DocProvider, ProviderFactory, SyncStatus } from './types';

export interface DocConnection {
  /** The current status. A new object each time it changes, so it can be compared by reference. */
  readonly status: SyncStatus;
  /**
   * Resolves once local storage has been read or has failed to load, so the
   * caller knows the stored document is in place. Never rejects; stays
   * pending if the connection is destroyed before storage has loaded.
   */
  readonly whenLoaded: Promise<void>;
  /** Called with the new status whenever it changes. Returns an unsubscribe function. */
  onStatusChange(listener: (status: SyncStatus) => void): () => void;
  /** Detaches and destroys every provider. The doc itself is left intact. */
  destroy(): void;
}

type LoadState = SyncStatus['persistence'];

export function connectDoc(doc: Y.Doc, room: string, factories: readonly ProviderFactory[]): DocConnection {
  const providers = createProviders(doc, room, factories);
  const persistence = providers.filter((provider) => provider.kind === 'persistence');
  const network = providers.filter((provider) => provider.kind === 'network');
  const listeners = new Set<(status: SyncStatus) => void>();
  let loadState: LoadState = 'loading';
  let destroyed = false;

  const computeStatus = (): SyncStatus =>
    Object.freeze({
      persistence: persistenceState(persistence, loadState),
      peers: peerCount(network),
    });

  let status = computeStatus();

  const update = (): void => {
    if (destroyed) return;
    const next = computeStatus();
    if (next.persistence === status.persistence && next.peers === status.peers) return;
    status = next;
    for (const listener of [...listeners]) listener(status);
  };

  const unsubscribes = providers.map((provider) => provider.onChange(update));

  const whenLoaded = Promise.all(persistence.map((provider) => provider.whenSynced)).then(
    () => {
      loadState = 'saved';
      update();
    },
    () => {
      loadState = 'error';
      update();
    },
  );

  return {
    get status() {
      return status;
    },
    whenLoaded,
    onStatusChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      listeners.clear();
      for (const unsubscribe of unsubscribes) unsubscribe();
      for (const provider of providers) provider.destroy();
    },
  };
}

/** Create every provider; if one factory throws, destroy the ones already created. */
function createProviders(doc: Y.Doc, room: string, factories: readonly ProviderFactory[]): DocProvider[] {
  const providers: DocProvider[] = [];
  try {
    for (const factory of factories) providers.push(factory(doc, room));
  } catch (error) {
    for (const provider of providers) provider.destroy();
    throw error;
  }
  return providers;
}

function persistenceState(providers: readonly DocProvider[], loadState: LoadState): LoadState {
  if (providers.some((provider) => provider.getStatus() === 'error')) return 'error';
  return loadState;
}

/**
 * The largest peer count of any network provider. Counts are not summed:
 * another tab can be reachable over more than one transport (BroadcastChannel
 * and, later, WebSocket) and must not be counted twice.
 */
function peerCount(providers: readonly DocProvider[]): number {
  return providers.reduce((max, provider) => Math.max(max, provider.getPeerCount()), 0);
}
