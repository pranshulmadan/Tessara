import { broadcastProvider } from './broadcast';
import { indexedDbProvider } from './indexeddb';
import type { ProviderFactory } from './types';

export type { DocProvider, ProviderFactory, ProviderStatus, SyncStatus } from './types';
export { connectDoc } from './connect';
export type { DocConnection } from './connect';
export { BROADCAST_ORIGIN, BroadcastProvider, broadcastProvider, createBroadcastProvider } from './broadcast';
export type { BroadcastChannelLike, BroadcastOptions, ChannelFactory, LifecycleTarget } from './broadcast';
export { IndexedDbProvider, indexedDbProvider } from './indexeddb';

/** The one document of the MVP (docs/DECISIONS.md D-005). */
export const DEFAULT_ROOM = 'tessara:default';

/** Local persistence plus tab sync. A WebSocket provider would be appended here. */
export const defaultProviders: readonly ProviderFactory[] = [indexedDbProvider, broadcastProvider];
