import React, { useEffect, useState } from 'react';
import { describe, test, expect } from 'bun:test';
import { render, act } from '@testing-library/react';
import type { ChatRepository } from './chatRepository/types';
import {
  installSocketMock,
  sent,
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
  UseAIProvider,
} from '../../test/chat-repository-test-utils';

installSocketMock();

describe('UseAIProvider — changing chatRepository', () => {
  useQuietProvider();

  let mounts = 0;
  let instances = 0;
  function Form() {
    // What a remount would lose: the component's state and what was typed into its input.
    const [instance] = useState(() => ++instances);
    useEffect(() => {
      mounts++;
    }, []);
    return <input data-testid="draft" data-instance={instance} />;
  }

  function App({ repository }: { repository: ChatRepository }) {
    return (
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository}>
        <Probe />
        <Form />
      </UseAIProvider>
    );
  }

  function twoRepositories() {
    const first = new RemoteLikeRepository('first');
    first.seed('first-chat', ['first question', 'first answer']);
    const second = new RemoteLikeRepository('second');
    second.seed('second-chat', ['second question', 'second answer']);
    return { first, second };
  }

  test('shows the new repository\'s chat and sends to it, without remounting the children', async () => {
    const { first, second } = twoRepositories();
    mounts = 0;
    const view = render(<App repository={first} />);
    await connect();
    expect(texts()).toEqual(['first question', 'first answer']);
    const draft = view.getByTestId('draft') as HTMLInputElement;
    draft.value = 'half-written';
    const instance = draft.dataset.instance;

    // Slow, so that the time between the change and the new chat is visible to the test.
    second.delayMs = 30;
    await act(async () => {
      view.rerender(<App repository={second} />);
    });
    // Already gone in the commit that changed the repository.
    expect(texts()).toEqual([]);
    expect(ui.history.currentId).toBeNull();
    expect(ai.chat.status).toBe('initializing');

    await waitFor(() => ai.chat.status === 'ready', 'the new repository');
    expect(ai.chat.currentId).toBe('second-chat');
    expect(texts()).toEqual(['second question', 'second answer']);
    expect(mounts).toBe(1);
    expect(view.getByTestId('draft')).toBe(draft);
    expect(draft.value).toBe('half-written');
    expect(draft.dataset.instance).toBe(instance);

    await act(async () => {
      await ui.sendMessage('next');
      await tick();
    });
    const run = runAgents()[0];
    expect(run.threadId).toBe('second-chat');
    expect((run.messages as Array<{ content: unknown }>).map(message => message.content))
      .toEqual(['second question', 'second answer', 'next']);
    await answer('next answer');
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');

    expect(second.stored('second-chat').messages.map(message => message.content))
      .toEqual(['second question', 'second answer', 'next', 'next answer']);
    expect(first.stored('first-chat').messages.length).toBe(2);
    expect((await ai.chat.list()).map(chat => chat.id)).toEqual(['second-chat']);
  });

  test('does not save the answer of a run that was in flight into the new repository\'s chat', async () => {
    const { first, second } = twoRepositories();
    const view = render(<App repository={first} />);
    await connect();

    await act(async () => {
      await ui.sendMessage('in flight');
      await tick();
    });
    const run = runAgents()[0];
    await act(async () => {
      emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
      emit({ type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' });
      emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'partial' });
      await tick();
    });

    await act(async () => {
      view.rerender(<App repository={second} />);
      await tick();
    });
    expect(sent.some(message => message.type === 'abort_run' && message.data.runId === run.runId)).toBe(true);
    expect(ui.streamingParts).toEqual([]);

    // The server ends the aborted run after the new repository's chat is open.
    await act(async () => {
      emit({ type: 'RUN_ERROR', message: 'ABORTED' });
      await tick();
    });

    expect(texts()).toEqual(['second question', 'second answer']);
    expect(ui.loading).toBe(false);
    expect(second.stored('second-chat').messages.length).toBe(2);
    // The message the user sent before the change was saved where it belongs.
    expect(first.stored('first-chat').messages.map(message => message.content))
      .toEqual(['first question', 'first answer', 'in flight']);
  });

});
