import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { ensureRootBlock, getBlocks, setText } from '../model';
import { createBroadcastProvider } from './broadcast';
import { connectDoc } from './connect';
import { indexedDbProvider } from './indexeddb';
import type { DocProvider, ProviderFactory, ProviderStatus } from './types';

/** A provider whose load, status and peers are driven by the test. */
class FakeProvider implements DocProvider {
  readonly whenSynced: Promise<void>;
  destroyed = false;
  private status: ProviderStatus = 'connecting';
  private peers = 0;
  private readonly listeners = new Set<() => void>();
  private settle: { resolve: () => void; reject: (error: Error) => void } | undefined;

  constructor(readonly kind: DocProvider['kind']) {
    this.whenSynced = new Promise<void>((resolve, reject) => {
      this.settle = { resolve, reject };
    });
    this.whenSynced.catch(() => undefined);
  }

  getStatus(): ProviderStatus {
    return this.status;
  }

  getPeerCount(): number {
    return this.peers;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  destroy(): void {
    this.destroyed = true;
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  load(): void {
    this.settle?.resolve();
  }

  fail(): void {
    this.settle?.reject(new Error('load failed'));
  }

  update(change: { status?: ProviderStatus; peers?: number }): void {
    this.status = change.status ?? this.status;
    this.peers = change.peers ?? this.peers;
    for (const listener of [...this.listeners]) listener();
  }
}

function factoryFor(provider: FakeProvider): ProviderFactory {
  return () => provider;
}

function setup() {
  const storage = new FakeProvider('persistence');
  const tabs = new FakeProvider('network');
  const remote = new FakeProvider('network');
  const connection = connectDoc(new Y.Doc(), 'room', [storage, tabs, remote].map(factoryFor));
  const onStatusChange = vi.fn();
  connection.onStatusChange(onStatusChange);
  return { storage, tabs, remote, connection, onStatusChange };
}

describe('connectDoc', () => {
  it('passes the doc and room to every factory', () => {
    const doc = new Y.Doc();
    const factory = vi.fn<ProviderFactory>(() => new FakeProvider('network'));
    connectDoc(doc, 'my-room', [factory, factory]).destroy();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(factory).toHaveBeenCalledWith(doc, 'my-room');
  });

  it('is loading until local storage has loaded, then saved', async () => {
    const { storage, connection, onStatusChange } = setup();
    expect(connection.status).toEqual({ persistence: 'loading', peers: 0 });

    storage.load();
    await connection.whenLoaded;

    expect(connection.status).toEqual({ persistence: 'saved', peers: 0 });
    expect(onStatusChange).toHaveBeenCalledExactlyOnceWith(connection.status);
  });

  it('waits for every persistence provider', async () => {
    const first = new FakeProvider('persistence');
    const second = new FakeProvider('persistence');
    const connection = connectDoc(new Y.Doc(), 'room', [factoryFor(first), factoryFor(second)]);

    first.load();
    await Promise.resolve();
    expect(connection.status.persistence).toBe('loading');

    second.load();
    await connection.whenLoaded;
    expect(connection.status.persistence).toBe('saved');
  });

  it('is saved once loaded when there is no persistence provider', async () => {
    const connection = connectDoc(new Y.Doc(), 'room', [factoryFor(new FakeProvider('network'))]);
    await connection.whenLoaded;
    expect(connection.status.persistence).toBe('saved');
  });

  it('reports a failed load as an error and still resolves whenLoaded', async () => {
    const { storage, connection } = setup();
    storage.fail();
    await expect(connection.whenLoaded).resolves.toBeUndefined();
    expect(connection.status.persistence).toBe('error');
  });

  it('reports an error when a persistence provider is in the error state', () => {
    const { storage, connection } = setup();
    storage.update({ status: 'error' });
    expect(connection.status.persistence).toBe('error');
  });

  it('takes the largest peer count of the network providers', () => {
    const { tabs, remote, connection, onStatusChange } = setup();

    tabs.update({ peers: 2 });
    expect(connection.status.peers).toBe(2);
    remote.update({ peers: 3 });
    expect(connection.status.peers).toBe(3);
    remote.update({ peers: 0 });
    expect(connection.status.peers).toBe(2);
    expect(onStatusChange).toHaveBeenCalledTimes(3);
  });

  it('keeps the same status object while nothing visible changes', () => {
    const { tabs, connection, onStatusChange } = setup();
    const before = connection.status;

    tabs.update({ status: 'connected' });

    expect(connection.status).toBe(before);
    expect(onStatusChange).not.toHaveBeenCalled();
    expect(Object.isFrozen(before)).toBe(true);
  });

  it('stops notifying a listener after it unsubscribes', () => {
    const { tabs, connection } = setup();
    const listener = vi.fn();
    const unsubscribe = connection.onStatusChange(listener);
    unsubscribe();

    tabs.update({ peers: 1 });

    expect(connection.status.peers).toBe(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('destroys every provider and stops reporting changes', async () => {
    const { storage, tabs, remote, connection, onStatusChange } = setup();

    connection.destroy();
    storage.load();
    await Promise.resolve();
    tabs.update({ peers: 1 });

    expect([storage, tabs, remote].map((provider) => provider.destroyed)).toEqual([true, true, true]);
    expect([storage, tabs, remote].map((provider) => provider.listenerCount)).toEqual([0, 0, 0]);
    expect(onStatusChange).not.toHaveBeenCalled();
    expect(connection.status).toEqual({ persistence: 'loading', peers: 0 });
  });

  it('destroys the providers already created when a factory throws', () => {
    const created = new FakeProvider('persistence');
    const failing: ProviderFactory = () => {
      throw new Error('no transport');
    };

    expect(() => connectDoc(new Y.Doc(), 'room', [factoryFor(created), failing])).toThrow('no transport');
    expect(created.destroyed).toBe(true);
  });

  it.runIf(typeof BroadcastChannel === 'function')(
    'loads from IndexedDB and syncs two tabs with the real providers',
    async () => {
      const room = `connect-${crypto.randomUUID()}`;
      const factories = [indexedDbProvider, createBroadcastProvider({ lifecycleTarget: null })];
      const docA = new Y.Doc();
      const docB = new Y.Doc();
      const a = connectDoc(docA, room, factories);
      try {
        await a.whenLoaded;
        expect(a.status).toEqual({ persistence: 'saved', peers: 0 });
        ensureRootBlock(docA);
        setText(docA, 'root', 'typed in tab A');

        const b = connectDoc(docB, room, factories);
        try {
          await b.whenLoaded;
          expect(b.status.persistence).toBe('saved');
          await vi.waitFor(() => {
            expect(a.status.peers).toBe(1);
            expect(b.status.peers).toBe(1);
          });
          setText(docB, 'root', 'typed in tab B');
          await vi.waitFor(() => {
            expect(getBlocks(docA).map((block) => block.text)).toEqual(['typed in tab B']);
          });
        } finally {
          b.destroy();
        }
        await vi.waitFor(() => {
          expect(a.status.peers).toBe(0);
        });
      } finally {
        a.destroy();
      }
    },
  );
});
