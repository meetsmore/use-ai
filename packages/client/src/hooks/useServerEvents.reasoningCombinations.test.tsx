import React from 'react';
import { describe, it, expect, mock } from 'bun:test';
import { renderHook, act, render, fireEvent } from '@testing-library/react';
import { useServerEvents, type ChatStreamingPart } from './useServerEvents';
import { defaultStrings } from '../theme/strings';
import { EventType } from '../types';
import type { AGUIEvent, ReasoningPart } from '../types';
import type { PendingToolApproval, UseToolSystemReturn } from './useToolSystem';
import { UseAIClient } from '../client';
import { getTurnParts } from '../utils/toolCalls';
import { mergeAssistantMessagesForDisplay } from '../utils/mergeAssistantMessages';
import { DefaultMessage } from '../components/chatSlots/DefaultMessage';
import type { PersistedMessage } from '../providers/chatRepository/types';

/**
 * A reasoning block can arrive with text, with whitespace only, or with no
 * text at all (the provider returned only an encrypted value), in any step of
 * a run and next to text and tool calls. Each run below is streamed through a
 * real client and the hook, then read back as the saved turn, and both forms
 * are drawn by the default message. Whatever the mix, the two must agree: a
 * thinking toggle exists only when some block has text, and it opens onto that
 * text only.
 */

/** One step of a run: its reasoning blocks ('' is a block with no delta), then text, then a tool call. */
type Step = { reasoning?: string[]; text?: string; tool?: string };

const SIGNATURE = JSON.stringify({ anthropic: { signature: 'sig' } });

const RUNS: Array<{ name: string; steps: Step[] }> = [
  { name: 'no reasoning', steps: [{ text: 'It is noon.' }] },
  { name: 'one block with text', steps: [{ reasoning: ['Need the time.'], text: 'It is noon.' }] },
  { name: 'one block without text', steps: [{ reasoning: [''], text: 'It is noon.' }] },
  { name: 'one block of whitespace', steps: [{ reasoning: ['\n\n'], text: 'It is noon.' }] },
  { name: 'a block without text, then one with text', steps: [{ reasoning: ['', 'Need the time.'], text: 'It is noon.' }] },
  { name: 'a block with text, then one without', steps: [{ reasoning: ['Need the time.', ''], text: 'It is noon.' }] },
  { name: 'a block without text between two with text', steps: [{ reasoning: ['Need the time.', '', 'And the date.\n\n'], text: 'It is noon.' }] },
  { name: 'several blocks, none with text', steps: [{ reasoning: ['', '\n\n', ' '], text: 'It is noon.' }] },
  {
    name: 'no text before a tool call, text after it',
    steps: [{ reasoning: [''], tool: 'tc1' }, { reasoning: ['Now the answer.'], text: 'It is noon.' }],
  },
  {
    name: 'text before a tool call, none after it',
    steps: [{ reasoning: ['Need the time.'], text: 'Checking.', tool: 'tc1' }, { reasoning: [''], text: 'It is noon.' }],
  },
  {
    name: 'no text in any step of a run with tool calls',
    steps: [{ reasoning: [''], text: 'Checking.', tool: 'tc1' }, { reasoning: ['\n\n'], tool: 'tc2' }, { reasoning: [''], text: 'It is noon.' }],
  },
  {
    name: 'no text in the middle step only',
    steps: [{ reasoning: ['Need the time.'], tool: 'tc1' }, { reasoning: [''], tool: 'tc2' }, { reasoning: ['Now the answer.'], text: 'It is noon.' }],
  },
  {
    name: 'a step without reasoning before one without text',
    steps: [{ text: 'Checking.', tool: 'tc1' }, { reasoning: [''], text: 'It is noon.' }],
  },
];

function eventsFor(steps: Step[]): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [{ type: EventType.RUN_STARTED, threadId: 't', runId: 'run-1' }];
  steps.forEach((step, stepIndex) => {
    events.push({ type: EventType.STEP_STARTED, stepName: `step-${stepIndex}` });
    (step.reasoning ?? []).forEach((text, blockIndex) => {
      const id = `${stepIndex}-${blockIndex}`;
      events.push({ type: EventType.REASONING_START, messageId: `r-${id}` });
      events.push({ type: EventType.REASONING_MESSAGE_START, messageId: `rm-${id}`, role: 'reasoning' });
      if (text) events.push({ type: EventType.REASONING_MESSAGE_CONTENT, messageId: `rm-${id}`, delta: text });
      events.push({ type: EventType.REASONING_MESSAGE_END, messageId: `rm-${id}` });
      events.push({ type: EventType.REASONING_ENCRYPTED_VALUE, subtype: 'message', entityId: `rm-${id}`, encryptedValue: SIGNATURE });
      events.push({ type: EventType.REASONING_END, messageId: `r-${id}` });
    });
    if (step.text) {
      events.push({ type: EventType.TEXT_MESSAGE_START, messageId: `tm-${stepIndex}`, role: 'assistant' });
      events.push({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: `tm-${stepIndex}`, delta: step.text });
      events.push({ type: EventType.TEXT_MESSAGE_END, messageId: `tm-${stepIndex}` });
    }
    if (step.tool) {
      events.push({ type: EventType.TOOL_CALL_START, toolCallId: step.tool, toolCallName: 'getServerTime' });
      events.push({ type: EventType.TOOL_CALL_ARGS, toolCallId: step.tool, delta: '{}' });
      events.push({ type: EventType.TOOL_CALL_END, toolCallId: step.tool });
      events.push({ type: EventType.TOOL_CALL_RESULT, messageId: `res-${step.tool}`, toolCallId: step.tool, content: '{"time":"noon"}', role: 'tool' });
    }
    events.push({ type: EventType.STEP_FINISHED, stepName: `step-${stepIndex}` });
  });
  return events;
}

function setup(pendingApprovals: PendingToolApproval[] = []) {
  const toolSystem = {
    aggregatedToolsRef: { current: {} },
    endRun: mock(),
    executeToolCall: mock(async () => undefined),
    storePendingToolCall: mock(),
    handleApprovalRequest: mock(),
    pendingApprovals,
  } as unknown as UseToolSystemReturn;
  const saveAIResponse = mock(async (..._args: unknown[]) => {});
  const hook = renderHook(() =>
    useServerEvents({ toolSystem, saveAIResponse, strings: defaultStrings }),
  );
  const client = new UseAIClient('http://localhost:8081');
  client.onToolResult((toolCallId, content) => hook.result.current.handleToolResult(toolCallId, content));
  const handleEvent = (client as unknown as { handleEvent(e: AGUIEvent): void }).handleEvent.bind(client);

  /** Sends the events to the client, then to the hook, as UseAIProvider does. */
  const emit = async (events: Array<Record<string, unknown>>) => {
    await act(async () => {
      for (const event of events) {
        const full = { timestamp: 0, ...event } as unknown as AGUIEvent;
        handleEvent(full);
        await hook.result.current.handleServerEvent(client, full);
      }
    });
  };

  /**
   * Ends the run and returns the turn as the chat saves it: the steps that
   * called tools, then the answer with the reasoning of its own step.
   */
  const finish = async (): Promise<PersistedMessage[]> => {
    await emit([{ type: EventType.RUN_FINISHED, threadId: 't', runId: 'run-1' }]);
    expect(saveAIResponse).toHaveBeenCalledTimes(1);
    const [content, , , turnMessages, reasoningParts, id] = saveAIResponse.mock.calls[0] as
      [string, unknown, unknown, PersistedMessage[] | undefined, ReasoningPart[] | undefined, string];
    return [
      ...(turnMessages ?? []),
      { id, role: 'assistant', content, createdAt: new Date(0), ...(reasoningParts?.length ? { reasoningParts } : {}) },
    ];
  };

  return { hook, emit, finish };
}

/** What a part shows, without the ids that differ between a run in flight and a saved turn. */
function shown(parts: ChatStreamingPart[]): string[] {
  return parts.map(part => (part.kind === 'tool_call' ? `tool:${part.toolCallId}` : `${part.kind}:${part.text}`));
}

/** The text the thinking toggle must open onto, or null when there must be no toggle. */
function expectedThinking(steps: Step[]): string | null {
  const texts = steps.flatMap(step => step.reasoning ?? []).map(text => text.trim()).filter(Boolean);
  return texts.length > 0 ? texts.join('\n\n') : null;
}

/** Draws the answer with the default message; returns the opened thinking text, or null without a toggle. */
function thinkingOf(props: { message: PersistedMessage; sourceMessages: PersistedMessage[]; streaming: boolean; streamingParts: ChatStreamingPart[] }): string | null {
  const view = render(<DefaultMessage {...props} index={0} isLast feedbackEnabled={false} />);
  try {
    const toggle = view.queryByTestId('thinking-toggle');
    if (!toggle) {
      expect(view.queryByTestId('thinking-timeline')).toBeNull();
      return null;
    }
    fireEvent.click(toggle);
    // A toggle must never open onto nothing.
    return view.getByTestId('thinking-content').textContent;
  } finally {
    view.unmount();
  }
}

describe('reasoning with and without text, streamed and saved', () => {
  for (const run of RUNS) {
    describe(run.name, () => {
      it('streams the parts the saved turn gives', async () => {
        const { hook, emit, finish } = setup();
        await emit(eventsFor(run.steps));
        const streamed = hook.result.current.streamingParts;

        expect(shown(streamed)).toEqual(shown(getTurnParts(await finish())));
        expect(streamed.filter(part => part.kind === 'reasoning').every(part => part.text.trim())).toBe(true);
      });

      it('never streams a reasoning part without text, at any point of the run', async () => {
        const { hook, emit } = setup();
        for (const event of eventsFor(run.steps)) {
          await emit([event]);
          const blank = hook.result.current.streamingParts.filter(part => part.kind === 'reasoning' && !part.text.trim());
          expect(blank).toEqual([]);
        }
      });

      it('keeps every block, with its encrypted value, in the saved turn', async () => {
        const { emit, finish } = setup();
        await emit(eventsFor(run.steps));
        const saved = (await finish()).filter(message => message.role === 'assistant');

        // Byte-identical text: the blocks are replayed to the provider.
        expect(saved.flatMap(message => message.reasoningParts ?? [])).toEqual(
          run.steps.flatMap(step => step.reasoning ?? []).map(text => ({ text, encryptedValue: SIGNATURE })),
        );
      });

      it('shows the thinking toggle only for text, the same while streaming and once saved', async () => {
        const { hook, emit, finish } = setup();
        await emit(eventsFor(run.steps));
        const streamingParts = hook.result.current.streamingParts;
        const turn = await finish();
        const merged = mergeAssistantMessagesForDisplay(turn).find(message => message.role === 'assistant')!;
        const expected = expectedThinking(run.steps);

        expect(thinkingOf({
          message: { id: 'a', role: 'assistant', content: '', createdAt: new Date(0) },
          sourceMessages: [],
          streaming: true,
          streamingParts,
        })).toBe(expected);
        expect(thinkingOf({ message: merged, sourceMessages: merged.sourceMessages, streaming: false, streamingParts: [] })).toBe(expected);
      });
    });
  }

  it('shows a block once its first text arrives, with the whitespace that came before it', async () => {
    const { hook, emit } = setup();
    await emit([
      { type: EventType.RUN_STARTED, threadId: 't', runId: 'run-1' },
      { type: EventType.REASONING_MESSAGE_START, messageId: 'rm-0', role: 'reasoning' },
    ]);
    expect(hook.result.current.streamingParts).toEqual([]);

    await emit([{ type: EventType.REASONING_MESSAGE_CONTENT, messageId: 'rm-0', delta: '\n' }]);
    expect(hook.result.current.streamingParts).toEqual([]);

    await emit([{ type: EventType.REASONING_MESSAGE_CONTENT, messageId: 'rm-0', delta: 'Need the time.' }]);
    expect(hook.result.current.streamingParts).toEqual([{ kind: 'reasoning', text: '\nNeed the time.' }]);
  });

  it('marks a call awaiting approval when an empty reasoning block came before it', async () => {
    const approval: PendingToolApproval = { toolCallId: 'tc1', toolCallName: 'getServerTime', toolCallArgs: {} };
    const { hook, emit } = setup([approval]);
    await emit([
      { type: EventType.RUN_STARTED, threadId: 't', runId: 'run-1' },
      { type: EventType.REASONING_MESSAGE_START, messageId: 'rm-0', role: 'reasoning' },
      { type: EventType.REASONING_MESSAGE_END, messageId: 'rm-0' },
      { type: EventType.TOOL_CALL_START, toolCallId: 'tc1', toolCallName: 'getServerTime' },
      { type: EventType.TOOL_CALL_ARGS, toolCallId: 'tc1', delta: '{}' },
      { type: EventType.TOOL_CALL_END, toolCallId: 'tc1' },
    ]);

    expect(hook.result.current.streamingParts).toEqual([
      { kind: 'tool_call', toolCallId: 'tc1', name: 'getServerTime', args: '{}', status: 'awaiting-approval' },
    ]);
  });
});
