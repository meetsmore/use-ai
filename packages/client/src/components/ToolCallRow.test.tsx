import React from 'react';
import { beforeEach, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@testing-library/react';
import { z } from 'zod';
import { defineTool, type ToolsDefinition } from '../defineTool';
import type { ChatStreamingPart, ChatToolCallStatus } from '../hooks/useServerEvents';
import type { PersistedMessage } from '../providers/chatRepository/types';
import { defaultTheme } from '../theme';
import { DefaultMessage, type ChatMessageSlotProps } from './chatSlots';
import { RegisteredToolsContext } from './registeredTools';
import { ToolCallRow } from './ToolCallRow';
import { UseAIChatPanel, type UseAIChatPanelProps } from './UseAIChatPanel';

const at = new Date(0);
const ANSWER_ID = 'msg-answer';
const tools: ToolsDefinition = {
  searchJobs: defineTool('Search', z.object({ purpose: z.string() }), () => {}, { callLabel: (input) => input.purpose }),
  askUser: defineTool('Ask', () => {}, { callLabel: false }),
};

const user: PersistedMessage = { id: 'u', role: 'user', content: 'question', createdAt: at };

const streamed: ChatStreamingPart[] = [
  { kind: 'reasoning', text: 'Need the jobs.' },
  { kind: 'text', text: 'Looking now.', messageId: 's1' },
  { kind: 'tool_call', toolCallId: 'a', name: 'searchJobs', args: '{"purpose":"Search open jobs"}', status: 'done', result: '{"jobs":[]}' },
  { kind: 'tool_call', toolCallId: 'b', name: 'lookup', title: 'Look up docs', args: '{}', status: 'error', result: '{"error":"Not found"}' },
  { kind: 'text', text: 'No jobs are open.', messageId: 's2' },
];

const saved: PersistedMessage[] = [
  user,
  {
    id: 's1', role: 'assistant', content: 'Looking now.', createdAt: at,
    reasoningParts: [{ text: 'Need the jobs.' }],
    toolCalls: [
      { id: 'a', type: 'function', function: { name: 'searchJobs', arguments: '{"purpose":"Search open jobs"}' } },
      { id: 'b', type: 'function', function: { name: 'lookup', arguments: '{}' }, title: 'Look up docs' },
    ],
  },
  { id: 'r1', role: 'tool', content: '{"jobs":[]}', toolCallId: 'a', createdAt: at },
  { id: 'r2', role: 'tool', content: '{"error":"Not found"}', toolCallId: 'b', createdAt: at },
  { id: ANSWER_ID, role: 'assistant', content: 'No jobs are open.', createdAt: at },
];

function panel(overrides: Partial<UseAIChatPanelProps>) {
  return (
    <RegisteredToolsContext.Provider value={tools}>
      <UseAIChatPanel onSendMessage={() => {}} messages={[user]} loading={false} connected {...overrides} />
    </RegisteredToolsContext.Provider>
  );
}
const streamingPanel = (parts = streamed) =>
  panel({ loading: true, streamingParts: parts, streamingMessageId: ANSWER_ID });
const savedPanel = (messages = saved) => panel({ messages });

const rowsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-testid="tool-call-row"]'))
    .map((row) => [row.getAttribute('data-status'), row.lastElementChild!.textContent]);

/** The answer's texts and rows from top to bottom. */
const linesOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('.markdown-content p, [data-testid="tool-call-row"]'))
    .map((element) => (element.tagName === 'P' ? element : element.lastElementChild!).textContent);

const LINES = ['Looking now.', 'Search open jobs', 'Look up docs (failed)', 'No jobs are open.'];

function selectNode(element: Element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

describe('ToolCallRow', () => {
  const shapeOf = (status: ChatToolCallStatus) => {
    const { container } = render(
      <ToolCallRow part={{ kind: 'tool_call', toolCallId: 'a', name: 'x', args: '{}', status }} />
    );
    return container.querySelector('svg')!;
  };

  test('spins until the call has a result', () => {
    for (const status of ['receiving-args', 'awaiting-approval', 'running'] as const) {
      expect(shapeOf(status)).toHaveAttribute('data-testid', 'spinner');
    }
  });

  test('colors a finished call from the theme', () => {
    expect(shapeOf('done')).toHaveAttribute('stroke', defaultTheme.primaryColor);
    expect(shapeOf('error')).toHaveAttribute('stroke', defaultTheme.errorTextColor);
    expect(shapeOf('rejected')).toHaveAttribute('stroke', 'currentColor');
    expect(shapeOf('aborted')).toHaveAttribute('stroke', 'currentColor');
  });
});

describe('tool call rows in an answer', () => {
  beforeEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  test('sit where the calls were made, the same while streaming and once saved', () => {
    expect(linesOf(render(streamingPanel()).container)).toEqual(LINES);
    expect(linesOf(render(savedPanel()).container)).toEqual(LINES);
  });

  test('stay the same elements when the answer is saved, with the selection and the open thinking section', () => {
    const { container, rerender, getByTestId } = render(streamingPanel());
    const rows = Array.from(container.querySelectorAll('[data-testid="tool-call-row"]'));
    fireEvent.click(getByTestId('thinking-toggle'));
    selectNode(container.querySelectorAll('.markdown-content p')[1]);

    rerender(savedPanel());

    expect(Array.from(container.querySelectorAll('[data-testid="tool-call-row"]'))).toEqual(rows);
    expect(getByTestId('thinking-content')).toBeInTheDocument();
    expect(window.getSelection()!.toString()).toBe('No jobs are open.');
    expect(container.contains(window.getSelection()!.anchorNode)).toBe(true);
  });

  test('a new call leaves the text above it alone', () => {
    const { container, rerender } = render(streamingPanel(streamed.slice(0, 2)));
    selectNode(container.querySelector('.markdown-content p')!);

    rerender(streamingPanel(streamed.slice(0, 3)));

    expect(rowsOf(container)).toEqual([['done', 'Search open jobs']]);
    expect(window.getSelection()!.toString()).toBe('Looking now.');
  });

  test('a call before any text shows its row, and the dots only once nothing runs', () => {
    const running: ChatStreamingPart = {
      kind: 'tool_call', toolCallId: 'a', name: 'searchJobs', args: '{"purpose":"Search open jobs"}', status: 'running',
    };
    const { container, rerender } = render(streamingPanel([running]));
    expect(rowsOf(container)).toEqual([['running', 'Search open jobs...']]);
    expect(container.querySelector('.dots')).toBeNull();

    rerender(streamingPanel([{ ...running, status: 'done', result: '{}' }]));
    expect(rowsOf(container)).toEqual([['done', 'Search open jobs']]);
    expect(container.querySelectorAll('.dots')).toHaveLength(1);
  });

  test('a tool with `callLabel: false` has no row, in both', () => {
    const hiddenCall: ChatStreamingPart = { kind: 'tool_call', toolCallId: 'q', name: 'askUser', args: '{}', status: 'running' };
    expect(linesOf(render(streamingPanel([streamed[1], hiddenCall])).container)).toEqual(['Looking now.']);

    const { container } = render(savedPanel([
      user,
      { id: 's1', role: 'assistant', content: 'Which one?', createdAt: at, toolCalls: [{ id: 'q', type: 'function', function: { name: 'askUser', arguments: '{}' } }] },
      { id: 'r1', role: 'tool', content: '{}', toolCallId: 'q', createdAt: at },
      { id: ANSWER_ID, role: 'assistant', content: 'Done.', createdAt: at },
    ]));
    expect(linesOf(container)).toEqual(['Which one?', 'Done.']);
  });

  test('a run stopped before any text shows its calls above the notice', () => {
    const { container, getByTestId } = render(savedPanel([
      user,
      { id: 's1', role: 'assistant', content: '', createdAt: at, toolCalls: [{ id: 'a', type: 'function', function: { name: 'searchJobs', arguments: '{"purpose":"Search open jobs"}' } }] },
      { id: 'r1', role: 'tool', content: '{"aborted":true}', toolCallId: 'a', createdAt: at },
      { id: 'n', role: 'assistant', content: 'Generation stopped.', displayMode: 'info', createdAt: at },
    ]));
    expect(rowsOf(container)).toEqual([['aborted', 'Search open jobs (stopped)']]);
    expect(getByTestId('chat-message-info')).toHaveTextContent(/^Generation stopped\.$/);
  });

  test('a saved answer whose content a custom slot edited shows that content, with the rows above it', () => {
    const Message = (props: ChatMessageSlotProps) => (
      <DefaultMessage {...props} message={{ ...props.message, content: 'Edited.' }} />
    );
    const { container } = render(panel({ messages: saved.slice(1), components: { Message } }));
    expect(linesOf(container)).toEqual(['Search open jobs', 'Look up docs (failed)', 'Edited.']);
  });
});
