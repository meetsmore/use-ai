import React, { useContext } from 'react';
import { describe, test, expect, mock, spyOn, beforeEach, afterEach } from 'bun:test';
import { render, act, cleanup } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import type { ChatUIContextValue } from '../components/UseAIChat';

// Handlers the transport registers on the socket, so the test can play the server.
const socketHandlers = new Map<string, (payload?: unknown) => void>();
const sent: Array<{ type: string; data: Record<string, unknown> }> = [];
let socket: Socket & { connected: boolean };

function createMockSocket() {
  const mockSocket: Partial<Socket> & { connected: boolean } = {
    on: mock((name: string, handler: (payload?: unknown) => void) => {
      socketHandlers.set(name, handler);
      return mockSocket as Socket;
    }) as unknown as Socket['on'],
    emit: mock((_name: string, message: { type: string; data: Record<string, unknown> }) => {
      sent.push(message);
      return mockSocket as Socket;
    }) as unknown as Socket['emit'],
    connected: false,
    disconnect: mock(() => mockSocket as Socket),
    io: { engine: { transport: { name: 'websocket' }, on: mock() } } as unknown as Socket['io'],
  };
  socket = mockSocket as Socket & { connected: boolean };
  return mockSocket as Socket;
}

mock.module('socket.io-client', () => ({
  io: () => createMockSocket(),
}));

const { UseAIProvider, useAIContext } = await import('./useAIProvider');
const { __UseAIChatContext } = await import('../components/UseAIChat');

let chat: ChatUIContextValue;
let sendMessage: ReturnType<typeof useAIContext>['chat']['sendMessage'];
function Probe() {
  chat = useContext(__UseAIChatContext)!;
  sendMessage = useAIContext().chat.sendMessage;
  return null;
}

const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));
const emit = (event: Record<string, unknown>) => socketHandlers.get('event')!({ timestamp: 0, ...event });
const runAgents = () => sent.filter(message => message.type === 'run_agent').map(message => message.data);
const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

describe('UseAIProvider — sendMessage({ newChat: true })', () => {
  let logSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
    socketHandlers.clear();
    sent.length = 0;
  });

  afterEach(() => {
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    cleanup();
    logSpy.mockRestore();
  });

  test('sends to the new chat even when called before React re-renders', async () => {
    render(
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={false}>
        <Probe />
      </UseAIProvider>
    );
    await act(async () => {
      socket.connected = true;
      socketHandlers.get('connect')!();
      await tick(0);
    });

    // A first run makes the displayed chat a chat with history.
    await act(async () => {
      await chat.sendMessage('first');
      await tick();
    });
    const first = runAgents()[0];
    await act(async () => {
      emit({ type: 'RUN_STARTED', threadId: first.threadId, runId: first.runId });
      emit({ type: 'RUN_FINISHED', threadId: first.threadId, runId: first.runId });
      await tick();
    });
    const previousChatId = chat.history.currentId;
    expect(previousChatId).toBe(first.threadId as string);

    // Outside act(), React renders the new chat on its own schedule, as it does when the
    // send is not started by a user event (for example, from a timer). The queue then sends
    // before that render.
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = false;
    const sending = sendMessage('fresh start', { newChat: true });
    for (let waited = 0; runAgents().length < 2 && waited < 2000; waited += 10) {
      await tick();
    }
    await sending;
    await tick();

    const second = runAgents()[1];
    expect(second.threadId).not.toBe(previousChatId);
    expect(chat.history.currentId).toBe(second.threadId as string);
    // The new chat's history is empty: only the new message goes to the AI.
    expect((second.messages as unknown[]).length).toBe(1);
    // The new chat shows the message the user sent.
    expect(chat.messages.map(m => [m.role, m.content])).toEqual([['user', 'fresh start']]);
  });
});
