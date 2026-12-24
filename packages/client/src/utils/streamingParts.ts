import type { ChatStreamingPart } from '../providers/chat/runStream';
import type { ReasoningPart } from '../types';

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
 * Whether the answer itself has started, that is, whether any step has produced
 * text or reasoning.
 *
 * A tool call opens a part before the answer says anything, and a step opens an
 * empty text part before its first delta. Neither is something to show, so the
 * run stays with the pending indicator until this turns true.
 */
export function hasStreamedAnswerContent(parts: ChatStreamingPart[]): boolean {
  return parts.some((part) => part.kind !== 'tool_call' && part.text.length > 0);
}
