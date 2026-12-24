import type { PersistedMessage } from '../providers/chatRepository/types';
import type { Message as AGUIMessage, Message, MultimodalContent, ReasoningPart } from '../types';
import { getTextFromContent } from './messageContent';

/**
 * Transforms persisted messages to AG-UI message format for loading into client.
 * Preserves toolCalls on assistant messages and toolCallId on tool messages
 * so the server can reconstruct valid API messages.
 *
 * `info` messages (e.g. the "generation stopped" notice) are display-only and
 * dropped here so they never enter the AI context.
 *
 * @param sentContent - Returns a user message's content as it went to the model, when the
 *   caller still has it. It is used in place of the saved content, which cannot hold an
 *   attachment that was embedded in the message.
 */
export function transformMessagesToClientFormat(
  persistedMessages: PersistedMessage[],
  sentContent?: (message: PersistedMessage) => MultimodalContent[] | undefined,
): AGUIMessage[] {
  return persistedMessages
    .filter((msg) => msg.displayMode !== 'info')
    .map((msg): AGUIMessage => {
    switch (msg.role) {
      case 'tool':
        return {
          id: msg.id,
          role: 'tool',
          content: getTextFromContent(msg.content),
          toolCallId: msg.toolCallId || '',
        };
      case 'assistant':
        return {
          id: msg.id,
          role: 'assistant',
          content: getTextFromContent(msg.content),
          ...(msg.toolCalls && msg.toolCalls.length > 0 ? { toolCalls: msg.toolCalls } : {}),
          ...(msg.reasoningParts && msg.reasoningParts.length > 0 ? { reasoningParts: msg.reasoningParts } : {}),
        };
      case 'user': {
        const sent = sentContent?.(msg);
        if (sent) {
          return {
            id: msg.id,
            role: 'user',
            content: sent as unknown as Extract<AGUIMessage, { role: 'user' }>['content'],
          };
        }
        if (typeof msg.content === 'string') {
          return { id: msg.id, role: 'user', content: msg.content };
        }
        // Preserve the multipart structure so that, after reconstruction, the
        // LLM can still see the full original input (including transformed_file
        // text). transformed_file parts are wrapped in the same shape the server
        // emits on a fresh send (see packages/server/src/server.ts).
        //
        // The wire parts below intentionally use use-ai's content shape
        // ({ type:'image_ref'|'file_ref', ref }, the canonical MultimodalContent) to
        // match what client.sendPrompt emits. AG-UI content is a different,
        // source-based shape, so this boundary cast is required.
        const parts = msg.content.flatMap((p): MultimodalContent[] => {
          if (p.type === 'text' || p.type === 'hidden_text') {
            return [{ type: 'text', text: p.text }];
          }
          if (p.type === 'transformed_file') {
            return [{
              type: 'text',
              text: `[Content of file "${p.originalFile.name}" (${p.originalFile.mimeType})]:\n\n${p.text}`,
            }];
          }
          if (p.type === 'attachment_ref') {
            // Resendable: restore the ref wire part so the resolver at run start
            // can turn it back into a signed URL. image vs file is decided by mimeType.
            return [
              p.mimeType.startsWith('image/')
                ? { type: 'image_ref', ref: p.ref }
                : { type: 'file_ref', ref: p.ref, mimeType: p.mimeType, name: p.name },
            ];
          }
          // Metadata-only 'file' parts (the existing url path without a direct url)
          // cannot be reconstructed, so drop them and let the rest of the history load.
          return [];
        });
        return {
          id: msg.id,
          role: 'user',
          content: parts as unknown as Extract<AGUIMessage, { role: 'user' }>['content'],
        };
      }
    }
  });
}

/**
 * Extracts intermediate turn messages (assistant messages with tool calls and
 * tool result messages) from the messages of a run (`UseAIClient.runMessages`).
 * Converts them to `PersistedMessage[]` for storage.
 *
 * The final text-only assistant message is excluded here because it is
 * saved separately (`StreamedRun.saveResponse`).
 *
 * The messages are already in correct API order
 * (assistant(toolCalls) → tool results → assistant(text)) since the client
 * flushes per-step messages at STEP_FINISHED.
 */
export function extractTurnMessages(messages: Message[]): PersistedMessage[] {
  const result: PersistedMessage[] = [];

  for (const msg of messages) {
    if (msg.role === 'assistant' && 'toolCalls' in msg && msg.toolCalls) {
      const reasoningParts = ('reasoningParts' in msg && msg.reasoningParts)
        ? msg.reasoningParts as ReasoningPart[]
        : undefined;
      result.push({
        id: msg.id,
        role: 'assistant',
        content: typeof msg.content === 'string' ? msg.content : '',
        createdAt: new Date(),
        toolCalls: msg.toolCalls as PersistedMessage['toolCalls'],
        ...(reasoningParts ? { reasoningParts } : {}),
      });
    } else if (msg.role === 'tool') {
      result.push({
        id: msg.id,
        role: 'tool',
        content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content),
        createdAt: new Date(),
        toolCallId: ('toolCallId' in msg && msg.toolCallId) ? msg.toolCallId as string : undefined,
      });
    }
  }

  return result;
}
