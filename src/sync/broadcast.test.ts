import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { LOCAL_ORIGIN, ensureRootBlock, getBlocks, insertBlock, setText } from '../model';
import { BROADCAST_ORIGIN, BroadcastProvider } from './broadcast';
import type { BroadcastChannelLike } from './broadcast';

type MessageListener = (event: MessageEvent) => void;

/** A channel of the in-memory hub. Messages are queued until the hub is flushed. */
class MemoryChannel implements BroadcastChannelLike {
  readonly posted: Uint8Array[] = [];
  closed = false;
  private readonly listeners = new Set<MessageListener>();

  constructor(
    private readonly hub: ChannelHub,
    readonly name: string,
  ) {}

  postMessage(message: Uint8Array): void {
    if (this.closed) throw new Error('channel is closed');
    this.posted.push(message);
    this.hub.enqueue(this, message);
  }

  addEventListener(_type: 'message', listener: MessageListener): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'message', listener: MessageListener): void {
    this.listeners.delete(listener);
  }

  close(): void {
    this.closed = true;
  }

  deliver(data: Uint8Array): void {
    const event = new MessageEvent('message', { data: data.slice() });
    for (const listener of [...this.listeners]) listener(event);
  }
}

/**
 * Stands in for BroadcastChannel between tabs. Delivery happens only in
 * flush(), so tests control exactly when messages arrive.
 */
class ChannelHub {
  /** Also deliver each message to the channel that sent it. */
  echo = false;
  private readonly channels = new Set<MemoryChannel>();
  private readonly queue: { from: MemoryChannel; data: Uint8Array }[] = [];

  readonly createChannel = (name: string): MemoryChannel => {
    const channel = new MemoryChannel(this, name);
    this.channels.add(channel);
    return channel;
  };

  enqueue(from: MemoryChannel, data: Uint8Array): void {
    if (this.channels.has(from)) this.queue.push({ from, data });
  }

  /** Cut a channel off without closing it, like a tab that crashed or was frozen. */
  disconnect(channel: MemoryChannel): void {
    this.channels.delete(channel);
  }

  reconnect(channel: MemoryChannel): void {
    this.channels.add(channel);
  }

  flush(): void {
    for (let message = this.queue.shift(); message; message = this.queue.shift()) {
      for (const channel of this.channels) {
        const isSender = channel === message.from;
        if (channel.name !== message.from.name || channel.closed || (isSender && !this.echo)) continue;
        channel.deliver(message.data);
      }
    }
  }
}

interface Tab {
  readonly doc: Y.Doc;
  readonly provider: BroadcastProvider;
  readonly channel: MemoryChannel;
  readonly lifecycle: EventTarget;
}

const tabs: Tab[] = [];

function openTab(hub: ChannelHub, doc = new Y.Doc(), room = 'room'): Tab {
  let channel: MemoryChannel | undefined;
  const lifecycle = new EventTarget();
  const provider = new BroadcastProvider(doc, room, {
    createChannel: (name) => {
      channel = hub.createChannel(name);
      return channel;
    },
    lifecycleTarget: lifecycle,
  });
  if (!channel) throw new Error('no channel was opened');
  const tab = { doc, provider, channel, lifecycle };
  tabs.push(tab);
  return tab;
}

function texts(doc: Y.Doc): string[] {
  return getBlocks(doc).map((block) => block.text);
}

/** A doc with a root paragraph containing `text`. */
function docWith(text: string): Y.Doc {
  const doc = new Y.Doc();
  ensureRootBlock(doc);
  setText(doc, 'root', text);
  return doc;
}

afterEach(() => {
  for (const tab of tabs.splice(0)) tab.provider.destroy();
  vi.useRealTimers();
});

describe('BroadcastProvider', () => {
  it('is connected and synced as soon as it opens its channel', async () => {
    const tab = openTab(new ChannelHub());
    expect(tab.provider.kind).toBe('network');
    expect(tab.provider.getStatus()).toBe('connected');
    expect(tab.channel.name).toBe('room');
    await expect(tab.provider.whenSynced).resolves.toBeUndefined();
  });

  it('syncs state that existed before the second tab connected, in both directions', () => {
    const hub = new ChannelHub();
    const a = openTab(hub, docWith('from a'));
    hub.flush();

    const docB = new Y.Doc();
    insertBlock(docB, null, { type: 'paragraph' }, 'from b', { generateId: () => 'b1' });
    const b = openTab(hub, docB);
    hub.flush();

    expect(texts(a.doc)).toEqual(texts(b.doc));
    expect(texts(a.doc).sort()).toEqual(['from a', 'from b']);
  });

  it('converges on concurrent edits made after connecting', () => {
    const hub = new ChannelHub();
    const a = openTab(hub, docWith('hello'));
    const b = openTab(hub);
    hub.flush();

    setText(a.doc, 'root', 'hello world');
    setText(b.doc, 'root', 'oh hello');
    hub.flush();

    expect(texts(a.doc)).toEqual(texts(b.doc));
    expect(texts(a.doc)).toEqual(['oh hello world']);
  });

  it('syncs only within the same room', () => {
    const hub = new ChannelHub();
    openTab(hub, docWith('secret'), 'room-1');
    const other = openTab(hub, new Y.Doc(), 'room-2');
    hub.flush();

    expect(texts(other.doc)).toEqual([]);
    expect(other.provider.getPeerCount()).toBe(0);
  });

  it('applies remote updates with its own origin, outside the local undo history', () => {
    const hub = new ChannelHub();
    const a = openTab(hub, new Y.Doc());
    const b = openTab(hub, new Y.Doc());
    const undo = new Y.UndoManager([b.doc.getMap('blocks'), b.doc.getArray('order')], {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
    });
    const origins: unknown[] = [];
    b.doc.on('afterTransaction', (transaction: Y.Transaction) => origins.push(transaction.origin));
    hub.flush();

    insertBlock(a.doc, null, { type: 'paragraph' }, 'remote', { generateId: () => 'r1' });
    hub.flush();

    expect(texts(b.doc)).toEqual(['remote']);
    expect(origins).toContain(BROADCAST_ORIGIN);
    expect(undo.undoStack).toHaveLength(0);
    undo.destroy();
  });

  it('never sends remote updates back out', () => {
    const hub = new ChannelHub();
    const a = openTab(hub, new Y.Doc());
    const b = openTab(hub, new Y.Doc());
    hub.flush();
    const sentByB = b.channel.posted.length;

    insertBlock(a.doc, null, { type: 'paragraph' }, 'one', { generateId: () => 'x1' });
    setText(a.doc, 'x1', 'one two');
    hub.flush();

    expect(texts(b.doc)).toEqual(['one two']);
    expect(b.channel.posted).toHaveLength(sentByB);
  });

  it('ignores messages it sent itself', () => {
    const hub = new ChannelHub();
    hub.echo = true;
    const a = openTab(hub, docWith('alone'));
    const announced = a.channel.posted.length;
    hub.flush();

    // Without the sender check it would answer its own sync step 1 and awareness query.
    expect(a.channel.posted).toHaveLength(announced);
    expect(a.provider.getPeerCount()).toBe(0);
  });

  it('ignores malformed messages', () => {
    const hub = new ChannelHub();
    const a = openTab(hub, docWith('text'));
    hub.flush();

    expect(() => {
      a.channel.deliver(new Uint8Array([1, 2, 3]));
      a.channel.deliver(new Uint8Array());
    }).not.toThrow();
    expect(texts(a.doc)).toEqual(['text']);
  });

  it('counts peers from awareness and notifies on changes', () => {
    const hub = new ChannelHub();
    const a = openTab(hub);
    const onChange = vi.fn();
    a.provider.onChange(onChange);

    const b = openTab(hub);
    hub.flush();
    expect(a.provider.getPeerCount()).toBe(1);
    expect(b.provider.getPeerCount()).toBe(1);
    expect(onChange).toHaveBeenCalledTimes(1);

    const c = openTab(hub);
    hub.flush();
    expect([a, b, c].map((tab) => tab.provider.getPeerCount())).toEqual([2, 2, 2]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('stops notifying a listener after it unsubscribes', () => {
    const hub = new ChannelHub();
    const a = openTab(hub);
    const onChange = vi.fn();
    const unsubscribe = a.provider.onChange(onChange);
    unsubscribe();

    openTab(hub);
    hub.flush();

    expect(a.provider.getPeerCount()).toBe(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('drops a peer when its page is hidden and counts it again when the page is restored', () => {
    const hub = new ChannelHub();
    const a = openTab(hub, docWith('start'));
    const b = openTab(hub);
    hub.flush();
    expect(a.provider.getPeerCount()).toBe(1);

    b.lifecycle.dispatchEvent(new Event('pagehide'));
    hub.flush();
    expect(a.provider.getPeerCount()).toBe(0);

    // While the page is in the back/forward cache it misses updates.
    hub.disconnect(b.channel);
    setText(a.doc, 'root', 'changed while away');
    hub.flush();
    hub.reconnect(b.channel);
    expect(texts(b.doc)).toEqual(['start']);

    b.lifecycle.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    hub.flush();
    expect(a.provider.getPeerCount()).toBe(1);
    expect(texts(b.doc)).toEqual(['changed while away']);
  });

  it('removes its peer from other tabs on destroy and stops syncing', () => {
    const hub = new ChannelHub();
    const a = openTab(hub, docWith('shared'));
    const b = openTab(hub);
    hub.flush();
    const onChange = vi.fn();
    b.provider.onChange(onChange);

    b.provider.destroy();
    hub.flush();

    expect(b.provider.getStatus()).toBe('disconnected');
    expect(b.provider.getPeerCount()).toBe(0);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(b.channel.closed).toBe(true);
    expect(a.provider.getPeerCount()).toBe(0);

    setText(a.doc, 'root', 'after destroy');
    setText(b.doc, 'root', 'local only');
    hub.flush();
    expect(texts(b.doc)).toEqual(['local only']);
    expect(texts(a.doc)).toEqual(['after destroy']);
  });

  it('destroys itself with its doc', () => {
    const hub = new ChannelHub();
    const a = openTab(hub);
    const b = openTab(hub);
    hub.flush();

    b.doc.destroy();
    hub.flush();

    expect(b.provider.getStatus()).toBe('disconnected');
    expect(a.provider.getPeerCount()).toBe(0);
  });

  describe('peer timeout', () => {
    it('keeps live peers past the awareness timeout by renewing their state', () => {
      vi.useFakeTimers();
      const hub = new ChannelHub();
      const a = openTab(hub);
      openTab(hub);
      hub.flush();

      for (let elapsed = 0; elapsed < 120_000; elapsed += 5_000) {
        vi.advanceTimersByTime(5_000);
        hub.flush();
      }

      expect(a.provider.getPeerCount()).toBe(1);
    });

    it('keeps counting a hidden tab whose timers the browser slows down to once a minute', () => {
      vi.useFakeTimers();
      const hub = new ChannelHub();
      const a = openTab(hub);
      const setTimer = globalThis.setInterval;
      const slowed = vi
        .spyOn(globalThis, 'setInterval')
        .mockImplementation(((run: () => void, ms: number) => setTimer(run, Math.max(ms, 60_000))) as typeof setInterval);
      const hidden = openTab(hub);
      slowed.mockRestore();
      hub.flush();
      const onChange = vi.fn();
      a.provider.onChange(onChange);
      hidden.channel.posted.length = 0;

      for (let elapsed = 0; elapsed < 300_000; elapsed += 1_000) {
        vi.advanceTimersByTime(1_000);
        hub.flush();
      }

      expect(a.provider.getPeerCount()).toBe(1);
      expect(onChange).not.toHaveBeenCalled();
      // One answer for each of the other tab's messages at most, not an endless exchange.
      expect(hidden.channel.posted.length).toBeLessThanOrEqual(35);
    });

    it('drops a peer that stops responding without saying goodbye', () => {
      vi.useFakeTimers();
      const hub = new ChannelHub();
      const a = openTab(hub);
      const b = openTab(hub);
      hub.flush();
      expect(a.provider.getPeerCount()).toBe(1);

      hub.disconnect(b.channel);
      vi.advanceTimersByTime(20_000);
      hub.flush();
      expect(a.provider.getPeerCount()).toBe(1);

      vi.advanceTimersByTime(15_000);
      hub.flush();
      expect(a.provider.getPeerCount()).toBe(0);
    });

    it('uses the configured peer timeout', () => {
      vi.useFakeTimers();
      const hub = new ChannelHub();
      const a = new BroadcastProvider(new Y.Doc(), 'room', {
        createChannel: hub.createChannel,
        lifecycleTarget: null,
        peerTimeout: 3_000,
      });
      const b = openTab(hub);
      hub.flush();
      expect(a.getPeerCount()).toBe(1);

      hub.disconnect(b.channel);
      vi.advanceTimersByTime(3_000);
      expect(a.getPeerCount()).toBe(0);
      a.destroy();
    });

    it('counts a timed-out peer again once it is heard from', () => {
      vi.useFakeTimers();
      const hub = new ChannelHub();
      const a = openTab(hub);
      const b = openTab(hub);
      hub.flush();

      hub.disconnect(b.channel);
      vi.advanceTimersByTime(30_000);
      expect(a.provider.getPeerCount()).toBe(0);

      hub.reconnect(b.channel);
      vi.advanceTimersByTime(10_000);
      hub.flush();
      expect(a.provider.getPeerCount()).toBe(1);
    });

    it('clears its timers on destroy', () => {
      vi.useFakeTimers();
      const before = vi.getTimerCount();
      const tab = openTab(new ChannelHub());
      expect(vi.getTimerCount()).toBeGreaterThan(before);

      tab.provider.destroy();
      expect(vi.getTimerCount()).toBe(before);
    });
  });

  it('reports an error when no channel can be opened', async () => {
    const provider = new BroadcastProvider(new Y.Doc(), 'room', {
      createChannel: () => {
        throw new Error('BroadcastChannel is not available');
      },
      lifecycleTarget: null,
    });

    expect(provider.getStatus()).toBe('error');
    expect(provider.getPeerCount()).toBe(0);
    await expect(provider.whenSynced).resolves.toBeUndefined();
    provider.destroy();
    expect(provider.getStatus()).toBe('disconnected');
  });

  it.runIf(typeof BroadcastChannel === 'function')('syncs two docs over real BroadcastChannels', async () => {
    const room = `real-${crypto.randomUUID()}`;
    const a = new BroadcastProvider(docWith('over the wire'), room, { lifecycleTarget: null });
    const docB = new Y.Doc();
    const b = new BroadcastProvider(docB, room, { lifecycleTarget: null });
    try {
      await vi.waitFor(() => {
        expect(texts(docB)).toEqual(['over the wire']);
        expect(a.getPeerCount()).toBe(1);
        expect(b.getPeerCount()).toBe(1);
      });
    } finally {
      a.destroy();
      b.destroy();
    }
  });
});
