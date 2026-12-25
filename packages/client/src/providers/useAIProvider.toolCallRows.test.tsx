import React, { useContext } from 'react';
import { describe, test, expect, mock, spyOn, beforeEach, afterEach } from 'bun:test';
import { render, act, cleanup } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { z } from 'zod';
import { defineTool } from '../defineTool';
import type { ChatUIContextValue } from '../components/UseAIChat';

// Handlers the transport registers on the socket, so the test can play the server.
const socketHandlers = new Map<string, (payload?: unknown) => void>();
let socket: Socket & { connected: boolean };

function createMockSocket() {
  const mockSocket: Partial<Socket> & { connected: boolean } = {
    on: mock((name: string, handler: (payload?: unknown) => void) => {
      socketHandlers.set(name, handler);
      return mockSocket as Socket;
    }) as unknown as Socket['on'],
    emit: mock(() => mockSocket as Socket) as unknown as Socket['emit'],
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

const { UseAIProvider } = await import('./useAIProvider');
const { UseAIChat, __UseAIChatContext } = await import('../components/UseAIChat');
const { useAI } = await import('../useAI');

const tools = {
  search: defineTool('Search', z.object({ purpose: z.string() }), () => ({ jobs: [] }), {
    callLabel: (input) => input.purpose,
  }),
  ask: defineTool('Ask', () => ({ answer: 'yes' }), { callLabel: false }),
};

let chat: ChatUIContextValue;
function Probe() {
  chat = useContext(__UseAIChatContext)!;
  return null;
}
function JobsPage() {
  useAI({ tools, id: 'jobs', invisible: true });
  return null;
}
function App({ page }: { page: boolean }) {
  return (
    <UseAIProvider serverUrl="http://localhost:8081" renderChat={false}>
      <Probe />
      {page && <JobsPage />}
      <UseAIChat />
    </UseAIProvider>
  );
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const emit = (event: Record<string, unknown>) => socketHandlers.get('event')!({ timestamp: 0, ...event });

async function connect() {
  await act(async () => {
    socket.connected = true;
    socketHandlers.get('connect')!();
    await tick(0);
  });
}

function callTool(toolCallId: string, toolCallName: string, args: string, annotations?: { title: string }) {
  emit({ type: 'TOOL_CALL_START', toolCallId, toolCallName, ...(annotations ? { annotations } : {}) });
  emit({ type: 'TOOL_CALL_ARGS', toolCallId, delta: args });
  emit({ type: 'TOOL_CALL_END', toolCallId });
}

const rows = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-testid="tool-call-row"]')).map((row) => row.lastElementChild!.textContent);

describe('UseAIProvider: tool call rows', () => {
  let logSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
    localStorage.clear();
    socketHandlers.clear();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    logSpy.mockRestore();
  });

  test('read the same while streaming, once saved, on another page and after a reload', async () => {
    const view = render(<App page />);
    await connect();
    await act(async () => {
      await chat.sendMessage('any jobs?');
      await tick();
    });
    await act(async () => {
      emit({ type: 'RUN_STARTED', threadId: 't', runId: 'r' });
      callTool('c1', 'jobs_search', '{"purpose":"Search open jobs"}');
      callTool('c2', 'jobs_ask', '{}');
      callTool('c3', 'mcp_lookup', '{}', { title: 'Look up docs' });
      callTool('c4', 'mcp_untitled', '{}');
      for (const toolCallId of ['c3', 'c4']) {
        emit({ type: 'TOOL_CALL_RESULT', messageId: `m-${toolCallId}`, toolCallId, content: '{}', role: 'tool' });
      }
      await tick(50);
    });
    const expected = ['Search open jobs', 'Look up docs', 'Run an action'];
    expect(rows(view.container)).toEqual(expected);

    await act(async () => {
      emit({ type: 'STEP_FINISHED', stepName: 's' });
      emit({ type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' });
      emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'None.' });
      emit({ type: 'TEXT_MESSAGE_END', messageId: 'm' });
      emit({ type: 'RUN_FINISHED', threadId: 't', runId: 'r' });
      await tick(50);
    });
    expect(view.getByTestId('chat-message-assistant')).toBeInTheDocument();
    expect(rows(view.container)).toEqual(expected);

    // The page that registered the tools is gone; what its calls say is not.
    view.rerender(<App page={false} />);
    expect(rows(view.container)).toEqual(expected);

    // A new provider reads the chat from storage.
    view.unmount();
    const reloaded = render(<App page />);
    await act(async () => { await tick(50); });
    expect(rows(reloaded.container)).toEqual(expected);
  });
});
