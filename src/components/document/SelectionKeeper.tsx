import { Component } from 'react';

interface KeptSelection {
  readonly element: Element;
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
}

/**
 * Keeps the caret and selection of the focused block when its row moves in
 * the DOM. React gives a moved element its focus back, but restores the
 * selection only for contentEditable="true", not "plaintext-only". This
 * updates whenever the document renders, which includes every reorder.
 *
 * Render it before the rows: its update then runs before their layout
 * effects, so a new caret request still wins. A class component, because only
 * getSnapshotBeforeUpdate runs right before React changes the DOM.
 */
export class SelectionKeeper extends Component {
  override getSnapshotBeforeUpdate(): KeptSelection | null {
    const element = document.activeElement;
    const selection = window.getSelection();
    if (!element?.hasAttribute('contenteditable') || !selection?.anchorNode || !selection.focusNode) return null;
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    return { element, anchorNode, anchorOffset, focusNode, focusOffset };
  }

  override componentDidUpdate(_props: unknown, _state: unknown, kept: KeptSelection | null): void {
    const selection = window.getSelection();
    if (!kept || !selection || document.activeElement !== kept.element) return;
    const { anchorNode, anchorOffset, focusNode, focusOffset } = kept;
    if (!anchorNode.isConnected || !focusNode.isConnected) return;
    // Setting an unchanged selection could interrupt an input method.
    if (
      selection.anchorNode === anchorNode &&
      selection.anchorOffset === anchorOffset &&
      selection.focusNode === focusNode &&
      selection.focusOffset === focusOffset
    ) {
      return;
    }
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }

  override render() {
    return null;
  }
}
