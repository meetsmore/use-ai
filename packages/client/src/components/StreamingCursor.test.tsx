import React from 'react';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { render } from '@testing-library/react';
import { MarkdownContent } from './MarkdownContent';
import { DefaultMessage } from './chatSlots';
import { ThemeContext, defaultTheme } from '../theme';

const cursorIn = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="streaming-cursor"]');

/** The answer's text with the cursor drawn as `|`, and the element that holds the cursor. */
function drawn(content: string) {
  const { container } = render(<MarkdownContent content={content} streaming />);
  const cursors = container.querySelectorAll('[data-testid="streaming-cursor"]');
  expect(cursors.length).toBeLessThanOrEqual(1);
  const parent = cursors[0]?.parentElement?.tagName.toLowerCase();
  if (cursors[0]) cursors[0].textContent = '|';
  return { text: container.textContent!.trim(), parent };
}

describe('streaming cursor position', () => {
  const cases: [name: string, content: string, text: string, parent: string][] = [
    ['a paragraph', 'One.\n\nTwo', 'One.\nTwo|', 'p'],
    ['a heading', '# Title', 'Title|', 'h1'],
    ['bold text, after it', 'Hello **bold**', 'Hello bold|', 'p'],
    ['nested inline elements, after them', 'See [**the** `docs`](https://x.test)', 'See the docs|', 'p'],
    ['inline code, after it', 'Use `x`', 'Use x|', 'p'],
    ['an image link, after it', 'See ![chart](https://x.test/a.png)', 'See chart|', 'p'],
    ['a list item', '- one\n- two', 'one\ntwo|', 'li'],
    ['a loose list item', '- one\n\n- two', 'one\n\n\ntwo|', 'p'],
    ['a nested list item', '- one\n  - two', 'one\n\ntwo|', 'li'],
    ['a code block, on its last line', '```\na\nb\n```', 'a\nb|', 'code'],
    ['a code block without a language', '```\na', 'a|', 'code'],
    ['a code block that is still empty', 'One\n\n```\n', 'One\n|', 'code'],
    ['a table', '| a | b |\n| - | - |\n| 1 | 2 |', 'ab12|', 'td'],
    ['a table row that is only partly written', '| a | b |\n| - | - |\n| 1', 'ab1|', 'td'],
    ['a quote', '> quoted', 'quoted|', 'p'],
    ['the text after a footnote', 'A[^1]\n\n[^1]: note\n\nmore', 'A1\nmore|\nFootnotes\nnote ↩', 'p'],
    ['the body even when a footnote is written last', 'A[^2] B[^1]\n\n[^1]: one\n\n[^2]: two', 'A1 B2|\nFootnotes\ntwo ↩\none ↩', 'p'],
    ['a list item that has no text yet', '- one\n-', 'one|', 'li'],
  ];
  for (const [name, content, text, parent] of cases) {
    test(`in ${name}`, () => {
      const result = drawn(content);

      expect(result.text.replace(/\n+/g, '\n')).toBe(text.replace(/\n+/g, '\n'));
      expect(result.parent).toBe(parent);
    });
  }

  test('shows no cursor when there is no text', () => {
    expect(drawn('')).toEqual({ text: '', parent: undefined });
  });
});

describe('streaming cursor', () => {
  test('is off by default', () => {
    const { container } = render(<MarkdownContent content="Hello" />);

    expect(cursorIn(container)).toBeNull();
  });

  test('adds no text and is hidden from screen readers', () => {
    const { container } = render(<MarkdownContent content="Hello" streaming />);

    expect(container.textContent).toBe('Hello');
    expect(cursorIn(container)?.getAttribute('aria-hidden')).toBe('true');
  });

  test('uses the primary color of the theme', () => {
    const { container } = render(
      <ThemeContext.Provider value={{ ...defaultTheme, primaryColor: 'rgb(1, 2, 3)' }}>
        <MarkdownContent content="Hello" streaming />
      </ThemeContext.Provider>
    );

    expect(cursorIn(container)?.style.background).toBe('rgb(1, 2, 3)');
  });

  // Both text nodes stay as they are, value included: rewriting the value of a text
  // node also drops a selection inside it.
  for (const [name, content, selector] of [
    ['a paragraph', 'Hello', 'p'],
    ['a code block', '```ts\nconst a = 1;\n```', 'pre code'],
    ['a table', '| a |\n| - |\n| 1 |', 'td'],
  ]) {
    test(`goes away at the end of the run without touching the text of ${name}`, () => {
      const { container, rerender } = render(<MarkdownContent content={content} streaming />);
      const text = container.querySelector(selector)!.firstChild!;
      const value = text.nodeValue;
      expect(cursorIn(container)).not.toBeNull();

      rerender(<MarkdownContent content={content} streaming={false} />);

      expect(cursorIn(container)).toBeNull();
      expect(container.querySelector(selector)!.firstChild).toBe(text);
      expect(text.nodeValue).toBe(value);
    });
  }

  test('stays the same element while a paragraph grows', () => {
    const { container, rerender } = render(<MarkdownContent content="Hel" streaming />);
    const cursor = cursorIn(container);

    rerender(<MarkdownContent content="Hello" streaming />);

    expect(cursorIn(container)).toBe(cursor);
  });
});

describe('streaming cursor blinking', () => {
  const prototype = window.HTMLElement.prototype as { animate?: unknown };
  const { matchMedia } = window;

  afterEach(() => {
    delete prototype.animate;
    window.matchMedia = matchMedia;
  });

  function renderWith(reducedMotion: boolean) {
    const animate = mock(() => ({ cancel() {} }));
    prototype.animate = animate;
    window.matchMedia = ((query: string) => ({
      matches: reducedMotion && query === '(prefers-reduced-motion: reduce)',
    })) as unknown as typeof window.matchMedia;
    const { container } = render(<MarkdownContent content="Hello" streaming />);
    expect(cursorIn(container)).not.toBeNull();
    return animate;
  }

  test('blinks', () => {
    expect(renderWith(false)).toHaveBeenCalledTimes(1);
  });

  test('stands still when the user prefers reduced motion', () => {
    expect(renderWith(true)).not.toHaveBeenCalled();
  });
});

describe('DefaultMessage', () => {
  const message = (streaming: boolean, role: 'assistant' | 'user' = 'assistant') => (
    <DefaultMessage
      message={{ id: 'a', role, content: 'Done.', createdAt: new Date(0) }}
      index={0}
      isLast
      sourceMessages={[]}
      streaming={streaming}
      streamingParts={streaming ? [{ kind: 'text', text: 'Done.' }] : []}
      feedbackEnabled={false}
    />
  );

  test('shows the cursor while the answer streams and removes it once it is saved', () => {
    const { container, rerender } = render(message(true));
    expect(cursorIn(container)).not.toBeNull();

    rerender(message(false));
    expect(cursorIn(container)).toBeNull();
    expect(container.textContent).toContain('Done.');
  });
});
