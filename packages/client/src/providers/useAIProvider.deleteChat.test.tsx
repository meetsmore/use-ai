import React, { useContext } from 'react';
import { describe, test, expect, mock, spyOn, beforeEach, afterEach } from 'bun:test';
import { render, act, waitFor } from '@testing-library/react';
import type { ChatUIContextValue } from '../components/UseAIChat';
import { LocalStorageChatRepository } from './chatRepository/LocalStorageChatRepository';

mock.module('socket.io-client', () => ({
  io: () => {
    const socket = {
      on: () => socket,
      emit: () => socket,
      disconnect: () => socket,
      connected: false,
      io: { engine: { transport: { name: 'websocket' }, on: () => {} } },
    };
    return socket;
  },
}));

const { UseAIProvider } = await import('./useAIProvider');
const { __UseAIChatContext } = await import('../components/UseAIChat');

let chat: ChatUIContextValue;
function Probe() {
  chat = useContext(__UseAIChatContext)!;
  return null;
}

describe('UseAIProvider — deleting a chat', () => {
  let logSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
    localStorage.clear();
  });

  afterEach(() => {
    logSpy.mockRestore();
    localStorage.clear();
  });

  /** Starts the provider with two chats; it opens one of them, `started`. */
  async function startWithTwoChats(repository: LocalStorageChatRepository) {
    const addChat = async (text: string) => {
      const id = await repository.createChat({ title: text });
      const stored = (await repository.loadChat(id))!;
      stored.messages.push({ id: `${id}-1`, role: 'user', content: text, createdAt: new Date() });
      await repository.saveChat(stored);
      return id;
    };
    const first = await addChat('first');
    const second = await addChat('second');

    render(
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository}>
        <Probe />
      </UseAIProvider>
    );
    await waitFor(() => expect(chat.messages).toHaveLength(1));

    const started = chat.history.currentId!;
    const other = started === first ? second : first;
    return { started, other, otherText: other === first ? 'first' : 'second' };
  }

  test('keeps the displayed chat when the chat used before it is deleted', async () => {
    const repository = new LocalStorageChatRepository();
    const { started, other, otherText } = await startWithTwoChats(repository);

    await act(async () => { await chat.history.load(other); });
    await act(async () => { await chat.history.delete(started); });

    expect(chat.history.currentId).toBe(other);
    expect(chat.messages.map((message) => message.content)).toEqual([otherText]);
    expect(await repository.loadChat(started)).toBeNull();
  });

  test('keeps a chat that was opened while the delete was being saved', async () => {
    let finishDelete = () => {};
    class SlowDeleteRepository extends LocalStorageChatRepository {
      async deleteChat(id: string) {
        await new Promise<void>((resolve) => { finishDelete = resolve; });
        await super.deleteChat(id);
      }
    }
    const { started, other, otherText } = await startWithTwoChats(new SlowDeleteRepository());

    const deleting = chat.history.delete(started);
    await act(async () => { await chat.history.load(other); });
    await act(async () => {
      finishDelete();
      await deleting;
    });

    expect(chat.history.currentId).toBe(other);
    expect(chat.messages.map((message) => message.content)).toEqual([otherText]);
  });
});
