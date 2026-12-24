import { describe, it, expect, beforeEach } from 'bun:test';
import { LocalStorageChatRepository } from './LocalStorageChatRepository';
import type { Chat } from './types';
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

describe('LocalStorageChatRepository', () => {
  let storage: MockStorage;
  let repository: LocalStorageChatRepository;

  beforeEach(() => {
    storage = new MockStorage();
    repository = new LocalStorageChatRepository(storage);
  });

  describe('a new chat', () => {
    it('should keep its title', async () => {
      const chatId = await storeNewChat(repository, { title: 'Test Chat' });
      const chat = await repository.loadChat(chatId);

      expect(chat).not.toBeNull();
      expect(chat!.title).toBe('Test Chat');
    });

    it('should persist the agent the chat is bound to', async () => {
      const chatId = await storeNewChat(repository, { agent: 'document-agent' });

      expect((await repository.loadChat(chatId))!.agent).toBe('document-agent');
      expect((await repository.listChats())[0].agent).toBe('document-agent');
    });

    it('should keep its empty messages', async () => {
      const chatId = await storeNewChat(repository);
      const chat = await repository.loadChat(chatId);

      expect(chat!.messages).toEqual([]);
    });

    it('should add chat ID to index', async () => {
      const chatId = await storeNewChat(repository);
      const chats = await repository.listChats();

      expect(chats).toHaveLength(1);
      expect(chats[0].id).toBe(chatId);
    });
  });

  describe('loadChat', () => {
    it('should return null for non-existent chat', async () => {
      const chat = await repository.loadChat('non-existent-id');
      expect(chat).toBeNull();
    });

    it('should load an existing chat', async () => {
      const chatId = await storeNewChat(repository, { title: 'My Chat' });
      const chat = await repository.loadChat(chatId);

      expect(chat).not.toBeNull();
      expect(chat!.id).toBe(chatId);
      expect(chat!.title).toBe('My Chat');
    });

    it('should deserialize dates correctly', async () => {
      const chatId = await storeNewChat(repository);
      const chat = await repository.loadChat(chatId);

      expect(chat!.createdAt).toBeInstanceOf(Date);
      expect(chat!.updatedAt).toBeInstanceOf(Date);
    });

    it('should deserialize message dates correctly', async () => {
      const chatId = await storeNewChat(repository);
      const chat = await repository.loadChat(chatId);

      if (chat) {
        chat.messages.push({
          id: 'msg1',
          role: 'user',
          content: 'Hello',
          createdAt: new Date(),
        });
        await repository.saveChat(chat);
      }

      const loadedChat = await repository.loadChat(chatId);
      expect(loadedChat!.messages[0].createdAt).toBeInstanceOf(Date);
    });
  });

  describe('saveChat', () => {
    it('should save a chat', async () => {
      const chatId = await storeNewChat(repository);
      const chat = await repository.loadChat(chatId);

      chat!.messages.push({
        id: 'msg1',
        role: 'user',
        content: 'Test message',
        createdAt: new Date(),
      });

      await repository.saveChat(chat!);

      const loadedChat = await repository.loadChat(chatId);
      expect(loadedChat!.messages).toHaveLength(1);
      expect(loadedChat!.messages[0].content).toBe('Test message');
    });

    it('should update the updatedAt timestamp', async () => {
      const chatId = await storeNewChat(repository);
      const chat = await repository.loadChat(chatId);
      const originalUpdatedAt = chat!.updatedAt;

      await new Promise(resolve => setTimeout(resolve, 10));

      await repository.saveChat(chat!);
      const loadedChat = await repository.loadChat(chatId);

      expect(loadedChat!.updatedAt.getTime()).toBeGreaterThan(originalUpdatedAt.getTime());
    });
  });

  describe('saveChat of a chat it does not have', () => {
    const newChat = (id: string): Chat => ({
      id,
      title: id,
      messages: [{ id: `${id}-m`, role: 'user', content: 'question', createdAt: new Date() }],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const storedKeys = () => Array.from({ length: storage.length }, (_, index) => storage.key(index)!)
      .filter(key => key.startsWith('use-ai:chat:'));

    it('stores it as a new chat and lists it', async () => {
      await repository.saveChat(newChat('a'));
      expect((await repository.listChats()).map(chat => chat.id)).toEqual(['a']);
      expect((await repository.loadChat('a'))!.messages).toHaveLength(1);
    });

    it('lists every chat when two are saved at the same time', async () => {
      await Promise.all([repository.saveChat(newChat('a')), repository.saveChat(newChat('b'))]);
      expect((await repository.listChats()).map(chat => chat.id).sort()).toEqual(['a', 'b']);
    });

    it('keeps the limit when two are saved at the same time', async () => {
      const limited = new LocalStorageChatRepository(storage, 2);
      await limited.saveChat(newChat('old'));
      await Promise.all([limited.saveChat(newChat('a')), limited.saveChat(newChat('b'))]);
      expect(storedKeys().length).toBe(2);
      expect((await limited.listChats()).map(chat => chat.id).sort()).toEqual(['a', 'b']);
    });

    it('goes on saving after a save failed', async () => {
      const setItem = storage.setItem.bind(storage);
      storage.setItem = () => { throw new Error('quota exceeded'); };
      await expect(repository.saveChat(newChat('a'))).rejects.toThrow('quota exceeded');
      storage.setItem = setItem;
      await repository.saveChat(newChat('b'));
      expect((await repository.listChats()).map(chat => chat.id)).toEqual(['b']);
    });
  });

  describe('deleteChat', () => {
    it('should delete a chat', async () => {
      const chatId = await storeNewChat(repository);
      await repository.deleteChat(chatId);

      const chat = await repository.loadChat(chatId);
      expect(chat).toBeNull();
    });

    it('should remove chat from index', async () => {
      const chatId = await storeNewChat(repository);
      await repository.deleteChat(chatId);

      const chats = await repository.listChats();
      expect(chats).toHaveLength(0);
    });

    it('should not throw when deleting non-existent chat', async () => {
      await expect(repository.deleteChat('non-existent-id')).resolves.toBeUndefined();
    });
  });

  describe('listChats', () => {
    it('should return empty array when no chats exist', async () => {
      const chats = await repository.listChats();
      expect(chats).toEqual([]);
    });

    it('should list all chats without messages', async () => {
      const chatId1 = await storeNewChat(repository, { title: 'Chat 1' });
      const chatId2 = await storeNewChat(repository, { title: 'Chat 2' });

      const chats = await repository.listChats();

      expect(chats).toHaveLength(2);
      expect(chats[0]).not.toHaveProperty('messages');
      expect(chats[1]).not.toHaveProperty('messages');
    });

    it('should sort chats by updatedAt descending', async () => {
      const chatId1 = await storeNewChat(repository, { title: 'Chat 1' });
      await new Promise(resolve => setTimeout(resolve, 10));
      const chatId2 = await storeNewChat(repository, { title: 'Chat 2' });

      const chats = await repository.listChats();

      expect(chats[0].id).toBe(chatId2);
      expect(chats[1].id).toBe(chatId1);
    });

    it('should respect limit option', async () => {
      await storeNewChat(repository, { title: 'Chat 1' });
      await storeNewChat(repository, { title: 'Chat 2' });
      await storeNewChat(repository, { title: 'Chat 3' });

      const chats = await repository.listChats({ limit: 2 });
      expect(chats).toHaveLength(2);
    });

    it('should respect offset option', async () => {
      await storeNewChat(repository, { title: 'Chat 1' });
      await new Promise(resolve => setTimeout(resolve, 10));
      await storeNewChat(repository, { title: 'Chat 2' });
      await new Promise(resolve => setTimeout(resolve, 10));
      await storeNewChat(repository, { title: 'Chat 3' });

      const chats = await repository.listChats({ offset: 1 });
      expect(chats).toHaveLength(2);
      expect(chats[0].title).toBe('Chat 2');
    });

    it('should respect both limit and offset', async () => {
      await storeNewChat(repository, { title: 'Chat 1' });
      await new Promise(resolve => setTimeout(resolve, 10));
      await storeNewChat(repository, { title: 'Chat 2' });
      await new Promise(resolve => setTimeout(resolve, 10));
      await storeNewChat(repository, { title: 'Chat 3' });

      const chats = await repository.listChats({ offset: 1, limit: 1 });
      expect(chats).toHaveLength(1);
      expect(chats[0].title).toBe('Chat 2');
    });
  });

  describe('deleteAll', () => {
    it('should delete all chats', async () => {
      await storeNewChat(repository, { title: 'Chat 1' });
      await storeNewChat(repository, { title: 'Chat 2' });
      await storeNewChat(repository, { title: 'Chat 3' });

      await repository.deleteAll();

      const chats = await repository.listChats();
      expect(chats).toEqual([]);
    });

    it('should clear the index', async () => {
      const chatId1 = await storeNewChat(repository);
      const chatId2 = await storeNewChat(repository);

      await repository.deleteAll();

      const chat1 = await repository.loadChat(chatId1);
      const chat2 = await repository.loadChat(chatId2);

      expect(chat1).toBeNull();
      expect(chat2).toBeNull();
    });
  });

  describe('metadata', () => {
    it('should create chat with initial metadata', async () => {
      const chatId = await storeNewChat(repository, {
        title: 'Test Chat',
        metadata: { source: 'test', priority: 'high' },
      });
      const chat = await repository.loadChat(chatId);

      expect(chat).not.toBeNull();
      expect(chat!.metadata).toEqual({ source: 'test', priority: 'high' });
    });

    it('should create chat without metadata when not provided', async () => {
      const chatId = await storeNewChat(repository, { title: 'Test Chat' });
      const chat = await repository.loadChat(chatId);

      expect(chat).not.toBeNull();
      expect(chat!.metadata).toBeUndefined();
    });

    it('should persist metadata through save/load cycle', async () => {
      const chatId = await storeNewChat(repository, {
        metadata: { documentType: 'invoice', extractFields: ['vendor', 'amount'] },
      });

      // Modify the chat and save
      const chat = await repository.loadChat(chatId);
      chat!.messages.push({
        id: 'msg1',
        role: 'user',
        content: 'Test message',
        createdAt: new Date(),
      });
      await repository.saveChat(chat!);

      // Reload and verify metadata is preserved
      const loadedChat = await repository.loadChat(chatId);
      expect(loadedChat!.metadata).toEqual({
        documentType: 'invoice',
        extractFields: ['vendor', 'amount'],
      });
    });

    it('should include metadata in listChats results', async () => {
      await storeNewChat(repository, {
        title: 'Chat 1',
        metadata: { source: 'programmatic' },
      });
      await storeNewChat(repository, {
        title: 'Chat 2',
        metadata: { source: 'manual' },
      });

      const chats = await repository.listChats();
      expect(chats).toHaveLength(2);
      expect(chats.find(c => c.title === 'Chat 1')?.metadata).toEqual({ source: 'programmatic' });
      expect(chats.find(c => c.title === 'Chat 2')?.metadata).toEqual({ source: 'manual' });
    });

    it('should handle complex metadata values', async () => {
      const complexMetadata = {
        stringValue: 'test',
        numberValue: 42,
        booleanValue: true,
        arrayValue: ['a', 'b', 'c'],
        nestedObject: {
          deep: {
            value: 'nested',
          },
        },
        nullValue: null,
      };

      const chatId = await storeNewChat(repository, { metadata: complexMetadata });
      const chat = await repository.loadChat(chatId);

      expect(chat!.metadata).toEqual(complexMetadata);
    });
  });

  describe('maxChats limit', () => {
    it('should enforce max chats limit when creating new chat', async () => {
      const smallRepository = new LocalStorageChatRepository(storage, 3);

      const chatId1 = await storeNewChat(smallRepository, { title: 'Chat 1' });
      await new Promise(resolve => setTimeout(resolve, 10));
      const chatId2 = await storeNewChat(smallRepository, { title: 'Chat 2' });
      await new Promise(resolve => setTimeout(resolve, 10));
      const chatId3 = await storeNewChat(smallRepository, { title: 'Chat 3' });
      await new Promise(resolve => setTimeout(resolve, 10));

      // This should delete Chat 1 (oldest)
      const chatId4 = await storeNewChat(smallRepository, { title: 'Chat 4' });

      const chats = await smallRepository.listChats();
      expect(chats).toHaveLength(3);

      const chat1 = await smallRepository.loadChat(chatId1);
      expect(chat1).toBeNull();

      const chat4 = await smallRepository.loadChat(chatId4);
      expect(chat4).not.toBeNull();
    });

    it('should delete oldest chat by updatedAt', async () => {
      const smallRepository = new LocalStorageChatRepository(storage, 2);

      const chatId1 = await storeNewChat(smallRepository, { title: 'Chat 1' });
      await new Promise(resolve => setTimeout(resolve, 10));
      const chatId2 = await storeNewChat(smallRepository, { title: 'Chat 2' });
      await new Promise(resolve => setTimeout(resolve, 10));

      // Update chat 1 so it's now the newest
      const chat1 = await smallRepository.loadChat(chatId1);
      if (chat1) {
        chat1.messages.push({
          id: 'msg1',
          role: 'user',
          content: 'Update',
          createdAt: new Date(),
        });
        await smallRepository.saveChat(chat1);
      }

      await new Promise(resolve => setTimeout(resolve, 10));

      // Verify chat1 has been updated more recently than chat2
      const chat1Loaded = await smallRepository.loadChat(chatId1);
      const chat2Loaded = await smallRepository.loadChat(chatId2);
      expect(chat1Loaded!.updatedAt.getTime()).toBeGreaterThan(chat2Loaded!.updatedAt.getTime());

      // This should delete Chat 2 (now the oldest by updatedAt)
      const chatId3 = await storeNewChat(smallRepository, { title: 'Chat 3' });

      const chats = await smallRepository.listChats();
      expect(chats).toHaveLength(2);

      const chat2After = await smallRepository.loadChat(chatId2);
      expect(chat2After).toBeNull();

      const chat1After = await smallRepository.loadChat(chatId1);
      const chat3After = await smallRepository.loadChat(chatId3);
      expect(chat1After).not.toBeNull();
      expect(chat3After).not.toBeNull();
    });

    it('should handle creating multiple chats over limit', async () => {
      const smallRepository = new LocalStorageChatRepository(storage, 3);

      const chatIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        chatIds.push(await storeNewChat(smallRepository, { title: `Chat ${i + 1}` }));
        await new Promise(resolve => setTimeout(resolve, 10));
      }

      const chats = await smallRepository.listChats();
      expect(chats).toHaveLength(3);

      // First two chats should be deleted
      const chat1 = await smallRepository.loadChat(chatIds[0]);
      const chat2 = await smallRepository.loadChat(chatIds[1]);
      expect(chat1).toBeNull();
      expect(chat2).toBeNull();

      // Last three chats should remain
      const chat3 = await smallRepository.loadChat(chatIds[2]);
      const chat4 = await smallRepository.loadChat(chatIds[3]);
      const chat5 = await smallRepository.loadChat(chatIds[4]);
      expect(chat3).not.toBeNull();
      expect(chat4).not.toBeNull();
      expect(chat5).not.toBeNull();
    });

    it('should default to 20 chats max', async () => {
      const defaultRepository = new LocalStorageChatRepository(storage);

      // Create 21 chats
      const chatIds: string[] = [];
      for (let i = 0; i < 21; i++) {
        chatIds.push(await storeNewChat(defaultRepository, { title: `Chat ${i + 1}` }));
        await new Promise(resolve => setTimeout(resolve, 5));
      }

      const chats = await defaultRepository.listChats();
      expect(chats).toHaveLength(20);

      // First chat should be deleted
      const firstChat = await defaultRepository.loadChat(chatIds[0]);
      expect(firstChat).toBeNull();

      // Last chat should exist
      const lastChat = await defaultRepository.loadChat(chatIds[20]);
      expect(lastChat).not.toBeNull();
    });
  });
});
