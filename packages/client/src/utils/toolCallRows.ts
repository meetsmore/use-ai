import type { z } from 'zod';
import type { DefinedTool, ToolsDefinition } from '../defineTool';
import type { ChatStreamingPart, ChatToolCallPart, ChatToolCallStatus } from '../hooks/useServerEvents';
import type { UseAIStrings } from '../theme';
import { parseJson } from './toolCalls';

/** A stretch of the answer's text, or one tool call drawn between two of them. */
export type AnswerSegment =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'tool_call'; key: string; part: ChatToolCallPart };

function findTool(tools: ToolsDefinition, name: string): DefinedTool<z.ZodType> | undefined {
  return Object.hasOwn(tools, name) ? tools[name] : undefined;
}

/** Whether the call has no result yet. These states look the same in a row. */
export function isUnfinished(
  status: ChatToolCallStatus,
): status is 'receiving-args' | 'awaiting-approval' | 'running' {
  return status === 'receiving-args' || status === 'awaiting-approval' || status === 'running';
}

/** Whether the part is a tool call that gets a row, i.e. its tool did not set `callLabel: false`. */
export function isToolCallRow(part: ChatStreamingPart, tools: ToolsDefinition): part is ChatToolCallPart {
  return part.kind === 'tool_call' && findTool(tools, part.name)?._options?.callLabel !== false;
}

/**
 * Cuts a turn at its tool call rows. Text with no row in between stays one
 * segment, joined the way `getTextFromStreamingParts` joins it, so a turn
 * without rows renders as one block of text.
 *
 * The keys count the text segments and use the call ids, which are the same
 * while the turn streams and once it is saved. An empty text part (a step opens
 * one before its first delta) is skipped, as the saved turn has none.
 */
export function getAnswerSegments(parts: ChatStreamingPart[], tools: ToolsDefinition): AnswerSegment[] {
  const segments: AnswerSegment[] = [];
  let textCount = 0;
  for (const part of parts) {
    if (isToolCallRow(part, tools)) {
      segments.push({ kind: 'tool_call', key: `tool-${part.toolCallId}`, part });
    } else if (part.kind === 'text' && part.text) {
      const last = segments[segments.length - 1];
      if (last?.kind === 'text') last.text += `\n\n${part.text}`;
      else segments.push({ kind: 'text', key: `text-${textCount++}`, text: part.text });
    }
  }
  return segments;
}

/**
 * What the tool's `callLabel` says about this call, or undefined when it cannot
 * tell: the arguments are still arriving, or a saved call was made with
 * arguments the tool no longer accepts.
 */
function labelFromArgs(tool: DefinedTool<z.ZodType> | undefined, args: string): string | undefined {
  const callLabel = tool?._options?.callLabel;
  if (!tool || !callLabel) return undefined;
  try {
    const input = tool._zodSchema.safeParse(parseJson(args));
    const label = input.success ? callLabel(input.data) : undefined;
    return typeof label === 'string' ? label.trim() : undefined;
  } catch {
    // App code: a label that throws must not take the answer down with it.
    return undefined;
  }
}

/** The text of a call's row. Never the tool's name, which means nothing to the user. */
export function getToolCallText(part: ChatToolCallPart, tools: ToolsDefinition, strings: UseAIStrings): string {
  const tool = findTool(tools, part.name);
  const label = labelFromArgs(tool, part.args)
    // The title the call was made with. Another tool may have the name by now.
    || part.title
    || tool?._options?.annotations?.title
    || strings.toolCall.fallbackLabel;
  const status = isUnfinished(part.status) ? 'running' : part.status;
  // A function, so a "$&" in the label is not read as a replacement pattern.
  return strings.toolCall[status].replace('{label}', () => label);
}
