import type { Chat, ChatRepository, CreateChatOptions } from '../src/providers/chatRepository/types';
import { generateChatId } from '../src/providers/chatRepository/types';

/**
 * Stores a chat without messages in `repository` and returns its id: `saveChat` with an id
 * the repository has not seen, which is how a repository gets a new chat.
 */
export async function storeNewChat(repository: ChatRepository, options?: CreateChatOptions): Promise<string> {
  const now = new Date();
  const chat: Chat = {
    id: generateChatId(),
    title: options?.title,
    messages: [],
    createdAt: now,
    updatedAt: now,
    metadata: options?.metadata,
    agent: options?.agent,
  };
  await repository.saveChat(chat);
  return chat.id;
}
