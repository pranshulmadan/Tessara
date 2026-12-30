/**
 * Offsets in a chain (see readChains): a shown block's text is the texts of
 * its blocks one after the other, each kept in its own Y.Text.
 */
import type * as Y from 'yjs';
import { getBlockText } from './schema';
import type { Chains } from './schema';
import type { BlockId } from './types';

/** An offset in the text of block `id` itself. */
export interface TextPoint {
  readonly id: BlockId;
  readonly offset: number;
}

function ownLength(doc: Y.Doc, id: BlockId): number {
  return getBlockText(doc, id)?.length ?? 0;
}

/**
 * The point at `offset` of a chain's text that is tied to the character
 * before it. Where two blocks meet, that is the end of the first one.
 */
export function pointBefore(doc: Y.Doc, chain: readonly BlockId[], offset: number): TextPoint {
  let start = 0;
  for (const id of chain) {
    const length = ownLength(doc, id);
    if (offset <= start + length) return { id, offset: offset - start };
    start += length;
  }
  return endOf(doc, chain);
}

/**
 * The point at `offset` of a chain's text that is tied to the character
 * after it. Where two blocks meet, that is the start of the second one.
 */
export function pointAfter(doc: Y.Doc, chain: readonly BlockId[], offset: number): TextPoint {
  let start = 0;
  for (const id of chain) {
    const length = ownLength(doc, id);
    if (offset < start + length) return { id, offset: offset - start };
    start += length;
  }
  return endOf(doc, chain);
}

/** The length of a chain's text. */
export function chainLength(doc: Y.Doc, chain: readonly BlockId[]): number {
  return chain.reduce((length, id) => length + ownLength(doc, id), 0);
}

function endOf(doc: Y.Doc, chain: readonly BlockId[]): TextPoint {
  const id = chain.at(-1) ?? '';
  return { id, offset: ownLength(doc, id) };
}

/** Delete `count` characters at `index` of a chain's text. Call inside a transaction. */
export function removeText(doc: Y.Doc, chain: readonly BlockId[], index: number, count: number): void {
  let start = 0;
  for (const id of chain) {
    const length = ownLength(doc, id);
    const from = Math.max(index - start, 0);
    const to = Math.min(index + count - start, length);
    if (to > from) getBlockText(doc, id)?.delete(from, to - from);
    start += length;
  }
}

/** The shown block, and the offset in its whole text, for an offset in a stored Y.Text. Null when it isn't shown. */
export function shownPoint(
  doc: Y.Doc,
  chains: Chains,
  text: Y.Text | Y.AbstractType<unknown>,
  offset: number,
): { readonly id: BlockId; readonly offset: number } | null {
  for (const [head, chain] of chains) {
    let start = 0;
    for (const id of chain) {
      if (getBlockText(doc, id) === text) return { id: head, offset: start + offset };
      start += ownLength(doc, id);
    }
  }
  return null;
}
