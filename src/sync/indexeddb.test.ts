import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexeddbPersistence } from 'y-indexeddb';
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

function texts(doc: Y.Doc): string[] {
  return getBlocks(doc).map((block) => block.text);
}

afterEach(() => {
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
