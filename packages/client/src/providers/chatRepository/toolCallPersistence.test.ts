import { describe, it, expect, beforeEach } from 'bun:test';
import { LocalStorageChatRepository } from './LocalStorageChatRepository';
import type { PersistedMessage } from './types';
import { transformMessagesToClientFormat } from '../../utils/messageConversion';
import { storeNewChat } from '../../../test/store-new-chat';

class MockStorage implements Storage {
  private data: Map<string, string> = new Map();

  get length(): number {
    return this.data.size;
  }

  clear(): void {
    this.data.clear();
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  key(index: number): string | null {
    const keys = Array.from(this.data.keys());
    return keys[index] ?? null;
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

/**
 * Tool calls and their results are stored with the chat, so the history sent to the model
 * after a page reload still has its tool_use and tool_result blocks.
 */
describe('Tool call data persistence', () => {
  let storage: MockStorage;
  let repository: LocalStorageChatRepository;

  beforeEach(() => {
    storage = new MockStorage();
    repository = new LocalStorageChatRepository(storage);
  });

  describe('PersistedMessage type should support tool call fields', () => {
    it('should support toolCalls on assistant messages', async () => {
      const chatId = await storeNewChat(repository);
      const chat = await repository.loadChat(chatId);

      if (!chat) throw new Error('Chat not found');

      const msg: PersistedMessage = {
        id: 'msg_1',
        role: 'assistant',
        content: '',
        createdAt: new Date(),
        toolCalls: [
          {
            id: 'toolu_123',
            type: 'function',
            function: {
              name: 'addTodo',
              arguments: '{"text":"buy groceries"}',
            },
          },
        ],
      };

      chat.messages.push(msg);
      await repository.saveChat(chat);

      const loadedChat = await repository.loadChat(chatId);
      const loadedMsg = loadedChat!.messages[0];

      expect(loadedMsg.toolCalls).toBeDefined();
      expect(loadedMsg.toolCalls!.length).toBe(1);
      expect(loadedMsg.toolCalls![0].function.name).toBe('addTodo');
    });

    it('should support toolCallId on tool messages', async () => {
      const chatId = await storeNewChat(repository);
      const chat = await repository.loadChat(chatId);

      if (!chat) throw new Error('Chat not found');

      const toolMsg: PersistedMessage = {
        id: 'msg_tool_1',
        role: 'tool',
        content: '{"success":true}',
        createdAt: new Date(),
        toolCallId: 'toolu_123',
      };

      chat.messages.push(toolMsg);
      await repository.saveChat(chat);

      const loadedChat = await repository.loadChat(chatId);
      const loadedMsg = loadedChat!.messages[0];

      expect(loadedMsg.toolCallId).toBe('toolu_123');
    });
  });

  describe('Full save/load round-trip should preserve conversation with tool calls', () => {
    it('should preserve complete conversation including tool exchanges after reload', async () => {
      const chatId = await storeNewChat(repository);
      const chat = await repository.loadChat(chatId);

      if (!chat) throw new Error('Chat not found');

      // A complete conversation with tool calls
      chat.messages.push(
        {
          id: 'msg_user_1',
          role: 'user',
          content: 'Add a todo: buy groceries',
          createdAt: new Date(),
        },
        {
          id: 'msg_assistant_1',
          role: 'assistant',
          content: '',
          createdAt: new Date(),
          toolCalls: [
            {
              id: 'toolu_123',
              type: 'function',
              function: {
                name: 'addTodo',
                arguments: '{"text":"buy groceries"}',
              },
            },
          ],
        },
        {
          id: 'msg_tool_1',
          role: 'tool',
          content: '{"success":true,"message":"Todo added"}',
          createdAt: new Date(),
          toolCallId: 'toolu_123',
        },
        {
          id: 'msg_assistant_2',
          role: 'assistant',
          content: "I've added 'buy groceries' to your todo list.",
          createdAt: new Date(),
        },
      );

      await repository.saveChat(chat);

      // Simulate page reload: load from storage → transform to client format
      const loadedChat = await repository.loadChat(chatId);
      expect(loadedChat).not.toBeNull();
      expect(loadedChat!.messages).toHaveLength(4);

      const clientMessages = transformMessagesToClientFormat(
        loadedChat!.messages
      );

      // After full round-trip, we should have 4 messages
      expect(clientMessages).toHaveLength(4);

      // The assistant message with tool calls should still have them
      const assistantWithTools = clientMessages.find(
        (m) => m.id === 'msg_assistant_1'
      );
      expect(assistantWithTools).toBeDefined();
      expect(assistantWithTools!.toolCalls).toBeDefined();

      // The tool message should still have toolCallId
      const toolMsg = clientMessages.find((m) => m.id === 'msg_tool_1');
      expect(toolMsg).toBeDefined();
      expect(toolMsg!.toolCallId).toBe('toolu_123');
      expect(toolMsg!.role).toBe('tool');
    });
  });
});
