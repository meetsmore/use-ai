import { describe, it, expect, mock } from 'bun:test';
import { defaultStrings } from '../../theme/strings';
import { ErrorCode, EventType } from '../../types';
import { UseAIClient } from '../../client';
import { deliverToRun } from '../../../test/deliver-to-run';
import { streamedRun, newRunStream, clientStub } from '../../../test/streamed-run';

describe('RunStream — abort handling', () => {
  it('stopping mid text-stream saves the partial reply plus a separate info bubble', async () => {
    // As the real saveResponse: the chat in memory is changed before it returns. The run
    // ends right after saveStoppedRun, so both saves must have been made by then.
    const store: Array<{ content: string; displayMode?: string }> = [];
    const saveResponse = mock(async (content: string, displayMode?: string) => {
      store.push({ content, displayMode });
    });
    const stream = newRunStream();
    const run = streamedRun(saveResponse);

    const { client, finalizeRun } = clientStub('Hello, this is a partial respo');

    await stream.handleServerEvent(client, {
      type: EventType.RUN_STARTED,
      threadId: 't1',
      runId: 'run-abc',
      traceId: 'trace-abc',
      timestamp: Date.now(),
    } as never, run);
    // Nothing comes from the server: the stop is recorded from what the page has.
    stream.saveStoppedRun(run, client);

    expect(finalizeRun).toHaveBeenCalledWith({ aborted: true });
    expect(saveResponse).toHaveBeenCalledTimes(2);

    // First bubble: the partial reply (normal, non-error, carries context).
    const [content, displayMode, traceId] = saveResponse.mock.calls[0];
    expect(content).toBe('Hello, this is a partial respo');
    expect(displayMode).toBeUndefined(); // NOT 'error'
    // The trace RUN_STARTED named: the partial answer has feedback buttons. Never the run id.
    expect(traceId).toBe('trace-abc');

    // Second bubble: the display-only interruption notice.
    const [noticeContent, noticeMode, noticeTraceId] = saveResponse.mock.calls[1];
    expect(noticeContent).toBe(defaultStrings.notices.aborted);
    expect(noticeMode).toBe('info');
    expect(noticeTraceId).toBeUndefined();

    expect(store).toEqual([
      { content: 'Hello, this is a partial respo', displayMode: undefined },
      { content: defaultStrings.notices.aborted, displayMode: 'info' },
    ]);
  });

  it('stopping before the server started the run saves the notice only, not the text of the run before', () => {
    const saveResponse = mock(async () => {});
    const stream = newRunStream();
    const run = streamedRun(saveResponse);
    // A real client, with the run before this one answered and finished.
    const client = new UseAIClient('http://localhost:8081');
    for (const event of [
      { type: EventType.RUN_STARTED, threadId: 't1' },
      { type: EventType.TEXT_MESSAGE_START, messageId: 'm1', role: 'assistant' },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm1', delta: 'the previous answer' },
      { type: EventType.TEXT_MESSAGE_END, messageId: 'm1' },
      { type: EventType.RUN_FINISHED, threadId: 't1' },
    ]) deliverToRun(client, event);
    expect(client.currentMessageContent).toBe('the previous answer');
    // The next run is sent, and the server has not started it: the client holds only this run.
    void client.sendPrompt('next');

    stream.saveStoppedRun(run, client);
    // A run that was not sent yet has no client to read from.
    stream.saveStoppedRun(run, null);

    expect(saveResponse.mock.calls).toEqual([
      [defaultStrings.notices.aborted, 'info'],
      [defaultStrings.notices.aborted, 'info'],
    ] as never);
  });

  it('stopping mid tool-execution saves the notice without an empty text bubble', async () => {
    const saveResponse = mock(async () => {});
    const stream = newRunStream();
    const run = streamedRun(saveResponse);

    const { client, finalizeRun } = clientStub();

    await stream.handleServerEvent(client, {
      type: EventType.RUN_STARTED,
      threadId: 't1',
      runId: 'run-xyz',
      timestamp: Date.now(),
    } as never, run);

    stream.saveStoppedRun(run, client);

    expect(finalizeRun).toHaveBeenCalledTimes(1);
    expect(saveResponse).toHaveBeenCalledTimes(1);

    const [content, displayMode, traceId] = saveResponse.mock.calls[0];
    // No streamed text → no placeholder text bubble. The steps the run finished are the
    // run's to save: see "a tool call that ran is in the next run's history" in the
    // provider's tests.
    expect(content).toBe(defaultStrings.notices.aborted);
    expect(displayMode).toBe('info');
    // The trace id goes with the text of an answer. The notice has none: no feedback buttons.
    expect(traceId).toBeUndefined();
  });

  it('a RUN_ERROR from the server is saved as an error message', async () => {
    const saveResponse = mock(async () => {});
    const stream = newRunStream();
    const run = streamedRun(saveResponse);

    const { client, finalizeRun } = clientStub();

    await stream.handleServerEvent(client, {
      type: EventType.RUN_ERROR,
      message: ErrorCode.API_OVERLOADED,
      timestamp: Date.now(),
    } as never, run);

    expect(finalizeRun).not.toHaveBeenCalled();
    expect(saveResponse).toHaveBeenCalledTimes(1);
    const [content, displayMode] = saveResponse.mock.calls[0];
    expect(content).toBe(defaultStrings.errors[ErrorCode.API_OVERLOADED]);
    expect(displayMode).toBe('error');
  });
});
