import type { ChatStreamingPart } from '../hooks/useServerEvents';
import type { ToolsDefinition } from '../defineTool';
import type { ReasoningPart } from '../types';
import { isToolCallRow } from './toolCallRows';

/**
 * Flattening the ordered parts of an in-flight run into what one bubble shows.
 * This is display-only: the run itself is kept as parts, and persisted as the
 * per-step messages `mergeAssistantMessagesForDisplay` merges.
 *
 * Both helpers join with a blank line and skip empty steps because that is what
 * the merge does (`pendingTexts` only collects steps that produced text, joined
 * with '\n\n'). A bubble built from parts and the same bubble built from the
 * persisted message must produce an identical string: the two render one after
 * the other into the same element, and a difference remounts it, dropping any
 * selection the user was making.
 */
export function getTextFromStreamingParts(parts: ChatStreamingPart[]): string {
  return parts
    .flatMap((part) => (part.kind === 'text' && part.text ? [part.text] : []))
    .join('\n\n');
}

/**
 * The reasoning so far, in the shape a persisted turn carries it. A block with
 * no text, or only whitespace, is left out as `getTurnParts` leaves it out.
 */
export function getReasoningPartsFromStreamingParts(parts: ChatStreamingPart[]): ReasoningPart[] {
  return parts.flatMap((part) =>
    part.kind === 'reasoning' && part.text.trim() ? [{ text: part.text }] : [],
  );
}

/**
 * Whether the answer has something to show: text, reasoning or a tool call row.
 *
 * A step opens an empty text part before its first delta, and a tool can ask
 * for no row (`callLabel: false`). Neither is something to show, so the run
 * stays with the pending indicator until this turns true.
 */
export function hasStreamedAnswerContent(parts: ChatStreamingPart[], tools: ToolsDefinition): boolean {
  return parts.some((part) => (part.kind === 'tool_call' ? isToolCallRow(part, tools) : part.text.length > 0));
}
