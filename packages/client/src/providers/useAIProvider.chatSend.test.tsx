import React from 'react';
import { describe, test, expect } from 'bun:test';
import { render, act, fireEvent } from '@testing-library/react';
import type { Chat } from './chatRepository/types';
import {
  installSocketMock,
  socketHandlers,
  socket,
  RemoteLikeRepository,
  ui,
  ai,
  Probe,
  tick,
  runAgents,
  texts,
  connect,
  mount,
  answer,
  waitFor,
  seededRepository,
  useQuietProvider,
  contents,
  startAnswer,
  endAnswer,
  UseAIProvider,
  isMessageNotAdded,
} from '../../test/chat-repository-test-utils';

installSocketMock();

describe('UseAIProvider — a send that does not become a run, and saves that do not finish', () => {
  useQuietProvider();

  /** Sends and returns the error the send rejected with, or null. */
  async function sendAndCatch(text: string, before?: () => void): Promise<unknown> {
    let failure: unknown = null;
    await act(async () => {
      before?.();
      failure = await ui.sendMessage(text).then(() => null, error => error);
      await tick();
    });
    return failure;
  }

  test('a message sent while the connection is down is not added to the chat, and the caller gets it back', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const chatId = ui.history.currentId!;

    // The socket is down, and the provider has not been told yet.
    const failure = await sendAndCatch('question', () => { socket.connected = false; });

    expect(isMessageNotAdded(failure)).toBe(true);
    expect(texts()).toEqual([]);
    expect(ui.loading).toBe(false);
    expect(runAgents().length).toBe(0);
    expect(repository.chats.has(chatId)).toBe(false);

    // The next send, with the connection back, works as usual.
    socket.connected = true;
    expect(await sendAndCatch('question')).toBeNull();
    await answer('the answer');
    expect(texts()).toEqual(['question', 'the answer']);
  });

  // What the application's forwardedPropsProvider does when it fails: a rejected promise, or an error thrown at once.
  for (const form of ['rejects', 'throws'] as const) {
    test(`a send that fails after its message was added (forwardedPropsProvider ${form}) leaves an error under the message, and the next send goes out`, async () => {
      const repository = new RemoteLikeRepository('repo');
      let failProps = true;
      render(
        <UseAIProvider
          serverUrl="http://localhost:8081"
          renderChat={false}
          chatRepository={repository}
          forwardedPropsProvider={() => {
            if (!failProps) return {};
            if (form === 'throws') throw new Error('no token');
            return Promise.reject(new Error('no token'));
          }}
        >
          <Probe />
        </UseAIProvider>
      );
      await connect();
      await waitFor(() => ai.chat.status === 'ready', 'the first chat');
      const chatId = ui.history.currentId!;

      const failure = await sendAndCatch('question');

      expect((failure as Error).message).toBe('no token');
      // In the chat already, so the text does not go back into the input.
      expect(isMessageNotAdded(failure)).toBe(false);
      expect(texts()).toEqual(['question', 'An unexpected error occurred. Please try again.']);
      expect(ui.messages[1].displayMode).toBe('error');
      expect(ui.loading).toBe(false);
      expect(runAgents().length).toBe(0);
      expect(contents(repository.stored(chatId))).toEqual(['question', 'An unexpected error occurred. Please try again.']);

      failProps = false;
      expect(await sendAndCatch('again')).toBeNull();
      await answer('the answer');
      expect(texts()).toEqual(['question', 'An unexpected error occurred. Please try again.', 'again', 'the answer']);
    });
  }

  test('a send whose chat is deleted meanwhile rejects, and after a failed delete the chat has the message and an error', async () => {
    const repository = seededRepository();
    let failDelete: () => void = () => {};
    repository.deleteChat = () => new Promise<void>((_resolve, reject) => {
      failDelete = () => reject(new Error('delete failed'));
    });
    let releaseProps: () => void = () => {};
    const props = new Promise<void>((resolve) => { releaseProps = resolve; });
    render(
      <UseAIProvider
        serverUrl="http://localhost:8081"
        renderChat={false}
        chatRepository={repository}
        forwardedPropsProvider={async () => { await props; return {}; }}
      >
        <Probe />
      </UseAIProvider>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');

    let sending: Promise<unknown> = Promise.resolve(null);
    let deleting: Promise<unknown> = Promise.resolve(null);
    await act(async () => {
      sending = ui.sendMessage('question').then(() => null, error => error);
      await tick();
    });
    expect(texts()).toEqual(['latest question', 'latest answer', 'question']);
    await act(async () => {
      deleting = ai.chat.delete('latest').then(() => null, error => error);
      await tick();
    });
    let failure: unknown = null;
    await act(async () => {
      releaseProps();
      failure = await sending;
      await tick();
    });

    expect((failure as Error).message).toBe('The chat was closed');
    expect(runAgents().length).toBe(0);
    expect(ui.loading).toBe(false);

    await act(async () => {
      failDelete();
      await deleting;
      await tick();
    });
    expect(ui.history.currentId).not.toBe('latest');
    expect(texts()).toEqual([]);
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save');
    expect(contents(repository.stored('latest'))).toEqual([
      'latest question',
      'latest answer',
      'question',
      'An unexpected error occurred. Please try again.',
    ]);
  });

  test('the list of chats does not wait for a save that never finishes, and has the title from memory', async () => {
    const repository = seededRepository();
    await mount(repository, 'new');
    const chatId = ui.history.currentId!;
    repository.saveChat = () => new Promise<void>(() => {});

    await act(async () => {
      await ui.sendMessage('a new question');
      await tick();
    });
    expect(ai.chat.saveStatus).toBe('saving');

    let list: Array<Omit<Chat, 'messages'>> = [];
    await act(async () => {
      list = await ai.chat.list();
    });

    // Newest first, like the repository's own list.
    expect(list.map(chat => chat.id)).toEqual([chatId, 'latest', 'older']);
    expect(list[0].title).toBe('a new question');
    expect('messages' in list[0]).toBe(false);
  });

  test('the list of chats leaves out a chat that is being deleted', async () => {
    const repository = seededRepository();
    await mount(repository);
    let finishDelete: () => void = () => {};
    repository.deleteChat = id => new Promise<void>((resolve) => {
      finishDelete = () => {
        repository.chats.delete(id);
        resolve();
      };
    });

    let deleting: Promise<void> = Promise.resolve();
    let list: Array<Omit<Chat, 'messages'>> = [];
    await act(async () => {
      deleting = ai.chat.delete('older');
      list = await ai.chat.list();
    });
    expect(list.map(chat => chat.id)).toEqual(['latest']);

    await act(async () => {
      finishDelete();
      await deleting;
    });
  });

  test('the built-in chat shows that a chat could not be opened, next to a save that failed', async () => {
    const repository = seededRepository();
    const view = render(
      <UseAIProvider serverUrl="http://localhost:8081" chatRepository={repository}>
        <Probe />
      </UseAIProvider>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    await act(async () => {
      ui.ui.setOpen(true);
    });

    repository.failSaves = true;
    await act(async () => {
      await ui.sendMessage('question');
      await tick();
    });
    await answer('the answer');
    expect(view.getByTestId('chat-save-error')).toBeTruthy();

    repository.loadChat = async () => { throw new Error('load failed'); };
    await act(async () => {
      fireEvent.click(view.getByTestId('chat-history-dropdown-button'));
      await tick();
    });
    const older = view.getAllByTestId('chat-history-item').find(item => item.textContent?.includes('older question'))!;
    await act(async () => {
      fireEvent.click(older);
      await tick();
    });

    expect(view.getByTestId('chat-open-error').textContent).toContain('could not be opened');
    // The failed save is still shown, with its retry button.
    expect(view.getByTestId('chat-save-error')).toBeTruthy();
    expect(ui.history.currentId).toBe('latest');
    expect(texts()).toEqual(['latest question', 'latest answer', 'question', 'the answer']);
  });

  test('a message sent while a run is in flight waits for it, so each answer is saved in its own chat', async () => {
    const repository = seededRepository();
    await mount(repository);
    await act(async () => {
      await ui.sendMessage('to latest');
      await tick();
    });
    const first = await startAnswer('answer for latest');
    await act(async () => {
      await ai.chat.load('older');
      await tick();
    });

    // Sent with the chat UI's own function, which a chat UI of the app's may call during a run.
    let second: Promise<void> = Promise.resolve();
    await act(async () => {
      second = ui.sendMessage('to older');
      await tick();
    });
    expect(runAgents().length).toBe(1);
    expect(texts()).toEqual(['older question', 'older answer']);

    await act(async () => {
      endAnswer(first);
      await second;
      await tick();
    });
    expect(runAgents().length).toBe(2);
    expect(runAgents()[1].threadId).toBe('older');
    expect(ui.loading).toBe(true);
    await answer('answer for older');

    expect(ui.loading).toBe(false);
    expect(contents(repository.stored('latest'))).toEqual(['latest question', 'latest answer', 'to latest', 'answer for latest']);
    expect(contents(repository.stored('older'))).toEqual(['older question', 'older answer', 'to older', 'answer for older']);
  });

  test('chat.currentId is the chat on screen, also before a message is sent to it', async () => {
    const repository = seededRepository();
    await mount(repository);
    await act(async () => {
      await ui.sendMessage('to latest');
      await tick();
    });
    await answer('ok');

    await act(async () => {
      await ai.chat.load('older');
      await tick();
    });
    expect(ai.chat.currentId).toBe('older');
    expect((await ai.chat.get())?.id).toBe('older');

    let created = '';
    await act(async () => {
      created = await ai.chat.create();
      await tick();
    });
    expect(ai.chat.currentId).toBe(created);
  });

  const runTexts = (run: Record<string, unknown>) =>
    (run.messages as Array<{ content: unknown }>).map(message => message.content);

  test('a send in a chat whose run ended while another chat was viewed goes out with that run\'s answer', async () => {
    const repository = seededRepository();
    await mount(repository);
    await act(async () => {
      await ui.sendMessage('first');
      await tick();
    });
    const run = await startAnswer('first answer');
    await act(async () => {
      await ai.chat.load('older');
      await tick();
    });
    await act(async () => {
      endAnswer(run);
      await tick();
    });
    await act(async () => {
      await ai.chat.load('latest');
      await tick();
    });
    await act(async () => {
      await ui.sendMessage('again');
      await tick();
    });

    expect(runTexts(runAgents()[1])).toEqual(['latest question', 'latest answer', 'first', 'first answer', 'again']);
  });

  test('a send whose connection was lost and came back before the run went out is not sent', async () => {
    const repository = seededRepository();
    let releaseProps: () => void = () => {};
    const props = new Promise<void>((resolve) => { releaseProps = resolve; });
    render(
      <UseAIProvider
        serverUrl="http://localhost:8081"
        renderChat={false}
        chatRepository={repository}
        forwardedPropsProvider={async () => { await props; return {}; }}
      >
        <Probe />
      </UseAIProvider>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');

    let sending: Promise<unknown> = Promise.resolve(null);
    await act(async () => {
      sending = ui.sendMessage('question').then(() => null, error => error);
      await tick();
    });
    await act(async () => {
      socket.connected = false;
      socketHandlers.get('disconnect')!('transport close');
      await tick();
    });
    await connect();
    let failure: unknown = null;
    await act(async () => {
      releaseProps();
      failure = await sending;
      await tick();
    });

    // The chat already says that the connection was lost. No run that nothing keeps track of.
    expect((failure as Error).message).toBe('The connection was lost');
    expect(runAgents().length).toBe(0);
    expect(ui.loading).toBe(false);
    expect(texts()).toEqual([
      'latest question',
      'latest answer',
      'question',
      'The connection was lost. Please send your message again.',
    ]);
  });

  test('a message sent in the same tick as chat.create() goes to the created chat', async () => {
    const repository = seededRepository();
    await mount(repository);
    repository.delayMs = 30;

    let created = '';
    await act(async () => {
      const creating = ai.chat.create();
      const sending = ui.sendMessage('for the new chat');
      created = await creating;
      await sending;
      await tick(50);
    });

    expect(ui.history.currentId).toBe(created);
    expect(runAgents()[0].threadId).toBe(created);
    expect(texts()).toEqual(['for the new chat']);
    expect(contents(repository.stored('latest'))).toEqual(['latest question', 'latest answer']);
  });

  test('chat.sendMessage() marks its message as not added when it is not connected', async () => {
    const repository = seededRepository();
    await mount(repository);
    let failure: unknown = null;

    await act(async () => {
      socket.connected = false;
      socketHandlers.get('disconnect')!('transport close');
      await tick();
    });
    await act(async () => {
      failure = await ai.chat.sendMessage('while offline').then(() => null, error => error);
    });
    expect(isMessageNotAdded(failure)).toBe(true);
    expect(texts()).toEqual(['latest question', 'latest answer']);
  });
});
