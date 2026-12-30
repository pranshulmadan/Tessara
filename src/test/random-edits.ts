/**
 * Random edits in several documents that exchange their updates late, in part
 * and in any order. Every typed character is unique, so a lost or repeated one
 * can be found. After each local edit the shown blocks must be exactly what
 * the edit asked for; in the end all documents must agree.
 *
 * With thousands of seeds, a few fail with "Wrong result of undo": after many
 * undone and repeated edits in one text, Yjs can restore a deletion in the
 * wrong place or in part. That also happens without joined blocks.
 */
import * as Y from 'yjs';
import {
  LOCAL_ORIGIN,
  deleteBlock,
  ensureRootBlock,
  getBlockMap,
  getBlockText,
  getBlocks,
  getBlocksMap,
  getOrder,
  insertBlock,
  kindAfterSplit,
  mergeWithPrevious,
  moveBlock,
  readChains,
  setKind,
  setText,
  splitBlock,
  toggleChecked,
} from '../model';
import type { Block, BlockId, BlockKind } from '../model';

export interface RandomEditsOptions {
  readonly seed: number;
  readonly docs: number;
  readonly steps: number;
  /**
   * Split only while all documents are in sync, and never undo that. Then no
   * text may appear twice; otherwise text a split copied may.
   */
  readonly splitsInSync: boolean;
}

/** What happened in a run, to see that it covers enough. */
export type RandomEditsStats = Record<string, number>;

const SYNC = 'sync';
const KINDS: readonly BlockKind[] = [
  { type: 'paragraph' },
  { type: 'heading', level: 2 },
  { type: 'todo' },
  { type: 'bulleted' },
];

/** A block without its id, to compare what is shown. */
type WithoutId<B> = B extends Block ? Omit<B, 'id'> : never;
type Shown = WithoutId<Block>;

interface Step {
  readonly before: readonly Shown[];
  readonly after: readonly Shown[];
  /** How many updates had arrived when the step was made. */
  readonly received: number;
}

interface Peer {
  readonly doc: Y.Doc;
  readonly undo: Y.UndoManager;
  readonly inbox: Uint8Array[];
  received: number;
  undoSteps: Step[];
  redoSteps: Step[];
}

/** A small seeded generator (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shownOf(block: Block): Shown {
  const { text } = block;
  switch (block.type) {
    case 'heading':
      return { type: block.type, level: block.level, text };
    case 'todo':
      return { type: block.type, checked: block.checked, text };
    default:
      return { type: block.type, text };
  }
}

function shownIn(doc: Y.Doc): Shown[] {
  return getBlocks(doc).map(shownOf);
}

function withText(kind: BlockKind, text: string, checked = false): Shown {
  return shownOf(kind.type === 'todo' ? { ...kind, id: '', checked, text } : { ...kind, id: '', text });
}

/** Each stored block that must be shown: it has a map, and an order entry or a link. */
function readableIds(doc: Y.Doc): BlockId[] {
  const order = new Set(getOrder(doc).toArray());
  return [...getBlocksMap(doc).entries()]
    .filter(([id, map]) => order.has(id) || typeof map.get('after') === 'string')
    .map(([id]) => id);
}

/**
 * The block each character is stored in, one entry per copy. By default also
 * in blocks that are hidden while the update that moves them is incomplete.
 */
function storedCharacters(doc: Y.Doc, ids: Iterable<BlockId> = getBlocksMap(doc).keys()): Map<string, BlockId[]> {
  const found = new Map<string, BlockId[]>();
  for (const id of ids) {
    for (const char of getBlockText(doc, id)?.toJSON() ?? '') found.set(char, [...(found.get(char) ?? []), id]);
  }
  return found;
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function checkEqual(actual: unknown, expected: unknown, message: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  check(a === b, `${message}\n  got      ${a}\n  expected ${b}`);
}

class RandomEdits {
  readonly stats: RandomEditsStats = {};
  private readonly random: () => number;
  private readonly peers: Peer[];
  /** Block ids from the seed: which link of a circle is ignored depends on them. */
  private readonly ids = { generateId: () => this.random().toString(36).slice(2) };
  /** Half of the seeds mostly join and move blocks, and exchange less: only then links get in each other's way. */
  private readonly lowestChoice: number;
  private typed = 0;
  /** Characters someone deleted, or moved to another block, as "character block". */
  private readonly deleted = new Set<string>();
  /** Characters a split copied to another block. */
  private readonly copied = new Set<string>();
  /** The documents that brought a character back with undo or redo. */
  private readonly restoredBy = new Map<string, Set<Peer>>();
  /** Every block a character was ever stored in. */
  private readonly homes = new Map<string, Set<BlockId>>();
  private readonly deletedBlocks = new Set<BlockId>();

  constructor(private readonly options: RandomEditsOptions) {
    this.random = randomFrom(options.seed);
    this.lowestChoice = options.seed % 2 === 0 ? 0 : 0.35;
    this.peers = Array.from({ length: options.docs }, (_, i) => this.createPeer(i));
    const [first] = this.peers;
    if (first) {
      let after: BlockId | null = null;
      for (let i = 1 + this.below(5); i >= 0; i--) {
        after = insertBlock(first.doc, after, this.pick(KINDS), this.type(3), this.ids);
      }
      first.undo.clear();
      this.remember(first);
    }
    this.syncAll();
  }

  run(): RandomEditsStats {
    for (let step = 0; step < this.options.steps; step++) {
      const peer = this.pick(this.peers);
      if (this.random() < (this.lowestChoice === 0 ? 0.4 : 0.2)) this.receiveSome(peer);
      else this.edit(peer);
      this.checkReadable(peer);
    }
    this.syncAll();
    this.checkEnd();
    return this.stats;
  }

  // ---- Random choices ----

  private below(n: number): number {
    return Math.floor(this.random() * n);
  }

  private pick<T>(items: readonly T[]): T {
    const item = items[this.below(items.length)];
    if (item === undefined) throw new Error('Nothing to pick from');
    return item;
  }

  /** 1 to `max` characters never used before. Some are surrogate pairs. */
  private type(max: number): string {
    let text = '';
    for (let i = this.below(max); i >= 0; i--) {
      const n = this.typed++;
      text += String.fromCodePoint((n % 4 === 0 ? 0x20000 : 0x4e00) + n);
    }
    return text;
  }

  /** A random offset in `text` that isn't inside a surrogate pair. */
  private offsetIn(text: string): number {
    const chars = [...text];
    return chars.slice(0, this.below(chars.length + 1)).join('').length;
  }

  // ---- Exchange ----

  private createPeer(i: number): Peer {
    const doc = new Y.Doc();
    // Fixed, or a seed would not give the same run again.
    doc.clientID = 1000 + ((i * 7 + this.options.seed) % 10);
    const peer: Peer = {
      doc,
      undo: new Y.UndoManager([getBlocksMap(doc), getOrder(doc)], { trackedOrigins: new Set([LOCAL_ORIGIN]) }),
      inbox: [],
      received: 0,
      undoSteps: [],
      redoSteps: [],
    };
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === SYNC) return;
      for (const other of this.peers) if (other !== peer) other.inbox.push(update);
    });
    return peer;
  }

  private receiveSome(peer: Peer, count = 1 + this.below(4)): void {
    for (let i = 0; i < count && peer.inbox.length > 0; i++) {
      // Mostly the oldest, sometimes one that overtakes others.
      const at = this.random() < 0.7 ? 0 : this.below(peer.inbox.length);
      for (const update of peer.inbox.splice(at, 1)) Y.applyUpdate(peer.doc, update, SYNC);
      peer.received++;
    }
    this.fillEmpty(peer);
  }

  private syncAll(): void {
    while (this.peers.some((peer) => peer.inbox.length > 0)) {
      for (const peer of this.peers) this.receiveSome(peer, peer.inbox.length);
    }
  }

  /** What the editor does for a document without blocks. */
  private fillEmpty(peer: Peer): void {
    if (!ensureRootBlock(peer.doc)) return;
    this.count('empty document');
    // Not part of the undo steps, so undo doesn't remove it.
    peer.received++;
  }

  // ---- Edits ----

  private count(name: string): void {
    this.stats[name] = (this.stats[name] ?? 0) + 1;
  }

  private edit(peer: Peer): void {
    const { doc } = peer;
    const blocks = getBlocks(doc);
    const index = this.below(blocks.length);
    const block = blocks[index];
    if (!block) return;
    const { id, text } = block;
    const expected = shownIn(doc);
    const start = this.offsetIn(text);
    const end = start + this.offsetIn(text.slice(start));
    // A new edit drops the steps to redo.
    const choice = peer.undo.canRedo() && this.random() < 0.5 ? 1 : this.lowestChoice + this.random() * (1 - this.lowestChoice);
    if (choice < 0.25) {
      const typed = this.type(3);
      const next = text.slice(0, start) + typed + text.slice(start);
      expected[index] = shownOf({ ...block, text: next });
      this.apply(peer, 'type', expected, () => setText(doc, id, next, start + typed.length));
    } else if (choice < 0.32) {
      const typed = this.random() < 0.5 ? this.type(2) : '';
      const next = text.slice(0, start) + typed + text.slice(end);
      expected[index] = shownOf({ ...block, text: next });
      this.apply(peer, 'replace', expected, () => setText(doc, id, next, start + typed.length));
    } else if (choice < 0.44) {
      if (this.options.splitsInSync) this.syncAll();
      this.split(peer);
    } else if (choice < 0.65) {
      const previous = expected[index - 1];
      if (!previous) return;
      expected.splice(index - 1, 2, { ...previous, text: previous.text + text });
      this.apply(peer, 'join', expected, () => mergeWithPrevious(doc, id));
    } else if (choice < 0.77) {
      const to = this.below(blocks.length);
      expected.splice(to, 0, ...expected.splice(index, 1));
      this.apply(peer, 'move', expected, () => moveBlock(doc, id, to));
    } else if (choice < 0.8) {
      const kind = this.pick(KINDS);
      expected[index] = withText(kind, text, block.type === 'todo' && block.checked);
      this.apply(peer, 'kind', expected, () => setKind(doc, id, kind));
    } else if (choice < 0.82) {
      if (block.type === 'todo') expected[index] = shownOf({ ...block, checked: !block.checked });
      this.apply(peer, 'check', expected, () => toggleChecked(doc, id));
    } else if (choice < 0.85) {
      const typed = this.type(2);
      expected.splice(index + 1, 0, { type: 'paragraph', text: typed });
      this.apply(peer, 'insert', expected, () => insertBlock(doc, id, { type: 'paragraph' }, typed, this.ids));
    } else if (choice < 0.89) {
      expected.splice(index, 1);
      this.apply(peer, 'delete', expected, () => deleteBlock(doc, id));
      this.fillEmpty(peer);
    } else {
      this.undoOrRedo(peer, choice < 1 ? 'undo' : 'redo');
    }
  }

  private split(peer: Peer): void {
    const { doc } = peer;
    const blocks = getBlocks(doc);
    const index = this.below(blocks.length);
    const block = blocks[index];
    if (!block) return;
    const { text } = block;
    const start = this.offsetIn(text);
    const end = this.random() < 0.6 ? start : start + this.offsetIn(text.slice(start));
    const expected = shownIn(doc);
    const rest = withText(kindAfterSplit(block.type), text.slice(end));
    expected.splice(index, 1, shownOf({ ...block, text: text.slice(0, start) }), rest);
    const before = storedCharacters(doc);
    this.apply(peer, 'split', expected, () => splitBlock(doc, block.id, start, end - start, this.ids));
    for (const [char, homes] of storedCharacters(doc)) {
      if (homes.join() !== before.get(char)?.join()) this.copied.add(char);
    }
    if (!this.options.splitsInSync) return;
    this.syncAll();
    for (const { undo } of this.peers) undo.clear();
    for (const other of this.peers) other.undoSteps = other.redoSteps = [];
  }

  /** Run one edit as an undo step and check what is shown after it. */
  private apply(peer: Peer, name: string, expected: readonly Shown[], fn: () => unknown): void {
    const { doc, undo } = peer;
    const before = shownIn(doc);
    const steps = undo.undoStack.length;
    this.record(peer, () => {
      undo.stopCapturing();
      fn();
    });
    this.count(name);
    const after = shownIn(doc);
    checkEqual(after, expected, `Wrong result of "${name}"`);
    if (undo.undoStack.length === steps) return;
    peer.undoSteps.push({ before, after, received: peer.received });
    peer.redoSteps = [];
  }

  private undoOrRedo(peer: Peer, direction: 'undo' | 'redo'): void {
    const { doc, undo } = peer;
    const [from, to] =
      direction === 'undo' ? [peer.undoSteps, peer.redoSteps] : [peer.redoSteps, peer.undoSteps];
    const stack = direction === 'undo' ? undo.undoStack : undo.redoStack;
    if (stack.length === 0) return;
    this.record(peer, () => undo[direction](), true);
    this.count(direction);
    // Yjs skips steps that no longer change anything.
    const popped = from.splice(stack.length);
    const [step] = popped;
    if (step && popped.length === 1 && step.received === peer.received) {
      const expected = direction === 'undo' ? step.before : step.after;
      checkEqual(shownIn(doc), expected, `Wrong result of ${direction}`);
      this.count(`exact ${direction}`);
    }
    // When no step changed anything, there is nothing to take back either.
    const other = direction === 'undo' ? undo.redoStack : undo.undoStack;
    if (step && other.length > to.length) to.push(step);
    this.fillEmpty(peer);
  }

  /** Run a change and note which characters and blocks it deleted or brought back. */
  private record(peer: Peer, fn: () => unknown, restores = false): void {
    const { doc } = peer;
    const characters = storedCharacters(doc);
    const blocks = [...getBlocksMap(doc).keys()];
    fn();
    const now = storedCharacters(doc);
    for (const id of blocks) if (!getBlocksMap(doc).has(id)) this.deletedBlocks.add(id);
    for (const [char, homes] of characters) {
      for (const id of homes) if (!now.get(char)?.includes(id)) this.deleted.add(`${char} ${id}`);
    }
    for (const [char, homes] of restores ? now : []) {
      const before = characters.get(char) ?? [];
      for (const id of homes) if (!before.includes(id)) this.deleted.delete(`${char} ${id}`);
      if (homes.length > before.length) this.restoredBy.set(char, (this.restoredBy.get(char) ?? new Set()).add(peer));
    }
    this.remember(peer);
  }

  private remember(peer: Peer): void {
    for (const [char, homes] of storedCharacters(peer.doc)) {
      const known = this.homes.get(char) ?? new Set();
      for (const id of homes) known.add(id);
      this.homes.set(char, known);
    }
  }

  // ---- Checks ----

  private checkReadable({ doc }: Peer): void {
    const read = [...readChains(doc).values()].flat();
    checkEqual([...read].sort(), readableIds(doc).sort(), 'A stored block is hidden or shown twice');
    check(read.length > 0, 'The document is empty');
  }

  private checkEnd(): void {
    const [first, ...others] = this.peers;
    if (!first) return;
    this.checkReadable(first);
    const blocks = getBlocks(first.doc);
    for (const { doc } of others) checkEqual(getBlocks(doc), blocks, 'The documents differ');

    const stored = storedCharacters(first.doc, [...readChains(first.doc).values()].flat());
    for (const [char, homes] of this.homes) {
      const copies = stored.get(char)?.length ?? 0;
      if (copies === 0) {
        const kept = [...homes].filter((id) => !this.deleted.has(`${char} ${id}`));
        check(kept.every((id) => this.deletedBlocks.has(id)), `Lost "${char}", which was in ${kept.join(' and ')}`);
        this.count(kept.length === 0 ? 'deleted characters' : 'characters gone with their block');
      } else if (copies > 1) {
        // Two documents that both undo a deletion each bring the text back.
        const allowed = (!this.options.splitsInSync && this.copied.has(char)) || (this.restoredBy.get(char)?.size ?? 0) > 1;
        check(allowed, `"${char}" appears ${String(copies)} times`);
        this.count('repeated characters');
      } else {
        this.count('kept characters');
      }
    }
    for (const [head, chain] of readChains(first.doc)) {
      if (chain.length > 2) this.count('chains of 3 or more blocks');
      const target = getBlockMap(first.doc, head)?.get('after');
      if (typeof target === 'string') this.count(chain.includes(target) ? 'circles' : 'links to deleted blocks');
    }
  }
}

/** Run random edits. Throws an error naming the seed when a check fails. */
export function runRandomEdits(options: RandomEditsOptions): RandomEditsStats {
  try {
    return new RandomEdits(options).run();
  } catch (error) {
    throw new Error(`Failed with ${JSON.stringify(options)}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}
