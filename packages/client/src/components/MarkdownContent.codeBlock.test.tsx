import React from 'react';
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, fireEvent, render } from '@testing-library/react';
import { MarkdownContent } from './MarkdownContent';
import { ChatRenderersContext, type ChatCodeBlockRendererProps } from './chatRenderers';
import { StringsContext, ThemeContext, defaultStrings, defaultTheme } from '../theme';

const writeText = mock(async (_text: string) => {});
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

const COPY = 'code-block-copy-button';

/** The label row is the element right before the `<pre>`. */
const labelOf = (container: HTMLElement) =>
  container.querySelector('pre')?.previousElementSibling?.textContent;

describe('built-in code block', () => {
  test('shows the language and copies the code without the fences', async () => {
    const { container, getByTestId } = render(
      <MarkdownContent content={'```typescript\nconst a = 1;\n\nconst b = 2;\n```'} />
    );

    expect(labelOf(container)).toBe('typescript');
    await act(async () => void fireEvent.click(getByTestId(COPY)));
    expect(writeText.mock.calls).toEqual([['const a = 1;\n\nconst b = 2;']]);
  });

  for (const [name, content] of [
    ['a fence without a language', '```\nplain\n```'],
    ['an indented block', 'Text\n\n    plain'],
  ]) {
    test(`leaves the label blank but keeps the copy button for ${name}`, async () => {
      const { container, getByTestId } = render(<MarkdownContent content={content} />);

      expect(labelOf(container)).toBe('');
      // Not the filled chip that inline code gets.
      expect(container.querySelector<HTMLElement>('pre code')?.style.padding).toBe('');
      await act(async () => void fireEvent.click(getByTestId(COPY)));
      expect(writeText.mock.calls).toEqual([['plain']]);
    });
  }

  test('adds nothing to inline code', () => {
    const { container, queryByTestId } = render(<MarkdownContent content="Use `x` here" />);

    expect(queryByTestId(COPY)).toBeNull();
    expect(container.querySelector<HTMLElement>('p code')?.style.padding).not.toBe('');
  });

  test('uses the theme and strings of the provider', () => {
    const { container, getByTestId } = render(
      <ThemeContext.Provider value={{ ...defaultTheme, codeBlockBackground: 'rgb(1, 2, 3)' }}>
        <StringsContext.Provider value={{ ...defaultStrings, codeBlock: { copy: 'Kopieren', copied: 'Kopiert' } }}>
          <MarkdownContent content={'```sql\nSELECT 1\n```'} />
        </StringsContext.Provider>
      </ThemeContext.Provider>
    );

    expect(container.querySelector('pre')?.style.background).toBe('rgb(1, 2, 3)');
    expect(getByTestId(COPY).title).toBe('Kopieren');
  });

  test('a registered renderer still replaces the whole block, and gets it back when it throws', () => {
    function Viz({ code }: ChatCodeBlockRendererProps) {
      if (code === 'bad') throw new Error('Cannot draw');
      return <div data-testid="viz">{code}</div>;
    }
    const value = { codeBlocks: { viz: Viz } };
    const answer = (code: string) => (
      <ChatRenderersContext.Provider value={value}>
        <MarkdownContent content={`\`\`\`viz\n${code}\n\`\`\``} />
      </ChatRenderersContext.Provider>
    );
    const { container, queryByTestId, rerender } = render(answer('good'));

    expect(container.textContent).toBe('good');
    expect(queryByTestId(COPY)).toBeNull();

    rerender(answer('bad'));
    expect(labelOf(container)).toBe('viz');
    expect(queryByTestId(COPY)).not.toBeNull();
  });

  test('is used when a registered language has no renderer', () => {
    // What `{ viz: enabled ? Viz : undefined }` gives an app that is not type-checked.
    const codeBlocks = { viz: undefined } as unknown as Record<string, React.ComponentType<ChatCodeBlockRendererProps>>;
    const { container } = render(
      <ChatRenderersContext.Provider value={{ codeBlocks }}>
        <MarkdownContent content={'```viz\nchart\n```'} />
      </ChatRenderersContext.Provider>
    );

    expect(labelOf(container)).toBe('viz');
    expect(container.querySelector('pre')?.textContent).toBe('chart\n');
  });

  test('keeps its nodes while the code streams in, so a selection survives', () => {
    const { container, getByTestId, rerender } = render(<MarkdownContent content={'```ts\nconst'} />);
    const pre = container.querySelector('pre')!;
    const text = pre.querySelector('code')!.firstChild!;
    const button = getByTestId(COPY);

    for (const content of ['```ts\nconst a', '```ts\nconst a = 1;\n```', '```ts\nconst a = 1;\n```\n\nDone.']) {
      rerender(<MarkdownContent content={content} />);
      expect(container.querySelector('pre')).toBe(pre);
      expect(pre.querySelector('code')!.firstChild).toBe(text);
      expect(getByTestId(COPY)).toBe(button);
    }
    expect(pre.textContent).toBe('const a = 1;\n');
  });
});
