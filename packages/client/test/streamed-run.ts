import { mock } from 'bun:test';
import { RunStream, type RunStreamToolCalls, type StreamedRun } from '../src/providers/chat/runStream';
import type { UseAIClient } from '../src/client';
import type { PendingToolApproval } from '../src/providers/chat/runToolCalls';
import { defaultStrings } from '../src/theme/strings';

/** A run for a RunStream test: `saveResponse` records what the stream saves in it. */
export function streamedRun(
  saveResponse: StreamedRun['saveResponse'] = mock(() => {}),
  messageAdded = true,
) {
  return {
    messageAdded,
    saveResponse,
    saveSteps: mock(() => {}),
    end: mock((_reason: 'finished') => {}),
  };
}

/** The tool calls of a run for a RunStream test: the page has no tool, and every call is recorded. */
export function streamToolCalls(pendingApprovals: PendingToolApproval[] = []) {
  return {
    getTool: () => undefined,
    executeToolCall: mock(async () => {}),
    storePendingToolCall: mock(),
    handleApprovalRequest: mock(),
    pendingApprovals,
  } satisfies RunStreamToolCalls;
}

/** A RunStream with the default strings. */
export function newRunStream(toolCalls: RunStreamToolCalls = streamToolCalls()): RunStream {
  return new RunStream({ toolCalls, strings: () => defaultStrings, onChange: () => {} });
}

/**
 * A stub of `UseAIClient` with what a `RunStream` reads of it: the text and reasoning of
 * the step in progress, and no tool call. `finalizeRun` is a mock.
 */
export function clientStub(currentMessageContent = '') {
  const finalizeRun = mock(() => {});
  const client = {
    currentMessageContent,
    currentReasoningBlocks: [],
    finalizeRun,
    getToolCallData: () => undefined,
  } as unknown as UseAIClient;
  return { client, finalizeRun };
}
