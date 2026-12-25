/**
 * Errors of a send that failed before the message was added to the chat. The chat UI puts
 * the text back into the input for these; after that point the message is already in the
 * chat, and putting it back would send it twice.
 */
const notAddedErrors = new WeakSet<object>();

/** Marks `error` as thrown before the message was added to the chat, and returns it. */
export function markMessageNotAdded(error: unknown): Error {
  const marked = error instanceof Error ? error : new Error(String(error));
  notAddedErrors.add(marked);
  return marked;
}

/**
 * The error of a send whose run the user stopped before it went to the server. Its name is
 * `AbortError`, like that of an aborted `fetch`: the user asked for it, so it is not shown
 * as a failure.
 */
export function runStoppedError(): Error {
  const error = new Error('The run was stopped');
  error.name = 'AbortError';
  return error;
}

/** Whether a send ended because the user stopped its run ({@link runStoppedError}). */
export function isRunStopped(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** Whether a send failed before its message was added to the chat. */
export function isMessageNotAdded(error: unknown): boolean {
  return typeof error === 'object' && error !== null && notAddedErrors.has(error);
}
