import type { ClientSession } from '../agents/types';
import type { ToolExecutor } from '../agents/toolApproval';
import { createAbortError } from './abortReason';

/**
 * Creates execute function for client-side tools.
 * Note: TOOL_CALL events are emitted from the stream loop, not here.
 * The toolCallId and the run's abortSignal are provided by AI SDK in the execute options.
 *
 * @param session - The client session containing pendingToolCalls map
 * @returns An async function that waits for client tool execution and returns the result
 */
export function createClientToolExecutor(session: ClientSession): ToolExecutor {
  return async (_args, { toolCallId, abortSignal: signal }) => {
    // Wait for client to send result (async - can take as long as needed)
    const result = await new Promise<string>((resolve, reject) => {
      // Check if already aborted (e.g., client disconnected before tool call started)
      if (signal?.aborted) {
        reject(createAbortError(signal));
        return;
      }

      session.pendingToolCalls.set(toolCallId, resolve);

      // Listen for abort signal to reject the promise (client disconnect or explicit abort)
      signal?.addEventListener('abort', () => {
        session.pendingToolCalls.delete(toolCallId);
        reject(createAbortError(signal));
      }, { once: true });
    });

    return JSON.parse(result);
  };
}
