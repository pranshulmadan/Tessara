import {
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import type { CaretInfo, CaretRequest } from '../../editor/contracts';
import { getCaretInfo, setCaretOffset } from './caret';

export interface EditableTextProps {
  readonly value: string;
  readonly caretRequest: CaretRequest | null;
  readonly placeholder?: string;
  readonly className?: string;
  readonly onTextChange: (text: string, caret: CaretInfo) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>, caret: CaretInfo) => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
}

/**
 * A pre-wrap element doesn't render the empty line after a trailing "\n"
 * until something follows it, so the caret has nowhere to go. A trailing
 * <br> makes that line render. It adds no text, so textContent and caret
 * offsets are unchanged.
 */
function syncTrailingBreak(el: HTMLElement, value: string): void {
  const last = el.lastChild;
  const hasBreak = last instanceof HTMLBRElement;
  const needsBreak = value.endsWith('\n');
  if (hasBreak === needsBreak) return;
  if (needsBreak) {
    el.appendChild(document.createElement('br'));
    return;
  }
  const offset = document.activeElement === el ? getCaretInfo(el).offset : null;
  last?.remove();
  if (offset !== null) setCaretOffset(el, offset);
}

/** Plain-text contentEditable surface that syncs external text and caret requests. */
export function EditableText({
  value,
  caretRequest,
  placeholder = "Type '/' for commands",
  className = '',
  onTextChange,
  onKeyDown,
  onFocus,
  onBlur,
}: EditableTextProps) {
  const ref = useRef<HTMLDivElement>(null);
  const lastAppliedSeqRef = useRef<number | null>(null);
  const [focused, setFocused] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const hasNewCaretRequest =
      caretRequest !== null && caretRequest.seq !== lastAppliedSeqRef.current;

    const domText = el.textContent ?? '';
    if (domText !== value) {
      const isActive = document.activeElement === el;
      const prevOffset = isActive && !hasNewCaretRequest ? getCaretInfo(el).offset : null;
      el.textContent = value;
      if (prevOffset !== null) {
        setCaretOffset(el, Math.min(prevOffset, value.length));
      }
    }
    syncTrailingBreak(el, value);

    if (hasNewCaretRequest) {
      lastAppliedSeqRef.current = caretRequest.seq;
      if (document.activeElement !== el) {
        el.focus();
      }
      setCaretOffset(el, Math.min(caretRequest.offset, value.length));
    }
  }, [value, caretRequest]);

  const handleInput = () => {
    const el = ref.current;
    if (!el) return;
    const text = el.textContent ?? '';
    onTextChange(text, getCaretInfo(el));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    const caret = getCaretInfo(el);
    onKeyDown(event, caret);
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    event.preventDefault();
    const plain = event.clipboardData.getData('text/plain');
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    if (!el.contains(range.startContainer)) return;

    range.deleteContents();
    const textNode = document.createTextNode(plain);
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    onTextChange(el.textContent ?? '', getCaretInfo(el));
  };

  const handleFocus = () => {
    setFocused(true);
    onFocus();
  };

  const handleBlur = () => {
    setFocused(false);
    onBlur();
  };

  const showPlaceholder = focused && value.length === 0;

  return (
    <div className="relative w-full">
      {showPlaceholder && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 select-none text-neutral-400 dark:text-neutral-500 ${className}`}
        >
          {placeholder}
        </span>
      )}
      <div
        ref={ref}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        spellCheck
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onFocus={handleFocus}
        onBlur={handleBlur}
        className={`min-h-[1.5em] w-full whitespace-pre-wrap break-words outline-none ${className}`}
      />
    </div>
  );
}
