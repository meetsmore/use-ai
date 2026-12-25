import React, { StrictMode, Suspense, useEffect, useState } from 'react';
import { describe, test, expect } from 'bun:test';
import { render, act } from '@testing-library/react';
import type { ToolExecutionContext } from '../defineTool';
import {
  installSocketMock,
  socketHandlers,
  socket,
  sent,
  aborts,
  RemoteLikeRepository,
  ui,
  ai,
  Probe,
  tick,
  emit,
  runAgents,
  texts,
  connect,
  answer,
  waitFor,
  useQuietProvider,
  isMessageNotAdded,
  contents,
  UseAIProvider,
} from '../../test/chat-repository-test-utils';

installSocketMock();

const { useAI } = await import('../useAI');
const { defineTool } = await import('../defineTool');
const { useAIContext } = await import('./useAIProvider');

const contexts: ToolExecutionContext[] = [];
const ask = defineTool('Waits for the user forever', (ctx) => {
  contexts.push(ctx);
  return new Promise(() => {});
});

function WaitingTool() {
  useAI({ tools: { ask }, invisible: true });
  return null;
}

/** Suspends when told to, so the Suspense boundary above hides what is mounted. */
const suspense: { wait: Promise<void> | null; done: () => void; render: () => void } = { wait: null, done: () => {}, render: () => {} };
function Suspender() {
  const [, setCount] = useState(0);
  suspense.render = () => setCount(count => count + 1);
  if (suspense.wait) throw suspense.wait;
  return null;
}

/** Opens a chat once, when it mounts: a mount-only effect, as an application writes it. */
const loads: string[] = [];
function LoadOnMount({ chatId }: { chatId: string }) {
  const { chat } = useAIContext();
  useEffect(() => {
    chat.load(chatId).then(() => loads.push('loaded'), (error: Error) => loads.push(`rejected: ${error.message}`));
    // Mount-only on purpose: the effect keeps the functions of the first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

const rejection = (promise: Promise<unknown>) => promise.then(() => { throw new Error('did not reject'); }, (error: unknown) => error as Error);

describe('UseAIProvider — unmounting ends the scope', () => {
  useQuietProvider();

  test('U6: the run in flight is stopped: its tool is told to stop, and kept functions do nothing', async () => {
    const repository = new RemoteLikeRepository('repo');
    repository.seed('chat', ['question', 'answer']);
    const view = render(
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository}>
        <Probe />
        <WaitingTool />
      </UseAIProvider>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');

    contexts.length = 0;
    await act(async () => {
      await ui.sendMessage('ask me');
      await tick();
    });
    const run = runAgents().at(-1)!;
    await act(async () => {
      emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
      emit({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'ask' });
      emit({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{}' });
      emit({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
      await tick();
    });
    expect(contexts[0]?.toolCallId).toBe('tc1');
    expect(contexts[0].signal.aborted).toBe(false);
    const kept = ai.chat;
    let saves = 0;
    const saveChat = repository.saveChat.bind(repository);
    repository.saveChat = (chat) => {
      saves++;
      return saveChat(chat);
    };

    view.unmount();
    await tick();

    expect(contexts[0].signal.aborted).toBe(true);

    expect(isMessageNotAdded(await rejection(kept.sendMessage('after')))).toBe(true);
    expect((await rejection(kept.create())).message).toBe('The chat was closed');
    expect((await rejection(kept.load('chat'))).message).toBe('The chat was closed');
    expect((await rejection(kept.get())).message).toBe('The chat was closed');
    await tick(30);
    expect(saves).toBe(0);
    expect(runAgents()).toHaveLength(1);
  });

  // The scope is closed before the connection, whichever React runs this: the run ends with
  // its chat and the server is told, not as for a lost connection.
  test('U6: abort_run for the run in flight goes out before the connection is closed', async () => {
    const repository = new RemoteLikeRepository('repo');
    repository.seed('chat', ['question', 'answer']);
    const view = render(
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository}>
        <Probe />
      </UseAIProvider>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    await act(async () => {
      await ui.sendMessage('more');
      await tick();
    });
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save of the message');
    const run = runAgents().at(-1)!;
    await act(async () => {
      emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
      await tick();
    });

    /** What had been sent when the socket was disconnected. `null` while it is connected. */
    let sentAtDisconnect: string[] | null = null;
    const usedSocket = socket;
    usedSocket.disconnect = (() => {
      sentAtDisconnect ??= sent.map(message => message.type);
      usedSocket.connected = false;
      return usedSocket;
    }) as typeof usedSocket.disconnect;
    let saves = 0;
    const saveChat = repository.saveChat.bind(repository);
    repository.saveChat = (chat) => {
      saves++;
      return saveChat(chat);
    };

    view.unmount();
    await tick(30);

    expect(sentAtDisconnect).not.toBeNull();
    expect(sentAtDisconnect!.at(-1)).toBe('abort_run');
    expect(aborts()).toEqual([run.runId]);
    // Nothing is written for the run afterwards: no "connection lost" under its message.
    expect(saves).toBe(0);
    expect(contents(repository.stored('chat'))).toEqual(['question', 'answer', 'more']);
  });

  test('React StrictMode: the scope made after the first cleanup works', async () => {
    const repository = new RemoteLikeRepository('repo');
    repository.seed('chat', ['question', 'answer']);
    render(
      <StrictMode>
        <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository}>
          <Probe />
        </UseAIProvider>
      </StrictMode>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    expect(texts()).toEqual(['question', 'answer']);

    await act(async () => {
      await ui.sendMessage('more');
      await tick();
    });
    expect(runAgents()).toHaveLength(1);
    await answer('ok');
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save');
    expect(texts()).toEqual(['question', 'answer', 'more', 'ok']);
    expect(contents(repository.stored('chat'))).toEqual(['question', 'answer', 'more', 'ok']);
  });

  test('React StrictMode: a chat a child opens in a mount-only effect is opened', async () => {
    // StrictMode cleans up the effects of the first mount and runs them again, without a
    // render in between: the child's effect runs twice with the functions of the scope that
    // the cleanup closed.
    loads.length = 0;
    const repository = new RemoteLikeRepository('repo');
    repository.seed('first', ['q1', 'a1']);
    repository.seed('second', ['q2', 'a2']);
    render(
      <StrictMode>
        <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository} initialChat={{ chatId: 'first' }}>
          <Probe />
          <LoadOnMount chatId="second" />
        </UseAIProvider>
      </StrictMode>
    );
    await connect();
    await waitFor(() => loads.length === 2, 'both runs of the effect');

    expect(loads).toEqual(['loaded', 'loaded']);
    expect(ai.chat.status).toBe('ready');
    expect(ai.chat.currentId).toBe('second');
    expect(texts()).toEqual(['q2', 'a2']);
  });

  test('a provider that a Suspense boundary hid and shows again has a scope that works', async () => {
    const repository = new RemoteLikeRepository('repo');
    repository.seed('chat', ['question', 'answer']);
    render(
      <Suspense fallback={null}>
        <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository}>
          <Probe />
          <Suspender />
        </UseAIProvider>
      </Suspense>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    const hidden = ai.chat;

    // A child suspends: React hides the provider and cleans up its layout effects.
    await act(async () => {
      suspense.wait = new Promise<void>((done) => { suspense.done = done; });
      suspense.render();
      await tick();
    });
    expect((await rejection(hidden.create())).message).toBe('The chat was closed');

    await act(async () => {
      suspense.wait = null;
      suspense.done();
      await tick();
    });
    await waitFor(() => ai.chat.status === 'ready', 'the chat of the scope that was made');
    expect(ai.chat).not.toBe(hidden);
    expect(texts()).toEqual(['question', 'answer']);

    await act(async () => {
      await ui.sendMessage('more');
      await tick();
    });
    expect(runAgents()).toHaveLength(1);
    await answer('ok');
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save');
    expect(contents(repository.stored('chat'))).toEqual(['question', 'answer', 'more', 'ok']);

    // The repository is the same one: a function kept from before is answered by the new scope.
    await act(async () => {
      await hidden.load('chat');
      await hidden.clear();
      await tick();
    });
    expect(texts()).toEqual([]);
  });
});

describe('UseAIProvider — another serverUrl', () => {
  useQuietProvider();

  test('U7: the run of the connection that is given up ends as for a lost connection', async () => {
    const repository = new RemoteLikeRepository('repo');
    repository.seed('chat', ['question', 'answer']);
    const page = (serverUrl: string) => (
      <UseAIProvider serverUrl={serverUrl} renderChat={false} chatRepository={repository}>
        <Probe />
        <WaitingTool />
      </UseAIProvider>
    );
    const view = render(page('http://localhost:8081'));
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');

    contexts.length = 0;
    await act(async () => {
      await ui.sendMessage('ask me');
      await tick();
    });
    const run = runAgents().at(-1)!;
    await act(async () => {
      emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
      emit({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'ask' });
      emit({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{}' });
      emit({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
      await tick();
    });
    expect(contexts[0].signal.aborted).toBe(false);
    const chat = ai.chat;

    await act(async () => {
      view.rerender(page('http://localhost:8082'));
      await tick();
    });

    // The scope is the same one: only the connection was given up.
    expect(contexts[0].signal.aborted).toBe(true);
    expect(texts()).toEqual(['question', 'answer', 'ask me', 'The connection was lost. Please send your message again.']);
    await connect();
    await act(async () => {
      await chat.sendMessage('again');
      await tick();
    });
    expect(runAgents()).toHaveLength(2);
  });

  test('what the server said belongs to its connection; the selected agent is the page\'s and stays', async () => {
    const repository = new RemoteLikeRepository('repo');
    repository.seed('chat', ['question', 'answer']);
    const page = (serverUrl: string) => (
      <UseAIProvider serverUrl={serverUrl} renderChat={false} chatRepository={repository}>
        <Probe />
      </UseAIProvider>
    );
    const serverSays = async (name: 'agents' | 'config', value: unknown) => {
      await act(async () => {
        socketHandlers.get(name)!(value);
        await tick();
      });
    };
    const view = render(page('http://localhost:8081'));
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    await serverSays('agents', { agents: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], defaultAgent: 'a' });
    await serverSays('config', { langfuseEnabled: true });
    expect(ai.agents.available.map(agent => agent.id)).toEqual(['a', 'b']);
    expect(ui.feedback.enabled).toBe(true);
    await act(async () => { ai.agents.set('b'); });
    const firstClient = ai.client;

    await act(async () => {
      view.rerender(page('http://localhost:8082'));
      await tick();
    });

    // Another connection, from the render that has the other URL: nothing of the first server is shown.
    expect(ai.serverUrl).toBe('http://localhost:8082');
    expect(ai.client).not.toBe(firstClient);
    expect(ai.connected).toBe(false);
    expect(ai.agents.available).toEqual([]);
    expect(ui.feedback.enabled).toBe(false);
    expect(ai.agents.selected).toBe('b');

    await connect();
    await serverSays('agents', { agents: [{ id: 'b', name: 'B' }], defaultAgent: 'b' });
    await act(async () => {
      await ai.chat.sendMessage('hello');
      await tick();
    });
    expect((runAgents().at(-1)!.forwardedProps as { agent?: string }).agent).toBe('b');
  });
});
