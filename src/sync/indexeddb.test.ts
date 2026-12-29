import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexeddbPersistence, PREFERRED_TRIM_SIZE } from 'y-indexeddb';
import * as Y from 'yjs';
import { ensureRootBlock, getBlocks, insertBlock, setText } from '../model';
import { IndexedDbProvider } from './indexeddb';

let roomCount = 0;
const providers: IndexedDbProvider[] = [];

/** A fresh database for each test. */
function nextRoom(): string {
  roomCount += 1;
  return `idb-test-${String(roomCount)}`;
}

function open(doc: Y.Doc, room: string): IndexedDbProvider {
  const provider = new IndexedDbProvider(doc, room);
  providers.push(provider);
  return provider;
}

/** Open the stored document of `room` in a new doc, like a page reload. */
async function reload(room: string): Promise<Y.Doc> {
  const doc = new Y.Doc();
  await open(doc, room).whenSynced;
  return doc;
}

/** How many updates the database of `room` holds. */
function countUpdates(room: string): Promise<number> {
  return new Promise((resolve) => {
    const opening = indexedDB.open(room);
    opening.onsuccess = () => {
      const counting = opening.result.transaction('updates').objectStore('updates').count();
      counting.onsuccess = () => {
        opening.result.close();
        resolve(counting.result);
      };
    };
  });
}

function texts(doc: Y.Doc): string[] {
  return getBlocks(doc).map((block) => block.text);
}

/** Make the next write of an update fail: its transaction aborts, as it does later on when the disk is full. */
function failNextWrite(): void {
  vi.spyOn(IDBTransaction.prototype, 'commit').mockImplementationOnce(function (this: IDBTransaction) {
    this.abort();
  });
}

/** Make the database throw when used, as it does once the browser has closed it, but send no close event. */
function closeSilently(): void {
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
    throw new DOMException('The database connection is closing', 'InvalidStateError');
  });
}

/** Make the next read of the stored updates fail. */
function failNextRead(): void {
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementationOnce(function (this: IDBObjectStore) {
    this.transaction.abort();
    // Never settles, so y-indexeddb, which ignores failed reads, leaves no unhandled rejection in the test.
    return {} as IDBRequest<unknown[]>;
  });
}

function docWithText(text: string): Y.Doc {
  const doc = new Y.Doc();
  ensureRootBlock(doc);
  setText(doc, 'root', text);
  return doc;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const provider of providers.splice(0)) provider.destroy();
  vi.unstubAllGlobals();
});

describe('IndexedDbProvider', () => {
  it('is a persistence provider with no peers', () => {
    const provider = open(new Y.Doc(), nextRoom());
    expect(provider.kind).toBe('persistence');
    expect(provider.getPeerCount()).toBe(0);
  });

  it('is connecting until the stored document has loaded, then connected', async () => {
    const provider = open(new Y.Doc(), nextRoom());
    const onChange = vi.fn();
    provider.onChange(onChange);
    expect(provider.getStatus()).toBe('connecting');

    await provider.whenSynced;

    expect(provider.getStatus()).toBe('connected');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('round-trips edits through IndexedDB', async () => {
    const room = nextRoom();
    const doc = new Y.Doc();
    const provider = open(doc, room);
    await provider.whenSynced;

    ensureRootBlock(doc);
    setText(doc, 'root', 'first');
    insertBlock(doc, 'root', { type: 'todo' }, 'second', { generateId: () => 'b2' });
    provider.destroy();

    expect(texts(await reload(room))).toEqual(['first', 'second']);
  });

  it('commits every update right away, so a page that closes keeps it', async () => {
    const doc = new Y.Doc();
    await open(doc, nextRoom()).whenSynced;
    const add = vi.spyOn(IDBObjectStore.prototype, 'add');
    const commit = vi.spyOn(IDBTransaction.prototype, 'commit');
    ensureRootBlock(doc);
    setText(doc, 'root', 'a');
    expect(add).toHaveBeenCalledTimes(2);
    expect(commit.mock.contexts).toEqual(add.mock.contexts.map((store) => (store as IDBObjectStore).transaction));
  });

  it('merges the stored updates once there are many', async () => {
    const room = nextRoom();
    const doc = docWithText('');
    await open(doc, room).whenSynced;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let i = 0; i <= PREFERRED_TRIM_SIZE; i++) setText(doc, 'root', String(i));
    expect(vi.getTimerCount()).toBe(1);
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    await vi.waitFor(async () => {
      expect(await countUpdates(room)).toBe(1);
    });
    expect(texts(await reload(room))).toEqual([String(PREFERRED_TRIM_SIZE)]);
  });

  describe('when the page returns from the back/forward cache', () => {
    function returnToPage(persisted = true): void {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
    }

    /** Edit the stored document in another tab, which then closes. */
    async function editElsewhere(room: string, text: string): Promise<void> {
      const other = new Y.Doc();
      const provider = open(other, room);
      await provider.whenSynced;
      setText(other, 'root', text);
      provider.destroy();
    }

    it('loads what another tab stored meanwhile, without storing it again', async () => {
      const room = nextRoom();
      const doc = docWithText('hello');
      const provider = open(doc, room);
      await provider.whenSynced;
      await editElsewhere(room, 'hello world');
      expect(texts(doc)).toEqual(['hello']);
      const add = vi.spyOn(IDBObjectStore.prototype, 'add');

      returnToPage();
      await vi.waitFor(() => {
        expect(texts(doc)).toEqual(['hello world']);
      });
      expect(add).not.toHaveBeenCalled();
      expect(provider.getStatus()).toBe('connected');
    });

    it('reports an error when that fails', async () => {
      const provider = open(docWithText('hello'), nextRoom());
      await provider.whenSynced;
      failNextRead();
      returnToPage();
      await vi.waitFor(() => {
        expect(provider.getStatus()).toBe('error');
      });
    });

    it('reports an error when the browser has closed the database', async () => {
      const doc = docWithText('hello');
      const provider = open(doc, nextRoom());
      await provider.whenSynced;
      closeSilently();
      returnToPage();
      expect(provider.getStatus()).toBe('error');
      expect(() => {
        setText(doc, 'root', 'still editable');
      }).not.toThrow();
    });

    it('stops listening after destroy', async () => {
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      const provider = open(new Y.Doc(), nextRoom());
      await provider.whenSynced;
      provider.destroy();
      const added = add.mock.calls.filter(([type]) => type === 'pageshow');
      expect(added).toHaveLength(1);
      expect(remove.mock.calls).toContainEqual(added[0]);
    });

    it('reads nothing on a normal page load, before the document has loaded, after an error or after destroy', async () => {
      const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll');
      const doc = docWithText('hello');
      const provider = open(doc, nextRoom());
      returnToPage();
      await provider.whenSynced;
      returnToPage(false);
      expect(getAll).toHaveBeenCalledTimes(1);

      failNextWrite();
      setText(doc, 'root', 'not stored');
      await vi.waitFor(() => {
        expect(provider.getStatus()).toBe('error');
      });
      returnToPage();
      provider.destroy();
      returnToPage();
      expect(getAll).toHaveBeenCalledTimes(1);
    });
  });

  it('stores state the doc had before the provider was attached', async () => {
    const room = nextRoom();
    const doc = new Y.Doc();
    ensureRootBlock(doc);
    setText(doc, 'root', 'written before opening');
    const provider = open(doc, room);
    await provider.whenSynced;
    provider.destroy();

    expect(texts(await reload(room))).toEqual(['written before opening']);
  });

  it('stops storing updates after destroy', async () => {
    const room = nextRoom();
    const doc = new Y.Doc();
    const provider = open(doc, room);
    await provider.whenSynced;
    ensureRootBlock(doc);
    setText(doc, 'root', 'kept');
    const onChange = vi.fn();
    provider.onChange(onChange);

    provider.destroy();
    setText(doc, 'root', 'not stored');

    expect(provider.getStatus()).toBe('disconnected');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(texts(await reload(room))).toEqual(['kept']);
  });

  it('reports an error from the first failed write on', async () => {
    const doc = new Y.Doc();
    const provider = open(doc, nextRoom());
    await provider.whenSynced;
    ensureRootBlock(doc);
    const onChange = vi.fn();
    provider.onChange(onChange);

    failNextWrite();
    setText(doc, 'root', 'not stored');
    await vi.waitFor(() => {
      expect(provider.getStatus()).toBe('error');
    });
    // A later write that works doesn't bring the lost one back.
    setText(doc, 'root', 'stored');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(provider.getStatus()).toBe('error');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('rejects when the stored document cannot be read, and leaves it alone', async () => {
    const room = nextRoom();
    const stored = open(docWithText('stored'), room);
    await stored.whenSynced;
    stored.destroy();

    failNextRead();
    const doc = new Y.Doc();
    const provider = open(doc, room);
    await expect(provider.whenSynced).rejects.toThrow('The database stopped working');
    expect(provider.getStatus()).toBe('error');
    // A new first block must not replace the stored one.
    const add = vi.spyOn(IDBObjectStore.prototype, 'add');
    ensureRootBlock(doc);
    setText(doc, 'root', 'new');
    expect(add).not.toHaveBeenCalled();

    expect(texts(await reload(room))).toEqual(['stored']);
  });

  it.each([
    [
      'is deleted',
      (room: string) =>
        new Promise((resolve) => {
          indexedDB.deleteDatabase(room).onsuccess = resolve;
        }),
    ],
    [
      'is closed by the browser',
      (_room: string, db: IDBDatabase, onClose: () => void) => {
        db.close();
        onClose();
        return Promise.resolve();
      },
    ],
  ])('reports an error when the database %s, and editing goes on', async (_name, end) => {
    const room = nextRoom();
    const doc = new Y.Doc();
    const listen = vi.spyOn(IDBDatabase.prototype, 'addEventListener');
    const provider = open(doc, room);
    await provider.whenSynced;
    ensureRootBlock(doc);
    const onUpdate = vi.fn();
    doc.on('update', onUpdate);

    // The test database can't send a close event, so call its listener.
    const closing = listen.mock.calls.findIndex(([type]) => type === 'close');
    await end(room, listen.mock.contexts[closing] as IDBDatabase, listen.mock.calls[closing]?.[1] as () => void);

    expect(provider.getStatus()).toBe('error');
    setText(doc, 'root', 'one');
    setText(doc, 'root', 'two');
    expect(texts(doc)).toEqual(['two']);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('reports an error at the first edit after the database closed unnoticed, and editing goes on', async () => {
    const doc = docWithText('');
    const provider = open(doc, nextRoom());
    await provider.whenSynced;
    // Like the provider that syncs the other tabs, which is attached after this one.
    const onUpdate = vi.fn();
    doc.on('update', onUpdate);
    closeSilently();

    setText(doc, 'root', 'one');
    setText(doc, 'root', 'two');
    expect(provider.getStatus()).toBe('error');
    expect(texts(doc)).toEqual(['two']);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('ends loading with an error when the database closed unnoticed and an update arrives meanwhile', async () => {
    const doc = docWithText('');
    vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementationOnce(() => {
      closeSilently();
      // As from another tab.
      setText(doc, 'root', 'meanwhile');
      return {} as IDBRequest<unknown[]>;
    });
    const provider = open(doc, nextRoom());
    await expect(provider.whenSynced).rejects.toThrow('The database stopped working');
    expect(provider.getStatus()).toBe('error');
    expect(texts(doc)).toEqual(['meanwhile']);
  });

  it('reports an error when the database closed unnoticed before the updates are merged', async () => {
    const doc = docWithText('');
    const provider = open(doc, nextRoom());
    await provider.whenSynced;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let i = 0; i < PREFERRED_TRIM_SIZE; i++) setText(doc, 'root', String(i));
    closeSilently();
    vi.runOnlyPendingTimers();
    expect(provider.getStatus()).toBe('error');
  });

  it('leaves no unhandled rejection when destroyed after the database failed to open', () => {
    const closing = Promise.reject(new Error('no space left'));
    const handled = vi.spyOn(closing, 'catch');
    const destroy = vi.spyOn(IndexeddbPersistence.prototype, 'destroy').mockReturnValue(closing);
    open(new Y.Doc(), nextRoom()).destroy();
    destroy.mockRestore();
    expect(handled).toHaveBeenCalledTimes(1);
  });

  it('reports an error when IndexedDB is not available', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const provider = open(new Y.Doc(), nextRoom());

    expect(provider.getStatus()).toBe('error');
    await expect(provider.whenSynced).rejects.toThrow('IndexedDB is not available');
  });

  it('reports an error when the browser blocks IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
    const provider = open(new Y.Doc(), nextRoom());

    expect(provider.getStatus()).toBe('error');
    await expect(provider.whenSynced).rejects.toThrow('IndexedDB is not available');
    provider.destroy();
    expect(provider.getStatus()).toBe('disconnected');
  });
});
