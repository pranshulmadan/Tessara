/**
 * Syncs a Y.Doc between tabs of the same browser over a BroadcastChannel,
 * using the y-protocols sync and awareness messages.
 *
 * Every message is binary (lib0 encoding):
 *
 *   [senderId: varString][type: varUint][body]
 *
 *   type 0, sync:            a y-protocols sync message (step 1, step 2 or update)
 *   type 1, awareness:       varUint8Array, a y-protocols awareness update
 *   type 2, query awareness: no body; peers answer with their awareness state
 *
 * A joining tab broadcasts sync step 1 (peers answer with what it is
 * missing), its full state as sync step 2 (peers take what they are missing),
 * an awareness query and its own awareness state. After that, local document
 * updates are broadcast as they happen.
 *
 * Peers are counted from awareness. A tab removes its awareness state on
 * `pagehide` and on destroy. Live tabs renew their state every
 * `peerTimeout / 3`; a tab not heard from for `peerTimeout` (30 s by default)
 * is dropped, which covers tabs that crash or are killed without `pagehide`.
 * Browsers slow down the timers of hidden tabs, so a tab also renews its state
 * when it hears from another one.
 */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { uuidv4 } from 'lib0/random';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import type * as Y from 'yjs';
import type { DocProvider, ProviderFactory, ProviderStatus } from './types';

/**
 * Transaction origin for updates received from other tabs. It is not
 * LOCAL_ORIGIN, so undo never reverts them, and this provider never sends
 * them back out.
 */
export const BROADCAST_ORIGIN: unique symbol = Symbol('tessara.broadcast');

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 2;

/** Same as y-protocols' own awareness timeout. */
const DEFAULT_PEER_TIMEOUT = 30_000;

type MessageListener = (event: MessageEvent) => void;

/** The part of BroadcastChannel this provider uses. */
export interface BroadcastChannelLike {
  postMessage(message: Uint8Array): void;
  addEventListener(type: 'message', listener: MessageListener): void;
  removeEventListener(type: 'message', listener: MessageListener): void;
  close(): void;
}

export type ChannelFactory = (name: string) => BroadcastChannelLike;

/** Where `pagehide` and `pageshow` are listened for; normally `window`. */
export type LifecycleTarget = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

export interface BroadcastOptions {
  /** Opens the channel for a room. Defaults to `new BroadcastChannel(room)`. */
  readonly createChannel?: ChannelFactory;
  /** Defaults to `window` when there is one; `null` disables page lifecycle handling. */
  readonly lifecycleTarget?: LifecycleTarget | null;
  /** Milliseconds without a message after which a peer is dropped. Defaults to 30 000. */
  readonly peerTimeout?: number;
}

interface AwarenessChanges {
  readonly added: readonly number[];
  readonly updated: readonly number[];
  readonly removed: readonly number[];
}

const openBroadcastChannel: ChannelFactory = (name) => new BroadcastChannel(name);

function defaultLifecycleTarget(): LifecycleTarget | null {
  return typeof window === 'undefined' ? null : window;
}

/** Message data as bytes. Not checked with instanceof, which fails for data from another realm. */
function asBytes(data: unknown): Uint8Array | null {
  return ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
}

function openChannel(createChannel: ChannelFactory, room: string): BroadcastChannelLike | null {
  try {
    return createChannel(room);
  } catch {
    // BroadcastChannel is missing or blocked: the provider reports 'error'.
    return null;
  }
}

export class BroadcastProvider implements DocProvider {
  readonly kind = 'network';
  /** Tabs have no authoritative state to wait for, so this resolves at once. */
  readonly whenSynced: Promise<void> = Promise.resolve();
  /** Presence of this tab and its peers. Other modules may add fields to the local state. */
  readonly awareness: awarenessProtocol.Awareness;

  private readonly doc: Y.Doc;
  private readonly senderId = uuidv4();
  private readonly channel: BroadcastChannelLike | null;
  private readonly lifecycleTarget: LifecycleTarget | null;
  private readonly listeners = new Set<() => void>();
  private readonly peerTimeout: number;
  /** When each remote client's awareness was last received (Date.now()). */
  private readonly lastSeen = new Map<number, number>();
  /** When this tab's own awareness last changed or was renewed (Date.now()). */
  private lastRenewed = 0;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private status: ProviderStatus;
  private peerCount = 0;
  /** Local awareness state saved on `pagehide`, restored if the page comes back. */
  private hiddenState: Record<string, unknown> | null = null;
  private destroyed = false;

  constructor(doc: Y.Doc, room: string, options: BroadcastOptions = {}) {
    this.doc = doc;
    this.awareness = new awarenessProtocol.Awareness(doc);
    // The initial state has clock 0, which peers ignore as already known; renew it.
    this.awareness.setLocalState({});
    this.channel = openChannel(options.createChannel ?? openBroadcastChannel, room);
    this.lifecycleTarget = options.lifecycleTarget === undefined ? defaultLifecycleTarget() : options.lifecycleTarget;
    this.peerTimeout = options.peerTimeout ?? DEFAULT_PEER_TIMEOUT;
    this.status = this.channel ? 'connected' : 'error';
    if (!this.channel) return;

    this.channel.addEventListener('message', this.handleMessage);
    doc.on('update', this.handleDocUpdate);
    doc.on('destroy', this.handleDocDestroy);
    this.awareness.on('update', this.handleAwarenessUpdate);
    this.awareness.on('change', this.handleAwarenessChange);
    this.lifecycleTarget?.addEventListener('pagehide', this.handlePageHide);
    this.lifecycleTarget?.addEventListener('pageshow', this.handlePageShow);
    this.heartbeat = setInterval(this.handleHeartbeat, this.peerTimeout / 3);
    this.announce();
  }

  getStatus(): ProviderStatus {
    return this.status;
  }

  getPeerCount(): number {
    return this.peerCount;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  destroy(): void {
    if (this.destroyed) return;
    // Tell peers this tab is gone while the channel is still open.
    this.removeLocalAwareness();
    this.destroyed = true;
    if (this.channel) {
      this.channel.removeEventListener('message', this.handleMessage);
      this.channel.close();
    }
    this.doc.off('update', this.handleDocUpdate);
    this.doc.off('destroy', this.handleDocDestroy);
    this.awareness.off('update', this.handleAwarenessUpdate);
    this.awareness.off('change', this.handleAwarenessChange);
    this.lifecycleTarget?.removeEventListener('pagehide', this.handlePageHide);
    this.lifecycleTarget?.removeEventListener('pageshow', this.handlePageShow);
    clearInterval(this.heartbeat);
    this.lastSeen.clear();
    this.awareness.destroy();
    this.status = 'disconnected';
    this.peerCount = 0;
    this.notify();
    this.listeners.clear();
  }

  /** Send everything a joining tab needs to sync with its peers. */
  private announce(): void {
    this.post(this.createMessage(MESSAGE_SYNC, (encoder) => syncProtocol.writeSyncStep1(encoder, this.doc)));
    this.post(this.createMessage(MESSAGE_SYNC, (encoder) => syncProtocol.writeSyncStep2(encoder, this.doc)));
    this.post(this.createMessage(MESSAGE_QUERY_AWARENESS));
    this.sendLocalAwareness();
  }

  private createMessage(type: number, writeBody?: (encoder: encoding.Encoder) => void): encoding.Encoder {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, this.senderId);
    encoding.writeVarUint(encoder, type);
    writeBody?.(encoder);
    return encoder;
  }

  private post(encoder: encoding.Encoder): void {
    if (this.destroyed || !this.channel) return;
    this.channel.postMessage(encoding.toUint8Array(encoder));
  }

  private sendLocalAwareness(): void {
    const update = awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.awareness.clientID]);
    this.post(this.createMessage(MESSAGE_AWARENESS, (encoder) => encoding.writeVarUint8Array(encoder, update)));
  }

  private renewLocalAwareness(): void {
    const localState = this.awareness.getLocalState();
    if (localState !== null) this.awareness.setLocalState(localState);
  }

  /** Only when old, so that two tabs don't keep answering each other. */
  private renewIfOld(): void {
    if (Date.now() - this.lastRenewed >= this.peerTimeout / 3) this.renewLocalAwareness();
  }

  private removeLocalAwareness(): void {
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.awareness.clientID], BROADCAST_ORIGIN);
  }

  private receive(data: Uint8Array): void {
    const decoder = decoding.createDecoder(data);
    if (decoding.readVarString(decoder) === this.senderId) return;
    switch (decoding.readVarUint(decoder)) {
      case MESSAGE_SYNC:
        this.receiveSync(decoder);
        break;
      case MESSAGE_AWARENESS:
        awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), BROADCAST_ORIGIN);
        this.renewIfOld();
        break;
      case MESSAGE_QUERY_AWARENESS:
        this.sendLocalAwareness();
        break;
    }
  }

  /** Apply a sync message; answer sync step 1 with step 2. */
  private receiveSync(decoder: decoding.Decoder): void {
    const reply = this.createMessage(MESSAGE_SYNC);
    const emptyLength = encoding.length(reply);
    syncProtocol.readSyncMessage(decoder, reply, this.doc, BROADCAST_ORIGIN);
    if (encoding.length(reply) > emptyLength) this.post(reply);
  }

  private countPeers(): number {
    let count = 0;
    for (const clientId of this.awareness.getStates().keys()) {
      if (clientId !== this.awareness.clientID) count++;
    }
    return count;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private readonly handleMessage = (event: MessageEvent): void => {
    const data = asBytes(event.data);
    if (this.destroyed || !data) return;
    try {
      this.receive(data);
    } catch {
      // Ignore malformed messages, e.g. from a tab running another version.
    }
  };

  private readonly handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === BROADCAST_ORIGIN) return;
    this.post(this.createMessage(MESSAGE_SYNC, (encoder) => syncProtocol.writeUpdate(encoder, update)));
  };

  private readonly handleDocDestroy = (): void => {
    this.destroy();
  };

  /**
   * Broadcast this tab's own awareness whenever it changes or is renewed, and
   * note when each remote client was last heard from.
   */
  private readonly handleAwarenessUpdate = (changes: AwarenessChanges, origin: unknown): void => {
    const own = this.awareness.clientID;
    if (changes.added.includes(own) || changes.updated.includes(own) || changes.removed.includes(own)) {
      this.lastRenewed = Date.now();
      this.sendLocalAwareness();
    }
    for (const clientId of changes.removed) this.lastSeen.delete(clientId);
    if (origin !== BROADCAST_ORIGIN) return;
    const now = Date.now();
    for (const clientId of [...changes.added, ...changes.updated]) this.lastSeen.set(clientId, now);
  };

  /** Renew this tab's awareness so peers keep it, and drop peers that went quiet. */
  private readonly handleHeartbeat = (): void => {
    this.renewLocalAwareness();

    const now = Date.now();
    const stale = [...this.awareness.getStates().keys()].filter(
      (clientId) =>
        clientId !== this.awareness.clientID && now - (this.lastSeen.get(clientId) ?? now) >= this.peerTimeout,
    );
    if (stale.length > 0) awarenessProtocol.removeAwarenessStates(this.awareness, stale, 'timeout');
  };

  private readonly handleAwarenessChange = (): void => {
    const peerCount = this.countPeers();
    if (peerCount === this.peerCount) return;
    this.peerCount = peerCount;
    this.notify();
  };

  private readonly handlePageHide = (): void => {
    this.hiddenState = this.awareness.getLocalState();
    this.removeLocalAwareness();
  };

  /** A page restored from the back/forward cache rejoins and catches up. */
  private readonly handlePageShow = (event: Event): void => {
    if (!(event as Partial<PageTransitionEvent>).persisted) return;
    this.awareness.setLocalState(this.hiddenState ?? {});
    this.hiddenState = null;
    this.announce();
  };
}

/** A factory for BroadcastChannel providers, with injectable channel and page lifecycle. */
export function createBroadcastProvider(options: BroadcastOptions = {}): ProviderFactory {
  return (doc, room) => new BroadcastProvider(doc, room, options);
}

/** Syncs the document with other tabs of this browser. */
export const broadcastProvider: ProviderFactory = createBroadcastProvider();
