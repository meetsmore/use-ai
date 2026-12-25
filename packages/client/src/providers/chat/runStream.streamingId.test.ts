import { describe, it, expect, mock } from 'bun:test';
import { EventType } from '../../types';
import { streamedRun, newRunStream, clientStub } from '../../../test/streamed-run';

/**
 * The streaming answer and the persisted answer render under the same React
 * key, so the id the answer will be saved with must be known while it streams.
 */
describe('RunStream — streaming message id', () => {
  it('has no id before a run starts', () => {
    const stream = newRunStream();
    expect(stream.streamingMessageId).toBeNull();
  });

  it('assigns an id at RUN_STARTED and persists the answer under that id at RUN_FINISHED', async () => {
    const saveResponse = mock(async () => {});
    const stream = newRunStream();
    const run = streamedRun(saveResponse);
    const { client } = clientStub('Hello');

    await stream.handleServerEvent(client, { type: EventType.RUN_STARTED, threadId: 't', runId: 'run-1' }, run);
    const id = stream.streamingMessageId;
    expect(id).toEqual(expect.any(String));

    await stream.handleServerEvent(client, { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: 'Hello' }, run);
    await stream.handleServerEvent(client, { type: EventType.RUN_FINISHED, threadId: 't', runId: 'run-1' }, run);

    expect(saveResponse).toHaveBeenCalledTimes(1);
    const [content, displayMode, , , messageId] = saveResponse.mock.calls[0];
    expect(content).toBe('Hello');
    expect(displayMode).toBeUndefined();
    expect(messageId).toBe(id);
  });

  it('persists the partial answer under the streaming id when the user stops the run', async () => {
    const saveResponse = mock(async () => {});
    const stream = newRunStream();
    const run = streamedRun(saveResponse);
    const { client } = clientStub('Partial');

    await stream.handleServerEvent(client, { type: EventType.RUN_STARTED, threadId: 't', runId: 'run-1' }, run);
    const id = stream.streamingMessageId;

    stream.saveStoppedRun(run, client);

    expect(saveResponse).toHaveBeenCalledTimes(2);
    expect(saveResponse.mock.calls[0][4]).toBe(id);
    // The abort notice is a separate bubble and must not reuse the answer's id.
    expect(saveResponse.mock.calls[1][1]).toBe('info');
    expect(saveResponse.mock.calls[1][4]).toBeUndefined();
  });

  it('uses a fresh id for each run', async () => {
    const { client } = clientStub();
    const first = newRunStream();
    const second = newRunStream();
    await first.handleServerEvent(client, { type: EventType.RUN_STARTED, threadId: 't', runId: 'run-1' }, streamedRun());
    await second.handleServerEvent(client, { type: EventType.RUN_STARTED, threadId: 't', runId: 'run-2' }, streamedRun());
    expect(second.streamingMessageId).not.toBe(first.streamingMessageId);
  });
});
