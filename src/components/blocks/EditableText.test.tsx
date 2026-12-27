import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditableText } from './EditableText';
import { setCaretOffset } from './caret';

afterEach(cleanup);

function setDomSelection(el: HTMLElement, start: number, end = start) {
  const selection = window.getSelection();
  if (!selection) throw new Error('Selection unavailable');
  const range = document.createRange();
  const textNode = el.firstChild;
  if (textNode?.nodeType === Node.TEXT_NODE) {
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
  } else {
    range.setStart(el, 0);
    range.setEnd(el, 0);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

describe('EditableText', () => {
  it('renders plain text and shows placeholder only when focused and empty', () => {
    const onTextChange = vi.fn();
    const onKeyDown = vi.fn();
    const onFocus = vi.fn();
    const onBlur = vi.fn();

    const { rerender } = render(
      <EditableText
        value=""
        caretRequest={null}
        onTextChange={onTextChange}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      />,
    );

    expect(screen.queryByText("Type '/' for commands")).not.toBeInTheDocument();

    const textbox = screen.getByRole('textbox');
    fireEvent.focus(textbox);
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Type '/' for commands")).toBeInTheDocument();

    fireEvent.blur(textbox);
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Type '/' for commands")).not.toBeInTheDocument();

    rerender(
      <EditableText
        value="Hello"
        caretRequest={null}
        onTextChange={onTextChange}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      />,
    );
    fireEvent.focus(textbox);
    expect(textbox.textContent).toBe('Hello');
    expect(screen.queryByText("Type '/' for commands")).not.toBeInTheDocument();
  });

  it('reports CaretInfo on input and keydown', () => {
    const onTextChange = vi.fn();
    const onKeyDown = vi.fn();

    render(
      <EditableText
        value={'alpha\nbeta'}
        caretRequest={null}
        onTextChange={onTextChange}
        onKeyDown={onKeyDown}
        onFocus={vi.fn()}
        onBlur={vi.fn()}
      />,
    );

    const textbox = screen.getByRole('textbox');
    textbox.focus();
    setDomSelection(textbox, 7, 10);

    fireEvent.keyDown(textbox, { key: 'Backspace' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyDown.mock.calls[0]?.[1]).toEqual({
      offset: 7,
      selectionLength: 3,
      onFirstLine: false,
      onLastLine: true,
    });

    textbox.textContent = 'alpha\nb';
    setDomSelection(textbox, 7);
    fireEvent.input(textbox);

    expect(onTextChange).toHaveBeenCalledTimes(1);
    expect(onTextChange).toHaveBeenCalledWith('alpha\nb', {
      offset: 7,
      selectionLength: 0,
      onFirstLine: false,
      onLastLine: true,
    }, 'typing');
  });

  it('applies caretRequest when seq changes and focuses the element', () => {
    const { rerender } = render(
      <EditableText
        value="Tessara"
        caretRequest={{ offset: 4, seq: 1 }}
        onTextChange={vi.fn()}
        onKeyDown={vi.fn()}
        onFocus={vi.fn()}
        onBlur={vi.fn()}
      />,
    );

    const textbox = screen.getByRole('textbox');
    expect(document.activeElement).toBe(textbox);
    const sel = window.getSelection();
    expect(sel?.focusOffset).toBe(4);

    // Same seq should not override a user-moved caret
    setCaretOffset(textbox, 1);
    rerender(
      <EditableText
        value="Tessara"
        caretRequest={{ offset: 4, seq: 1 }}
        onTextChange={vi.fn()}
        onKeyDown={vi.fn()}
        onFocus={vi.fn()}
        onBlur={vi.fn()}
      />,
    );
    expect(window.getSelection()?.focusOffset).toBe(1);

    // New seq moves caret again
    rerender(
      <EditableText
        value="Tessara"
        caretRequest={{ offset: 6, seq: 2 }}
        onTextChange={vi.fn()}
        onKeyDown={vi.fn()}
        onFocus={vi.fn()}
        onBlur={vi.fn()}
      />,
    );
    expect(window.getSelection()?.focusOffset).toBe(6);
  });

  it('maps the caret to the start of replaced text when external text removes around it', () => {
    const { rerender } = render(
      <EditableText
        value="Hello world"
        caretRequest={null}
        onTextChange={vi.fn()}
        onKeyDown={vi.fn()}
        onFocus={vi.fn()}
        onBlur={vi.fn()}
      />,
    );

    const textbox = screen.getByRole('textbox');
    textbox.focus();
    setCaretOffset(textbox, 8);

    rerender(
      <EditableText
        value="Hi"
        caretRequest={null}
        onTextChange={vi.fn()}
        onKeyDown={vi.fn()}
        onFocus={vi.fn()}
        onBlur={vi.fn()}
      />,
    );

    expect(textbox.textContent).toBe('Hi');
    expect(document.activeElement).toBe(textbox);
    expect(window.getSelection()?.focusOffset).toBe(1);
  });

  it('keeps the caret on the same character across remote inserts and deletes', () => {
    const props = {
      caretRequest: null,
      onTextChange: vi.fn(),
      onKeyDown: vi.fn(),
      onFocus: vi.fn(),
      onBlur: vi.fn(),
    };
    const { rerender } = render(<EditableText value="world" {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    const focusSpy = vi.spyOn(textbox, 'focus');
    setCaretOffset(textbox, 3);

    // Insert before caret
    rerender(<EditableText value="hello world" {...props} />);
    expect(document.activeElement).toBe(textbox);
    expect(window.getSelection()?.anchorOffset).toBe(9);
    expect(window.getSelection()?.focusOffset).toBe(9);

    // Insert after caret
    rerender(<EditableText value="hello world!" {...props} />);
    expect(window.getSelection()?.anchorOffset).toBe(9);
    expect(window.getSelection()?.focusOffset).toBe(9);

    // Insert exactly at caret: caret stays before the inserted text
    rerender(<EditableText value="hello worXYZld!" {...props} />);
    expect(window.getSelection()?.anchorOffset).toBe(9);
    expect(window.getSelection()?.focusOffset).toBe(9);

    // Delete before caret
    rerender(<EditableText value="worXYZld!" {...props} />);
    expect(window.getSelection()?.anchorOffset).toBe(3);
    expect(window.getSelection()?.focusOffset).toBe(3);

    // Delete around caret
    rerender(<EditableText value="wd!" {...props} />);
    expect(window.getSelection()?.anchorOffset).toBe(1);
    expect(window.getSelection()?.focusOffset).toBe(1);

    expect(document.activeElement).toBe(textbox);
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it('maps forward and backward range selections and preserves direction', () => {
    const props = {
      caretRequest: null,
      onTextChange: vi.fn(),
      onKeyDown: vi.fn(),
      onFocus: vi.fn(),
      onBlur: vi.fn(),
    };
    const { rerender } = render(<EditableText value="alpha beta" {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();

    // Forward range: [2, 7)
    window.getSelection()?.setBaseAndExtent(textbox.firstChild!, 2, textbox.firstChild!, 7);
    rerender(<EditableText value="XXalpha beta" {...props} />);
    expect(window.getSelection()?.anchorOffset).toBe(4);
    expect(window.getSelection()?.focusOffset).toBe(9);

    // Backward range: anchor 9 -> focus 4
    window.getSelection()?.setBaseAndExtent(textbox.firstChild!, 9, textbox.firstChild!, 4);
    rerender(<EditableText value="alpha beta" {...props} />);
    expect(window.getSelection()?.anchorOffset).toBe(7);
    expect(window.getSelection()?.focusOffset).toBe(2);

    // Backward range with deletion overlapping the anchor end
    rerender(<EditableText value="alpha ta" {...props} />);
    expect(window.getSelection()?.anchorOffset).toBe(6);
    expect(window.getSelection()?.focusOffset).toBe(2);
  });

  it('keeps emoji surrogate pairs intact on remote changes', () => {
    const props = {
      caretRequest: null,
      onTextChange: vi.fn(),
      onKeyDown: vi.fn(),
      onFocus: vi.fn(),
      onBlur: vi.fn(),
    };
    const { rerender } = render(<EditableText value="a😀b" {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    setCaretOffset(textbox, 3);

    // Emoji inserted before caret
    rerender(<EditableText value="🎉a😀b" {...props} />);
    expect(window.getSelection()?.focusOffset).toBe(5);

    // Emoji replaced with another sharing its high surrogate
    rerender(<EditableText value="🎉a😁b" {...props} />);
    expect(window.getSelection()?.focusOffset).toBe(5);

    // Emoji deleted before caret
    rerender(<EditableText value="🎉ab" {...props} />);
    expect(window.getSelection()?.focusOffset).toBe(3);
  });

  it('does not move focus or selection when text changes while unfocused', () => {
    const props = {
      caretRequest: null,
      onTextChange: vi.fn(),
      onKeyDown: vi.fn(),
      onFocus: vi.fn(),
      onBlur: vi.fn(),
    };
    const { rerender } = render(
      <>
        <EditableText value="first" {...props} />
        <EditableText value="second" {...props} />
      </>,
    );
    const [first, second] = screen.getAllByRole('textbox');
    const firstFocusSpy = vi.spyOn(first!, 'focus');
    second!.focus();
    setCaretOffset(second!, 4);

    rerender(
      <>
        <EditableText value="updated first" {...props} />
        <EditableText value="second" {...props} />
      </>,
    );

    expect(first!.textContent).toBe('updated first');
    expect(firstFocusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(second);
    expect(window.getSelection()?.anchorNode).toBe(second!.firstChild);
    expect(window.getSelection()?.anchorOffset).toBe(4);
    expect(window.getSelection()?.focusOffset).toBe(4);
  });

  it('preserves plain-text line breaks on render and input', () => {
    const onTextChange = vi.fn();

    render(
      <EditableText
        value={'line 1\nline 2'}
        caretRequest={null}
        onTextChange={onTextChange}
        onKeyDown={vi.fn()}
        onFocus={vi.fn()}
        onBlur={vi.fn()}
      />,
    );

    const textbox = screen.getByRole('textbox');
    expect(textbox).toHaveAttribute('contenteditable', 'plaintext-only');
    expect(textbox.textContent).toBe('line 1\nline 2');

    textbox.focus();
    textbox.textContent = 'line 1\nline 2\nline 3';
    setDomSelection(textbox, 20);
    fireEvent.input(textbox);

    expect(onTextChange).toHaveBeenCalledTimes(1);
    expect(onTextChange.mock.calls[0]?.[0]).toBe('line 1\nline 2\nline 3');
  });

  it('renders a trailing <br> only while the text ends with a line break', () => {
    const props = {
      caretRequest: { offset: 4, seq: 1 },
      onTextChange: vi.fn(),
      onKeyDown: vi.fn(),
      onFocus: vi.fn(),
      onBlur: vi.fn(),
    };
    const { rerender } = render(<EditableText value={'abc\n'} {...props} />);
    const textbox = screen.getByRole('textbox');
    expect(textbox.lastChild).toBeInstanceOf(HTMLBRElement);
    expect(textbox.textContent).toBe('abc\n');
    expect(window.getSelection()?.focusNode).toBe(textbox.firstChild);
    expect(window.getSelection()?.focusOffset).toBe(4);

    // Typing on the new line: the DOM already matches, only the <br> goes.
    textbox.firstChild!.textContent = 'abc\nd';
    setDomSelection(textbox, 5);
    rerender(<EditableText value={'abc\nd'} {...props} />);
    expect(textbox.querySelector('br')).toBeNull();
    expect(textbox.textContent).toBe('abc\nd');
    expect(window.getSelection()?.focusOffset).toBe(5);
  });

  it('removes a <br> that text was pasted after', () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    const { rerender } = render(<EditableText value={'abc\n'} {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    window.getSelection()?.collapse(textbox, 2);
    fireEvent.paste(textbox, { clipboardData: { getData: () => 'd' } });
    expect(props.onTextChange.mock.calls[0]?.[0]).toBe('abc\nd');

    rerender(<EditableText value={'abc\nd'} {...props} />);
    expect(textbox.querySelector('br')).toBeNull();
    expect(textbox.textContent).toBe('abc\nd');
  });

  it('keeps one trailing <br> when text ending in a line break is pasted after it', () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    const { rerender } = render(<EditableText value={'abc\n'} {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    window.getSelection()?.collapse(textbox, 2);
    fireEvent.paste(textbox, { clipboardData: { getData: () => 'd\n' } });
    rerender(<EditableText value={'abc\nd\n'} {...props} />);
    expect(textbox.textContent).toBe('abc\nd\n');
    expect(textbox.querySelectorAll('br')).toHaveLength(1);
    expect(textbox.lastChild).toBeInstanceOf(HTMLBRElement);
  });

  it('hides the placeholder until the composed text is settled', async () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    render(<EditableText value="" placeholder="Hint" {...props} />);
    const textbox = screen.getByRole('textbox');
    fireEvent.focus(textbox);
    expect(screen.getByText('Hint')).toBeInTheDocument();
    // Another tab can clear the block meanwhile: the value is empty, but the composed text is still shown.
    fireEvent.compositionStart(textbox);
    expect(screen.queryByText('Hint')).toBeNull();
    fireEvent.compositionEnd(textbox);
    // The DOM still shows the composed text until the composition settles.
    expect(screen.queryByText('Hint')).toBeNull();
    expect(await screen.findByText('Hint')).toBeInTheDocument();
  });

  it('moves a caret after the trailing <br> into the text before a key is handled', () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    render(<EditableText value={'abc\n'} {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    window.getSelection()?.collapse(textbox, 2);
    const seen: unknown[] = [];
    props.onKeyDown.mockImplementation(() => {
      seen.push(window.getSelection()?.focusNode, window.getSelection()?.focusOffset);
    });
    fireEvent.keyDown(textbox, { key: 'Backspace' });
    expect(seen).toEqual([textbox.firstChild, 4]);
    expect(props.onKeyDown.mock.calls[0]?.[1]).toMatchObject({ offset: 4, selectionLength: 0 });
  });

  it.each([
    { key: 'Process', keyCode: 229 },
    { key: 'Backspace', keyCode: 8, isComposing: true },
  ])('leaves the caret alone on a key an input method handles: $key', (init) => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    render(<EditableText value={'abc\n'} {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    window.getSelection()?.collapse(textbox, 2);
    fireEvent.keyDown(textbox, init);
    expect(window.getSelection()?.focusNode).toBe(textbox);
    expect(window.getSelection()?.focusOffset).toBe(2);
  });

  it('restores the trailing <br> when an edit removed only that', () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    render(<EditableText value={'abc\n'} {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.querySelector('br')?.remove();
    fireEvent.input(textbox);
    expect(textbox.lastChild).toBeInstanceOf(HTMLBRElement);
    expect(textbox.textContent).toBe('abc\n');
  });

  it('keeps the trailing <br> when a paste leaves the text unchanged', () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    render(<EditableText value={'abc\n'} {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    window.getSelection()?.selectAllChildren(textbox);
    fireEvent.paste(textbox, { clipboardData: { getData: () => 'abc\n' } });
    expect(textbox.textContent).toBe('abc\n');
    expect(textbox.lastChild).toBeInstanceOf(HTMLBRElement);
  });

  it('turns Windows and old Mac line endings into line breaks on paste', () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    render(<EditableText value="" {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    window.getSelection()?.collapse(textbox, 0);
    fireEvent.paste(textbox, { clipboardData: { getData: () => 'a\r\nb\rc\nd' } });
    expect(props.onTextChange.mock.calls[0]?.[0]).toBe('a\nb\nc\nd');
  });

  it('ignores a paste over a selection that ends in another block', () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    render(
      <>
        <EditableText value="first" {...props} />
        <EditableText value="second" {...props} />
      </>,
    );
    const [first, second] = screen.getAllByRole('textbox');
    window.getSelection()?.setBaseAndExtent(first!.firstChild!, 2, second!.firstChild!, 3);
    fireEvent.paste(first!, { clipboardData: { getData: () => 'X' } });
    expect(first).toHaveTextContent('first');
    expect(second).toHaveTextContent('second');
    expect(props.onTextChange).not.toHaveBeenCalled();
  });

  it('keeps the selected text when the clipboard has no text', () => {
    const props = { caretRequest: null, onTextChange: vi.fn(), onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() };
    render(<EditableText value="hello" {...props} />);
    const textbox = screen.getByRole('textbox');
    textbox.focus();
    window.getSelection()?.selectAllChildren(textbox);
    const notPrevented = fireEvent.paste(textbox, { clipboardData: { getData: () => '' } });
    expect(notPrevented).toBe(false);
    expect(textbox.textContent).toBe('hello');
    expect(props.onTextChange).not.toHaveBeenCalled();
  });
});
