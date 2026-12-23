import React from 'react';
import { afterEach, describe, test, expect, mock } from 'bun:test';
import { act, fireEvent, render } from '@testing-library/react';
import { DefaultMessage } from './DefaultMessage';
import { DefaultPendingIndicator } from './DefaultPendingIndicator';
import type { ChatMessageSlotProps } from './types';
import type { ReasoningPart } from '../../types';

function renderAnswer(reasoningParts: ReasoningPart[]) {
  return render(
    <DefaultMessage
      message={{ id: 'a', role: 'assistant', content: 'It is noon.', createdAt: new Date(0), reasoningParts }}
      index={0}
      isLast
      sourceMessages={[]}
      streaming={false}
      streamingParts={[]}
      feedbackEnabled={false}
    />
  );
}

describe('DefaultMessage reasoning', () => {
  test('shows the thinking toggle for a saved answer with reasoning text', () => {
    const { queryByTestId } = renderAnswer([{ text: 'Need the time.' }]);

    expect(queryByTestId('thinking-timeline')).not.toBeNull();
  });

  // A provider can return a reasoning block with only an encrypted value. It is
  // stored to replay the turn, but a toggle that opens onto nothing is noise.
  test('hides the thinking toggle when every saved reasoning block is empty', () => {
    const { queryByTestId } = renderAnswer([{ text: '', encryptedValue: '{}' }, { text: '\n\n' }]);

    expect(queryByTestId('thinking-timeline')).toBeNull();
  });

  test('shows the thinking toggle when an empty block comes with one that has text', () => {
    const { queryByTestId } = renderAnswer([{ text: '', encryptedValue: '{}' }, { text: 'Need the time.' }]);

    expect(queryByTestId('thinking-timeline')).not.toBeNull();
  });

  test('hides the thinking toggle while streaming reasoning that is only whitespace', () => {
    const { queryByTestId } = render(
      <DefaultMessage
        message={{ id: 'a', role: 'assistant', content: '', createdAt: new Date(0) }}
        index={0}
        isLast
        sourceMessages={[]}
        streaming
        streamingParts={[{ kind: 'reasoning', text: '\n\n' }, { kind: 'text', text: 'It is noon.' }]}
        feedbackEnabled={false}
      />
    );

    expect(queryByTestId('thinking-timeline')).toBeNull();
  });
});

function renderMessage(
  message: Partial<ChatMessageSlotProps['message']>,
  props: Partial<ChatMessageSlotProps> = {},
) {
  const { container } = render(
    <DefaultMessage
      message={{ id: 'a', role: 'assistant', content: 'It is **noon**.', createdAt: new Date(0), ...message }}
      index={0}
      isLast
      sourceMessages={[]}
      streaming={false}
      streamingParts={[]}
      feedbackEnabled
      onFeedback={() => {}}
      {...props}
    />
  );
  return (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

describe('DefaultMessage answer', () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  afterEach(() => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  test('has no fill, and puts copy, feedback and time in one row', () => {
    const get = renderMessage({ traceId: 'trace' });

    expect(get('chat-message-content')!.style.background).toBe('');
    const row = get('message-timestamp')!.parentElement!;
    expect(Array.from(row.children, child => child.getAttribute('data-testid'))).toEqual([
      'message-copy-button',
      'feedback-buttons',
      'message-timestamp',
    ]);
  });

  test('copies the markdown it shows', async () => {
    const writeText = mock(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const get = renderMessage({});

    await act(async () => void fireEvent.click(get('message-copy-button')!));

    expect(writeText.mock.calls).toEqual([['It is **noon**.']]);
  });

  test('has no copy button while it streams, without text, or on an error', () => {
    const streaming = renderMessage({ content: '' }, { streaming: true, streamingParts: [{ kind: 'text', text: 'It' }] });
    expect(streaming('message-copy-button')).toBeNull();
    expect(renderMessage({ content: '' })('message-copy-button')).toBeNull();
    expect(renderMessage({ displayMode: 'error' })('message-copy-button')).toBeNull();
  });

  test('shows an error as text with an icon, without a fill', () => {
    const get = renderMessage({ displayMode: 'error', content: 'Try again.' });

    const content = get('chat-message-content')!;
    expect(content.textContent).toBe('Try again.');
    expect(content.style.background).toBe('');
    expect(content.parentElement!.querySelector('svg')).not.toBeNull();
  });
});

describe('DefaultMessage from the user', () => {
  const file = { type: 'file' as const, file: { name: 'plan.pdf', size: 2048, mimeType: 'application/pdf' } };

  test('shows files above the text, outside its box', () => {
    const get = renderMessage({ role: 'user', content: [file, { type: 'text', text: 'Add this.' }] });

    const content = get('chat-message-content')!;
    const placeholder = get('file-placeholder')!;
    expect(content.textContent).toBe('Add this.');
    expect(placeholder.textContent).toContain('plan.pdf');
    expect(content.contains(placeholder)).toBe(false);
    expect(placeholder.compareDocumentPosition(content) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('draws no empty box for files sent without text', () => {
    const get = renderMessage({ role: 'user', content: [file] });

    expect(get('file-placeholder')).not.toBeNull();
    expect(get('chat-message-content')).toBeNull();
  });
});

describe('DefaultMessage while streaming', () => {
  test('keeps the placeholder until there is visible text', () => {
    const render = (text: string) =>
      renderMessage({ content: '' }, { streaming: true, streamingParts: [{ kind: 'text', text }] })(
        'chat-message-content-streaming',
      )!;

    expect(render('\n\n').querySelector('.dots')).not.toBeNull();
    expect(render('\n\nIt').querySelector('.dots')).toBeNull();
  });
});

describe('DefaultPendingIndicator', () => {
  test('is a labelled placeholder without text', () => {
    const { container } = render(<DefaultPendingIndicator executingTool={null} fileProcessing={null} />);

    expect(container.querySelector('[role="status"]')!.getAttribute('aria-label')).toBe('Thinking');
    expect(container.textContent).toBe('');
  });

  test('shows the progress of a file transformation', () => {
    const { container } = render(
      <DefaultPendingIndicator executingTool={null} fileProcessing={{ status: 'processing', progress: 40 }} />
    );

    expect(container.textContent).toBe('Processing file...40%');
  });
});
