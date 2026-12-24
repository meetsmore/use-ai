/**
 * Shared by the provider's tests of saving and opening chats (`useAIProvider.chatSaving.test.tsx`
 * and the files next to it): the real provider, a mock socket to play the server with, and a
 * chat repository that is slow and can fail, as one backed by an API.
 */
import React, { useContext } from 'react';
import { mock, spyOn, beforeEach, afterEach } from 'bun:test';
import { render, act, cleanup } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import type { ChatUIContextValue } from '../src/components/UseAIChat';
import type {
  Chat,
  ChatRepository,
  ListChatsOptions,
} from '../src/providers/chatRepository/types';

// Handlers the transport registers on the socket, so the test can play the server.
export const socketHandlers = new Map<string, (payload?: unknown) => void>();
export const sent: Array<{ type: string; data: Record<string, unknown> }> = [];
export let socket: Socket & { connected: boolean };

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

/**
 * Makes the provider connect through the mock socket of this file. Each test file calls it
 * first: another test file may have mocked `socket.io-client` with a socket of its own.
 */
export function installSocketMock() {
  mock.module('socket.io-client', () => ({
    io: () => createMockSocket(),
  }));
}
installSocketMock();

const { UseAIProvider, useAIContext } = await import('../src/providers/useAIProvider');
export { UseAIProvider };
const { __UseAIChatContext } = await import('../src/components/UseAIChat');
export const { isMessageNotAdded } = await import('../src/utils/sendErrors');
type UseAIContext = ReturnType<typeof useAIContext>;
type InitialChat = NonNullable<React.ComponentProps<typeof UseAIProvider>['initialChat']>;

/**
 * A repository like one backed by an API: every call takes time, and saves can fail.
 * What it holds is a copy, as a server's would be.
 */
export class RemoteLikeRepository implements ChatRepository {
  readonly chats = new Map<string, Chat>();
  delayMs = 0;
  failSaves = false;
  /** When set, listChats waits for it. */
  listGate: Promise<void> | null = null;
  private count = 0;

  constructor(private readonly name: string) {}

  seed(id: string, texts: string[], updatedAt = new Date(1000)): void {
    this.chats.set(id, {
      id,
      title: texts[0],
      messages: texts.map((text, index) => ({
        id: `${id}-m${index}`,
        role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
        content: text,
        createdAt: new Date(0),
      })),
      createdAt: new Date(0),
      updatedAt,
    });
  }

  stored(id: string): Chat {
    const chat = this.chats.get(id);
    if (!chat) throw new Error(`${this.name} has no chat ${id}`);
    return chat;
  }

  private wait(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, this.delayMs));
  }

  async loadChat(id: string): Promise<Chat | null> {
    await this.wait();
    const chat = this.chats.get(id);
    return chat ? structuredClone(chat) : null;
  }

  async saveChat(chat: Chat): Promise<void> {
    const copy = structuredClone(chat);
    await this.wait();
    if (this.failSaves) throw new Error('save failed');
    this.chats.set(chat.id, { ...copy, updatedAt: new Date() });
  }

  async deleteChat(id: string): Promise<void> {
    await this.wait();
    this.chats.delete(id);
  }

  async listChats(options?: ListChatsOptions): Promise<Array<Omit<Chat, 'messages'>>> {
    await this.listGate;
    await this.wait();
    return [...this.chats.values()]
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, options?.limit)
      .map(({ messages: _messages, ...rest }) => rest);
  }

  async deleteAll(): Promise<void> {
    this.chats.clear();
  }
}

/** Whether `chatId` is a chat the provider made and has not written to the repository. */
export const isNewChat = (repository: RemoteLikeRepository, chatId: string | null) =>
  chatId !== null && !repository.chats.has(chatId);

export let ui: ChatUIContextValue;
export let ai: UseAIContext;
export function Probe() {
  ui = useContext(__UseAIChatContext)!;
  ai = useAIContext();
  return null;
}

export const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));
export const runAgents = () => sent.filter(message => message.type === 'run_agent').map(message => message.data);
/**
 * Plays an event from the server. Like the server, it puts the id of the run on the event:
 * the run that was sent last, unless the event names its run (`runId`).
 */
export const emit = (event: Record<string, unknown>) => {
  const runId = runAgents().at(-1)?.runId;
  socketHandlers.get('event')!({ timestamp: 0, ...(runId ? { runId } : {}), ...event });
};
export const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
export const texts = () => ui.messages.map(message => message.content);

export async function connect() {
  await act(async () => {
    socket.connected = true;
    socketHandlers.get('connect')!();
    await tick();
  });
}

export async function mount(repository: ChatRepository, initialChat?: InitialChat) {
  render(
    <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository} initialChat={initialChat}>
      <Probe />
    </UseAIProvider>
  );
  await connect();
  // Not a fixed wait: the first chat opens after several repository calls. A test that
  // holds the start back with listGate looks at the time before it.
  if (!(repository as Partial<RemoteLikeRepository>).listGate) {
    await waitFor(() => ai.chat.status !== 'initializing', 'the first chat');
  }
}

/** Plays the server for the latest run: an answer of `text`, then the end of the run. */
export async function answer(text: string) {
  const run = runAgents()[runAgents().length - 1];
  await act(async () => {
    emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
    emit({ type: 'TEXT_MESSAGE_START', messageId: `${run.runId}-m`, role: 'assistant' });
    emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: `${run.runId}-m`, delta: text });
    emit({ type: 'TEXT_MESSAGE_END', messageId: `${run.runId}-m` });
    emit({ type: 'RUN_FINISHED', threadId: run.threadId, runId: run.runId });
    await tick();
  });
}

/** Waits in short act() scopes: React applies the updates made in a scope when the scope ends. */
export async function waitFor(condition: () => boolean, what: string) {
  for (let waited = 0; !condition(); waited += 10) {
    if (waited > 2000) throw new Error(`Timed out waiting for ${what}`);
    if (reactGlobals.IS_REACT_ACT_ENVIRONMENT === false) {
      await tick();
    } else {
      await act(async () => { await tick(); });
    }
  }
}

export function seededRepository() {
  const repository = new RemoteLikeRepository('repo');
  repository.seed('older', ['older question', 'older answer'], new Date(1000));
  repository.seed('latest', ['latest question', 'latest answer'], new Date(2000));
  return repository;
}

/**
 * For every test of a describe: a fresh socket, no console noise from the provider, and
 * everything a test may have changed put back afterwards.
 */
export function useQuietProvider() {
  let logSpy: ReturnType<typeof spyOn>;
  let errorSpy: ReturnType<typeof spyOn>;
  const originalConfirm = globalThis.confirm;

  beforeEach(() => {
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    socketHandlers.clear();
    sent.length = 0;
  });

  afterEach(() => {
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.confirm = originalConfirm;
    cleanup();
    logSpy.mockRestore();
    errorSpy.mockRestore();
  });
}


export const aborts = () => sent.filter(message => message.type === 'abort_run').map(message => message.data.runId);
export const contents = (chat: Chat) => chat.messages.map(message => message.content);

/** Plays the server for the latest run: the run starts and answers `text` so far. */
export async function startAnswer(text: string) {
  const run = runAgents()[runAgents().length - 1];
  await act(async () => {
    emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
    emit({ type: 'TEXT_MESSAGE_START', messageId: `${run.runId}-m`, role: 'assistant' });
    emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: `${run.runId}-m`, delta: text });
    await tick();
  });
  return run;
}

/**
 * Ends a run started with startAnswer: aborted when the client asked for that, else finished.
 * The page has stopped a run it asked the server to abort, so it takes nothing of this.
 */
export function endAnswer(run: Record<string, unknown>) {
  if (aborts().includes(run.runId)) {
    emit({ type: 'RUN_ERROR', message: 'ABORTED', runId: run.runId });
  } else {
    emit({ type: 'TEXT_MESSAGE_END', messageId: `${run.runId}-m` });
    emit({ type: 'RUN_FINISHED', threadId: run.threadId, runId: run.runId });
  }
}
