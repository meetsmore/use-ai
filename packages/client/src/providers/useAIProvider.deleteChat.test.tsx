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

  test('keeps the displayed chat when the chat used before it is deleted', async () => {
    const repository = new LocalStorageChatRepository();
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

    // The provider starts in one chat; open the other one, without sending anything in it.
    const started = chat.history.currentId!;
    const opened = started === first ? second : first;
    await act(async () => { await chat.history.load(opened); });
    await act(async () => { await chat.history.delete(started); });

    expect(chat.history.currentId).toBe(opened);
    expect(chat.messages.map((message) => message.content)).toEqual([opened === first ? 'first' : 'second']);
    expect(await repository.loadChat(started)).toBeNull();
  });
});
