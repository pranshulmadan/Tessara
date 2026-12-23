import { describe, expect, it, vi } from 'vitest';
import type { ProviderFactory } from '../sync';
import { createEditorSession } from './session';

/** A persistence provider whose load is finished by hand. */
function manualStorage() {
  let load: () => void = () => undefined;
  const whenSynced = new Promise<void>((resolve) => {
    load = resolve;
  });
  const factory: ProviderFactory = () => ({
    kind: 'persistence',
    whenSynced,
    getStatus: () => 'connecting',
    getPeerCount: () => 0,
    onChange: () => () => undefined,
    destroy: () => undefined,
  });
  return { factory, load };
}

/** Let every pending promise callback run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createEditorSession', () => {
  it('creates the first block and resolves whenLoaded once storage has loaded', async () => {
    const storage = manualStorage();
    const session = createEditorSession({ providers: [storage.factory] });
    expect(session.store.getBlocks()).toHaveLength(0);

    storage.load();
    await session.whenLoaded;
    expect(session.store.getBlocks()).toHaveLength(1);
    session.destroy();
  });

  it('keeps whenLoaded pending when destroyed before storage has loaded', async () => {
    const storage = manualStorage();
    const session = createEditorSession({ providers: [storage.factory] });
    const loaded = vi.fn();
    void session.whenLoaded.then(loaded);

    session.destroy();
    storage.load();
    await settle();
    expect(loaded).not.toHaveBeenCalled();
    expect(session.store.getBlocks()).toHaveLength(0);
  });
});
