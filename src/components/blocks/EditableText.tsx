import {
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import type { CaretInfo, CaretRequest, TextSource } from '../../editor/contracts';
import {
  getCaretInfo,
  getSelectionOffsets,
  mapSelection,
  setCaretOffset,
  setSelectionOffsets,
} from './caret';
import { editShown, receiveSaved, savedOffset, savedText, shownText, startComposition } from './composition';
import type { Composition } from './composition';

/**
 * Requests that were applied. The editor keeps its latest request, so a text
 * that mounts again gets the same one and must not take the caret back.
 */
const appliedRequests = new WeakSet<CaretRequest>();

const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'Super', 'Hyper', 'Symbol', 'Fn',
  'CapsLock', 'NumLock', 'ScrollLock', 'SymbolLock', 'FnLock',
]);

export interface EditableTextProps {
  readonly value: string;
  readonly caretRequest: CaretRequest | null;
  readonly label?: string;
  readonly placeholder?: string;
  readonly className?: string;
  readonly onTextChange: (text: string, caret: CaretInfo, source: TextSource) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>, caret: CaretInfo) => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
}

/**
 * A pre-wrap element doesn't render the empty line after a trailing "\n"
 * until something follows it, so the caret has nowhere to go. A trailing
 * <br> makes that line render. It adds no text, so textContent and caret
 * offsets are unchanged. Any other <br> is removed: text entered after the
 * trailing one would otherwise leave it behind as an extra line.
 */
function syncTrailingBreak(el: HTMLElement, value: string): void {
  const last = el.lastChild;
  const needsBreak = value.endsWith('\n');
  const keep = needsBreak && last instanceof HTMLBRElement ? last : null;
  for (const br of el.querySelectorAll('br')) {
    if (br !== keep) br.remove();
  }
  if (needsBreak && !keep) el.appendChild(document.createElement('br'));
}

/** Move a caret that sits after the trailing <br> back into the text, so Backspace deletes the "\n" and not the <br>. */
function leaveTrailingBreak(el: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection?.isCollapsed || selection.focusNode !== el) return;
  if (!(el.childNodes[selection.focusOffset - 1] instanceof HTMLBRElement)) return;
  setCaretOffset(el, getCaretInfo(el).offset);
}

/** Plain-text contentEditable surface that syncs external text and caret requests. */
export function EditableText({
  value,
  caretRequest,
  label,
  placeholder = "Type '/' for commands",
  className = '',
  onTextChange,
  onKeyDown,
  onFocus,
  onBlur,
}: EditableTextProps) {
  const ref = useRef<HTMLDivElement>(null);
  const lastAppliedSeqRef = useRef<number | null>(null);
  /** Whether the last key pressed found text selected. Deleting a selection is not a forward delete. */
  const hadSelectionRef = useRef(false);
  /** Set while an input method composes, until the DOM and the document agree again. */
  const compositionRef = useRef<Composition | null>(null);
  const settleTimerRef = useRef<number | undefined>(undefined);
  /** Not document.activeElement: that stays the same when the window loses focus. */
  const focusedRef = useRef(false);
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const hasNewCaretRequest =
      caretRequest !== null &&
      caretRequest.seq !== lastAppliedSeqRef.current &&
      !appliedRequests.has(caretRequest);

    // A caret request comes from an action in this tab (a slash command), which ends the composition.
    if (hasNewCaretRequest && compositionRef.current) {
      compositionRef.current = null;
      setComposing(false);
    }
    const composition = compositionRef.current;
    if (composition) {
      // Writing the DOM would abort the composition. settle() does it afterwards.
      compositionRef.current = receiveSaved(composition, value);
    } else if (el.textContent !== value) {
      const previousText = el.textContent ?? '';
      const isActive = document.activeElement === el;
      const selection = isActive && !hasNewCaretRequest ? getSelectionOffsets(el) : null;
      el.textContent = value;
      if (selection) {
        setSelectionOffsets(el, mapSelection(previousText, value, selection));
      }
    }
    syncTrailingBreak(el, el.textContent ?? '');

    if (hasNewCaretRequest) {
      lastAppliedSeqRef.current = caretRequest.seq;
      appliedRequests.add(caretRequest);
      if (document.activeElement !== el) {
        el.focus();
      }
      setCaretOffset(el, Math.min(caretRequest.offset, value.length));
    }
  }, [value, caretRequest]);

  const reportText = (el: HTMLElement, source: TextSource = 'typing') => {
    const text = el.textContent ?? '';
    // An edit that only removed the trailing <br> doesn't change the text, so no render would restore it.
    const known = compositionRef.current ? shownText(compositionRef.current) : value;
    if (text === known) syncTrailingBreak(el, text);
    let caret = getCaretInfo(el);
    if (!compositionRef.current) {
      onTextChange(text, caret, source);
      return;
    }
    // Focus already left: the caret is unknown, so take the end of the text over the start.
    if (!getSelectionOffsets(el)) caret = { ...caret, offset: text.length };
    // The document may have edits the DOM doesn't show yet: report the text with both.
    const end = caret.offset + caret.selectionLength;
    const composition = editShown(compositionRef.current, text, end);
    compositionRef.current = composition;
    const offset = savedOffset(composition, caret.offset);
    const selectionLength = savedOffset(composition, end) - offset;
    onTextChange(savedText(composition), { ...caret, offset, selectionLength }, source);
    // Text that arrives after focus left must not leave a slash menu open here.
    if (!focusedRef.current) onBlur();
  };

  /** The composition is over: show the document's text, with the selection around the same characters. */
  const settle = () => {
    const el = ref.current;
    if (!el || !compositionRef.current) return;
    window.clearTimeout(settleTimerRef.current);
    setComposing(false);
    // In case the browser changed the text without an input event.
    if (el.textContent !== shownText(compositionRef.current)) reportText(el);
    const composition = compositionRef.current;
    compositionRef.current = null;
    const text = savedText(composition);
    if (el.textContent === text) {
      syncTrailingBreak(el, text);
      return;
    }
    const selection = document.activeElement === el ? getSelectionOffsets(el) : null;
    el.textContent = text;
    syncTrailingBreak(el, text);
    if (selection) {
      setSelectionOffsets(el, {
        anchor: savedOffset(composition, selection.anchor),
        focus: savedOffset(composition, selection.focus),
      });
    }
  };

  /** Browsers may still place the caret or send the last input after compositionend, so settle in a new task. */
  const settleSoon = () => {
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(settle);
  };

  const handleCompositionStart = () => {
    window.clearTimeout(settleTimerRef.current);
    compositionRef.current ??= startComposition(value);
    setComposing(true);
  };


  const handleInput = (event: FormEvent<HTMLDivElement>) => {
    const { inputType } = event.nativeEvent as InputEvent;
    const forward = inputType?.endsWith('Forward') && !hadSelectionRef.current;
    if (ref.current) reportText(ref.current, forward ? 'deleteForward' : 'typing');
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    // Moving the selection could interrupt an input method. Safari reports its keys only as keyCode 229.
    // A modifier on its own edits nothing, and some browsers report it as a plain key while composing.
    if (!event.nativeEvent.isComposing && event.keyCode !== 229 && !MODIFIER_KEYS.has(event.key)) {
      settle();
      leaveTrailingBreak(el);
    }
    const caret = getCaretInfo(el);
    hadSelectionRef.current = caret.selectionLength > 0;
    onKeyDown(event, caret);
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    event.preventDefault();
    const plain = event.clipboardData.getData('text/plain').replace(/\r\n?|[\u2028\u2029]/g, '\n');
    // An image or a file has no text; pasting it must not delete the selection.
    if (plain === '') return;
    // Pasting ends a composition: bring the DOM and the document together first.
    settle();
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return;

    range.deleteContents();
    const textNode = document.createTextNode(plain);
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    reportText(el, 'paste');
  };

  const handleFocus = () => {
    focusedRef.current = true;
    setFocused(true);
    onFocus();
  };

  const handleBlur = () => {
    focusedRef.current = false;
    setFocused(false);
    setComposing(false);
    // Not every browser ends the composition with an event when focus leaves.
    const el = ref.current;
    if (el && compositionRef.current) {
      // Save what it composed now, before anything reacts to the new focus.
      if (el.textContent !== shownText(compositionRef.current)) reportText(el);
      settleSoon();
    }
    onBlur();
  };

  // Until a composition settles, the DOM can have text that the value doesn't (another tab cleared the block).
  const showPlaceholder = focused && !composing && value.length === 0;

  return (
    <div className="relative w-full">
      {showPlaceholder && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 select-none text-ink-muted ${className}`}
        >
          {placeholder}
        </span>
      )}
      <div
        ref={ref}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        role="textbox"
        aria-label={label}
        aria-placeholder={value.length === 0 ? placeholder : undefined}
        aria-multiline="true"
        spellCheck
        onInput={handleInput}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={settleSoon}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onFocus={handleFocus}
        onBlur={handleBlur}
        className={`min-h-[1.5em] w-full whitespace-pre-wrap break-words outline-none ${className}`}
      />
    </div>
  );
}
