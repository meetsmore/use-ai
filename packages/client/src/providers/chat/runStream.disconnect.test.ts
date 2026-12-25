import { describe, it, expect, mock } from 'bun:test';
import { defaultStrings } from '../../theme/strings';
import { ErrorCode } from '../../types';
import { streamedRun, newRunStream } from '../../../test/streamed-run';

describe('RunStream.handleDisconnect', () => {
  function setup({ messageAdded }: { messageAdded: boolean }) {
    const saveResponse = mock(async () => {});
    const stream = newRunStream();
    const run = streamedRun(saveResponse, messageAdded);
    return { stream, saveResponse, onRunEnd: run.end, run };
  }

  it('ends the run and writes an error message under a message that is in the chat', () => {
    const { stream, saveResponse, onRunEnd, run } = setup({ messageAdded: true });
    stream.handleDisconnect(run);

    expect(stream.executingTool).toBeNull();
    expect(saveResponse).toHaveBeenCalledTimes(1);
    const [message, mode] = saveResponse.mock.calls[0];
    expect(message).toBe(defaultStrings.errors[ErrorCode.CONNECTION_LOST]);
    expect(mode).toBe('error');
    expect(onRunEnd).toHaveBeenCalledTimes(1);
  });

  it('ends a run whose message is not in the chat yet without an error message', () => {
    // Attachments are still being processed.
    const { stream, saveResponse, onRunEnd, run } = setup({ messageAdded: false });
    stream.handleDisconnect(run);

    expect(saveResponse).not.toHaveBeenCalled();
    expect(onRunEnd).toHaveBeenCalledTimes(1);
  });
});
