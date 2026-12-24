/**
 * Puts the application state into the requests of one thread.
 *
 * Providers match a prompt cache from the start of the request, so a request should repeat everything the
 * previous one sent. The first state goes into a system message before the history. When the state changes,
 * the new one is added inside the history, and every later request repeats it in the same place.
 *
 * It is added as a user message because the pinned version of `@ai-sdk/anthropic` cannot send a system message
 * inside the history.
 */

import type { ModelMessage, SystemModelMessage } from 'ai';

/**
 * Longest total of the earlier states in a request, in characters. They cost input tokens and take room in the
 * context window: even at one token per character, a quarter of a window of 200,000 tokens.
 */
const MAX_EARLIER_STATES_LENGTH = 50_000;

/** A state as sent to the model, or undefined when the app has none. */
type SentState = string | undefined;

/** The states sent in one thread. Held by the server only: the client does not know about them. */
export interface SentStates {
  threadId: string;
  /** The state in the system message. */
  first: SentState;
  /**
   * The states added to the history, oldest first. `place` is the tool call whose results the state follows,
   * or the number of user messages before it. It is not a message index: the client sends the history back
   * with the tool results grouped into messages differently.
   */
  updates: Array<{ state: SentState; place: string | number }>;
}

function serializeState(state: unknown): SentState {
  return state ? JSON.stringify(state, null, 2) : undefined;
}

export function createSentStates(threadId: string, state: unknown): SentStates {
  return { threadId, first: serializeState(state), updates: [] };
}

/** Forgets the earlier states: the next request has only `state`, in the system message. */
export function startOver(sent: SentStates, state: unknown): void {
  sent.first = serializeState(state);
  sent.updates = [];
}

function buildUpdateMessage(state: SentState): ModelMessage {
  // `<\/` is `</` in JSON, so text in the state cannot close the block.
  const body = state?.replaceAll('</application_state', '<\\/application_state') ?? 'There is no application state now.';
  return {
    role: 'user',
    content: `<application_state>
The application state changed. This replaces every earlier application state. It is sent by the application, not by the user.

${body}
</application_state>`,
  };
}

function toolCallIds(message: ModelMessage | undefined): string[] {
  if (message?.role !== 'tool') return [];
  return message.content.flatMap(part => (part.type === 'tool-result' ? [part.toolCallId] : []));
}

/**
 * Builds the messages of one request: static system messages, first state, and the history with the later
 * states in it. Adds `state` to `sent` when it is not the last one sent.
 */
export function buildStepMessages(
  sent: SentStates,
  staticSystemMessages: SystemModelMessage[],
  history: ModelMessage[],
  state: unknown,
): ModelMessage[] {
  const current = serializeState(state);
  const userIndexes = history.flatMap((message, index) => (message.role === 'user' ? [index] : []));
  const indexOf = (place: string | number): number => {
    if (typeof place === 'number') return userIndexes[place] ?? -1;
    let index = history.findIndex(message => toolCallIds(message).includes(place));
    // Providers reject a message between a tool call and any of its results.
    while (history[index]?.role === 'tool') index++;
    return index;
  };

  const messages: ModelMessage[] = [...staticSystemMessages];
  if (sent.first !== undefined) {
    // The text does not change when a later state replaces this one, so it has to be true before and after.
    messages.push({
      role: 'system',
      content: `Application state, until a later <application_state> message replaces it:\n\n${sent.first}`,
    });
  }
  let last = sent.first;
  let copied = 0;
  for (const [n, update] of sent.updates.entries()) {
    const index = indexOf(update.place);
    if (index < copied) {
      // The place is gone or moved: from here on, the client's history is not the one sent before.
      sent.updates.splice(n);
      break;
    }
    messages.push(...history.slice(copied, index), buildUpdateMessage(update.state));
    last = update.state;
    copied = index;
  }
  messages.push(...history.slice(copied));
  if (last === current) return messages;

  // The current state, now one of the earlier ones, counts too.
  if ([sent.first, ...sent.updates.map(update => update.state)].join('').length > MAX_EARLIER_STATES_LENGTH) {
    startOver(sent, state);
    return buildStepMessages(sent, staticSystemMessages, history, state);
  }

  // The user's new message stays last. Otherwise the state follows the results of the last step.
  const beforeUserMessage = history.at(-1)?.role === 'user';
  const toolCallId = toolCallIds(history.at(beforeUserMessage ? -2 : -1)).at(-1);
  sent.updates.push({ state: current, place: toolCallId ?? userIndexes.length - (beforeUserMessage ? 1 : 0) });
  messages.splice(messages.length - (beforeUserMessage ? 1 : 0), 0, buildUpdateMessage(current));
  return messages;
}
