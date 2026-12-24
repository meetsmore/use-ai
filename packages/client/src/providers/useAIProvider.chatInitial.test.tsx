import React from 'react';
import { describe, test, expect } from 'bun:test';
import { render, act, cleanup, fireEvent } from '@testing-library/react';
import {
  installSocketMock,
  isNewChat,
  ui,
  ai,
  Probe,
  tick,
  runAgents,
  reactGlobals,
  texts,
  connect,
  mount,
  answer,
  waitFor,
  seededRepository,
  useQuietProvider,
  contents,
  UseAIProvider,
  isMessageNotAdded,
} from '../../test/chat-repository-test-utils';

installSocketMock();

describe('UseAIProvider — which chat it starts with', () => {
  useQuietProvider();

  test('starts with the latest chat by default, and is ready once it is open', async () => {
    const repository = seededRepository();
    let release = () => {};
    repository.listGate = new Promise<void>(resolve => { release = resolve; });

    await mount(repository);
    expect(ai.chat.status).toBe('initializing');
    expect(ui.history.currentId).toBeNull();

    await act(async () => {
      release();
      await tick();
    });
    expect(ai.chat.status).toBe('ready');
    expect(ai.chat.currentId).toBe('latest');
    expect(texts()).toEqual(['latest question', 'latest answer']);
  });

  test("starts with a new chat when initialChat is 'new'", async () => {
    const repository = seededRepository();
    await mount(repository, 'new');

    expect(ai.chat.status).toBe('ready');
    const chatId = ui.history.currentId!;
    expect(isNewChat(repository, chatId)).toBe(true);
    expect(texts()).toEqual([]);

    await act(async () => {
      await ui.sendMessage('fresh');
      await tick();
    });
    expect(runAgents()[0].threadId).toBe(chatId);
    expect((runAgents()[0].messages as unknown[]).length).toBe(1);
    expect(repository.stored('latest').messages.length).toBe(2);
    // The chat is in the repository from its first message on.
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save');
    expect(contents(repository.stored(chatId))).toEqual(['fresh']);
  });

  test('starts with the chat whose id is given, and with a new chat when it does not exist', async () => {
    const repository = seededRepository();
    await mount(repository, { chatId: 'older' });
    expect(ai.chat.currentId).toBe('older');
    expect(texts()).toEqual(['older question', 'older answer']);
    cleanup();

    await mount(repository, { chatId: 'gone' });
    expect(ai.chat.status).toBe('ready');
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);
    expect(texts()).toEqual([]);
  });

  test('reports a failed start as error, rejects a message without starting again, and starts again on retry', async () => {
    const repository = seededRepository();
    const listChats = repository.listChats.bind(repository);
    let lists = 0;
    repository.listChats = async () => {
      lists++;
      throw new Error('unreachable');
    };

    await mount(repository);
    expect(ai.chat.status).toBe('error');
    expect(ui.init!.acceptsMessages).toBe(false);

    let failure: unknown = null;
    await act(async () => {
      await ui.sendMessage('early').catch((reason: unknown) => { failure = reason; });
      await tick();
    });
    expect(isMessageNotAdded(failure)).toBe(true);
    expect(lists).toBe(1);
    expect(ai.chat.status).toBe('error');
    expect(runAgents()).toHaveLength(0);

    repository.listChats = listChats;
    await act(async () => {
      ui.init!.retry();
      await tick();
    });
    await waitFor(() => ai.chat.status === 'ready', 'the retry');
    await act(async () => {
      await ui.sendMessage('again');
      await tick();
    });
    expect(runAgents()[0].threadId).toBe('latest');
    expect(texts()).toEqual(['latest question', 'latest answer', 'again']);
  });

  test('shows in the built-in chat that the chat could not be loaded, and loads it on retry', async () => {
    const repository = seededRepository();
    const listChats = repository.listChats.bind(repository);
    repository.listChats = async () => { throw new Error('unreachable'); };
    const view = render(
      <UseAIProvider serverUrl="http://localhost:8081" chatRepository={repository}>
        <Probe />
      </UseAIProvider>
    );
    await connect();
    await act(async () => {
      ui.ui.setOpen(true);
    });
    expect(view.getByTestId('chat-load-error').textContent).toContain('The chat could not be loaded.');

    // A send fails before the message is in a chat, so the chat UI can give the text back.
    let error: unknown = null;
    await act(async () => {
      error = await ui.sendMessage('lost?').then(() => null, reason => reason);
    });
    expect(isMessageNotAdded(error)).toBe(true);
    expect(runAgents().length).toBe(0);
    expect(ui.loading).toBe(false);

    repository.listChats = listChats;
    await act(async () => {
      fireEvent.click(view.getByTestId('chat-load-error-retry'));
      await tick();
    });
    expect(ai.chat.status).toBe('ready');
    expect(view.queryByTestId('chat-load-error')).toBeNull();
    expect(texts()).toEqual(['latest question', 'latest answer']);
  });

  test('a message sent before the start has finished is rejected, and one sent after it goes to the chat the start opens', async () => {
    const repository = seededRepository();
    let release = () => {};
    repository.listGate = new Promise<void>(resolve => { release = resolve; });
    await mount(repository);
    expect(ai.chat.status).toBe('initializing');

    let failure: unknown = null;
    await act(async () => {
      await ai.chat.sendMessage('early').catch((reason: unknown) => { failure = reason; });
      await tick();
    });
    expect(isMessageNotAdded(failure)).toBe(true);
    expect(runAgents().length).toBe(0);

    await act(async () => {
      release();
      await tick();
    });
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    await act(async () => {
      await ai.chat.sendMessage('later');
      await tick();
    });
    const run = runAgents()[0];
    expect(run.threadId).toBe('latest');
    expect((run.messages as unknown[]).length).toBe(3);

    await answer('late answer');
    expect(texts()).toEqual(['latest question', 'latest answer', 'later', 'late answer']);
    expect(repository.stored('latest').messages.map(message => message.content))
      .toEqual(['latest question', 'latest answer', 'later', 'late answer']);
    expect(repository.stored('older').messages.length).toBe(2);
  });

  test('a chat created while the start is in progress is not replaced by the chat the start opens', async () => {
    const repository = seededRepository();
    let release = () => {};
    repository.listGate = new Promise<void>(resolve => { release = resolve; });
    await mount(repository);

    let creating: Promise<string> = Promise.resolve('');
    await act(async () => {
      creating = ai.chat.create({ metadata: { source: 'feature' } });
      release();
      await creating;
      await tick();
    });

    expect(ui.history.currentId).toBe(await creating);
    expect(texts()).toEqual([]);
  });

  test('a send from a timer right after chat.create() or chat.load() goes to that chat', async () => {
    const repository = seededRepository();
    await mount(repository);
    expect(ai.chat.currentId).toBe('latest');

    // Outside act(), React renders on its own schedule, as it does when the calls are not
    // started by a user event. The send then runs before the render that follows create().
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = false;
    const createdId = await ai.chat.create();
    await ai.chat.sendMessage('to the created chat', { openChat: false });
    await waitFor(() => runAgents().length === 1, 'the first run');
    expect(runAgents()[0].threadId).toBe(createdId);
    expect((runAgents()[0].messages as unknown[]).length).toBe(1);

    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    await answer('created answer');
    await act(async () => { await tick(150); });

    reactGlobals.IS_REACT_ACT_ENVIRONMENT = false;
    await ai.chat.load('older');
    await ai.chat.sendMessage('to the loaded chat', { openChat: false });
    await waitFor(() => runAgents().length === 2, 'the second run');
    expect(runAgents()[1].threadId).toBe('older');
    expect((runAgents()[1].messages as unknown[]).length).toBe(3);
    await tick(50);

    expect(repository.stored(createdId).messages.map(message => message.content))
      .toEqual(['to the created chat', 'created answer']);
    expect(repository.stored('older').messages.map(message => message.content))
      .toEqual(['older question', 'older answer', 'to the loaded chat']);
    expect(repository.stored('latest').messages.length).toBe(2);
  });

  test('load() rejects and keeps the displayed chat when the chat cannot be loaded', async () => {
    const repository = seededRepository();
    await mount(repository);

    let error: unknown = null;
    await act(async () => {
      error = await ai.chat.load('gone').then(() => null, reason => reason);
    });

    expect(error).toBeInstanceOf(Error);
    expect(ui.history.currentId).toBe('latest');
    expect(texts()).toEqual(['latest question', 'latest answer']);
  });

  test('during the start, a load asked for after a create wins', async () => {
    const repository = seededRepository();
    let open!: () => void;
    repository.listGate = new Promise<void>((resolve) => { open = resolve; });
    await mount(repository);
    expect(ai.chat.status).toBe('initializing');

    await act(async () => {
      const creating = ai.chat.create();
      const loading = ai.chat.load('older');
      open();
      await creating;
      await loading;
      await tick(50);
    });
    expect(ui.history.currentId).toBe('older');
  });
});
