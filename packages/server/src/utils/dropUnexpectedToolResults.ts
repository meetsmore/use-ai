import type { Message } from '@meetsmore-oss/use-ai-core';

/**
 * Removes results of a tool call after its first, and results of no call.
 * Anthropic refuses the whole history for one of them ("unexpected `tool_use_id`
 * found in `tool_result` blocks"). Older clients saved them, for example after
 * running a call the server had refused (see ToolCallEndExtensions). The first
 * result is kept: for a refused call it is what the AI was told.
 *
 * Returns the original `messages` reference when nothing is removed.
 */
export function dropUnexpectedToolResults(messages: Message[]): { messages: Message[]; dropped: number } {
  const unanswered = new Set<string>();
  const out = messages.filter((msg) => {
    if (msg.role === 'assistant') msg.toolCalls?.forEach((toolCall) => unanswered.add(toolCall.id));
    if (msg.role !== 'tool') return true;
    // Both spellings, as in the server's message conversion.
    return unanswered.delete((msg as { tool_call_id?: string }).tool_call_id || msg.toolCallId);
  });
  const dropped = messages.length - out.length;
  return { messages: dropped > 0 ? out : messages, dropped };
}
