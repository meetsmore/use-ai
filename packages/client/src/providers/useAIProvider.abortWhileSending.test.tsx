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

const { UseAIProvider } = await import('./useAIProvider');
const { __UseAIChatContext } = await import('../components/UseAIChat');

let chat: ChatUIContextValue;
function Probe() {
  chat = useContext(__UseAIChatContext)!;
  return null;
}

const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

describe('UseAIProvider — abortRun while a message is being sent', () => {
  let logSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
    socketHandlers.clear();
    sent.length = 0;
  });

  afterEach(() => {
    cleanup();
    logSpy.mockRestore();
  });

  test('aborts the run as soon as it is sent, and only that run', async () => {
    let finishPreparing = () => {};
    let prepare: Promise<void> | null = new Promise(resolve => { finishPreparing = resolve; });
    render(
      <UseAIProvider
        serverUrl="http://localhost:8081"
        renderChat={false}
        forwardedPropsProvider={async () => { await prepare; return {}; }}
      >
        <Probe />
      </UseAIProvider>
    );
    await act(async () => {
      socket.connected = true;
      socketHandlers.get('connect')!();
      await tick(0);
    });

    let sending: Promise<void>;
    await act(async () => {
      sending = chat.sendMessage('first');
      await tick();
    });
    expect(chat.loading).toBe(true);
    // No run exists yet, so there is nothing to tell the server.
    await act(async () => { chat.abortRun(); });
    expect(sent.map(message => message.type)).toEqual([]);

    await act(async () => {
      finishPreparing();
      await sending;
    });
    expect(sent.map(message => message.type)).toEqual(['run_agent', 'abort_run']);
    expect(sent[1].data.runId).toBe(sent[0].data.runId);

    await act(async () => {
      socketHandlers.get('event')!({ type: 'RUN_STARTED', runId: sent[0].data.runId, timestamp: 0 });
      socketHandlers.get('event')!({ type: 'RUN_ERROR', message: 'ABORTED', timestamp: 0 });
      await tick();
    });
    expect(chat.loading).toBe(false);

    prepare = null;
    await act(async () => { await chat.sendMessage('second'); });
    expect(sent.map(message => message.type)).toEqual(['run_agent', 'abort_run', 'run_agent']);
  });

  test('an abort is not lost when the app sends another message meanwhile', async () => {
    const finish: Array<() => void> = [];
    render(
      <UseAIProvider
        serverUrl="http://localhost:8081"
        renderChat={false}
        forwardedPropsProvider={() => new Promise(resolve => { finish.push(() => resolve({})); })}
      >
        <Probe />
      </UseAIProvider>
    );
    await act(async () => {
      socket.connected = true;
      socketHandlers.get('connect')!();
      await tick(0);
    });

    let first: Promise<void>;
    let second: Promise<void>;
    await act(async () => { first = chat.sendMessage('first'); await tick(); });
    await act(async () => { chat.abortRun(); });
    await act(async () => { second = chat.sendMessage('second'); await tick(); });

    await act(async () => { finish[0](); await first; });
    expect(sent.map(message => message.type)).toEqual(['run_agent', 'abort_run']);
    await act(async () => { finish[1](); await second; });
    expect(sent.map(message => message.type)).toEqual(['run_agent', 'abort_run', 'run_agent']);
  });

  test('says that attachments are prepared until the backend has them', async () => {
    let finishUpload = (_url: string) => {};
    const backend = { prepareForSend: () => new Promise<string>(resolve => { finishUpload = resolve; }) };
    render(
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} fileUploadConfig={{ backend }}>
        <Probe />
      </UseAIProvider>
    );
    await act(async () => {
      socket.connected = true;
      socketHandlers.get('connect')!();
      await tick(0);
    });

    const file = new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' });
    let sending: Promise<void>;
    await act(async () => {
      sending = chat.sendMessage('read this', [{ id: 'file-1', file }]);
      await tick();
    });
    expect(chat.loading).toBe(true);
    expect(chat.preparingAttachments).toBe(true);

    await act(async () => {
      finishUpload('https://files.example/report.pdf');
      await sending;
    });
    expect(chat.loading).toBe(true);
    expect(chat.preparingAttachments).toBe(false);
    expect(sent.map(message => message.type)).toEqual(['run_agent']);
  });
});
