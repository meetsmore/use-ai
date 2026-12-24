import React from 'react';
import { describe, test, expect } from 'bun:test';
import { render, act, fireEvent } from '@testing-library/react';
import {
  installSocketMock,
  isNewChat,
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
  aborts,
  contents,
  startAnswer,
  endAnswer,
  UseAIProvider,
  isMessageNotAdded,
} from '../../test/chat-repository-test-utils';

installSocketMock();

describe('UseAIProvider — deleting and switching chats with a slow repository', () => {
  useQuietProvider();

  test('a deleted chat leaves the screen at once, and a save still waiting does not bring it back', async () => {
    const repository = seededRepository();
    await mount(repository);

    repository.delayMs = 30;
    let deleting: Promise<void> = Promise.resolve();
    await act(async () => {
      // The message's save is still running when the chat is deleted, and the answer's
      // save would come after the delete.
      await ui.sendMessage('more');
      deleting = ai.chat.delete('latest');
    });
    // A new chat is in its place at once, without waiting for the repository.
    expect(ai.chat.status).toBe('ready');
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);
    expect(texts()).toEqual([]);
    await answer('too late');

    await act(async () => {
      await deleting;
      await tick(100);
    });
    expect(repository.chats.has('latest')).toBe(false);
    expect(ai.chat.saveStatus).toBe('saved');
    // A new chat was opened in place of the deleted one.
    expect(ai.chat.status).toBe('ready');
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);
    // The new chat has no message: it is not listed.
    expect((await ai.chat.list()).map(chat => chat.id)).toEqual(['older']);
  });

  test('a delete that fails rejects, leaves the screen as it is, and the chat is listed again with what was not saved yet', async () => {
    const repository = seededRepository();
    await mount(repository);

    repository.delayMs = 30;
    repository.deleteChat = async () => {
      await tick(30);
      throw new Error('delete failed');
    };
    let error: unknown = null;
    await act(async () => {
      await ui.sendMessage('first');
      // Replaces nothing yet: the first save is running, this one waits behind it.
      ui.feedback!.submit('latest-m1', 'trace', 'upvote');
      error = await ai.chat.delete('latest').then(() => null, reason => reason);
      await tick();
    });

    expect(error).toBeInstanceOf(Error);
    // The new chat that took its place stays on screen.
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);
    expect(texts()).toEqual([]);
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    // The run of 'first' ended with the delete: its message has an error under it.
    const stored = repository.stored('latest');
    expect(stored.messages.map(message => message.content).slice(0, 3)).toEqual(['latest question', 'latest answer', 'first']);
    expect(stored.messages.map(message => message.displayMode)).toEqual([undefined, undefined, undefined, 'error']);
    expect(stored.messages[1].feedback).toBe('upvote');

    // It is listed, and can be opened again.
    expect((await ai.chat.list()).map(chat => chat.id)).toContain('latest');
    await act(async () => {
      await ai.chat.load('latest');
    });
    expect(ui.history.currentId).toBe('latest');
    expect(texts().slice(0, 3)).toEqual(['latest question', 'latest answer', 'first']);
  });

  test('the delete button of the built-in chat shows a notice when the delete fails, and the chat is not lost', async () => {
    const repository = seededRepository();
    repository.deleteChat = async () => { throw new Error('delete failed'); };
    globalThis.confirm = () => true;
    const view = render(
      <UseAIProvider serverUrl="http://localhost:8081" chatRepository={repository}>
        <Probe />
      </UseAIProvider>
    );
    await connect();
    await act(async () => {
      ui.ui.setOpen(true);
    });

    await act(async () => {
      fireEvent.click(view.getByTestId('delete-chat-button'));
      await tick();
    });

    // The new chat stays on screen: the chat is opened again from the list.
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);
    expect(texts()).toEqual([]);
    expect(view.getByTestId('chat-delete-error').textContent).toContain('could not be deleted');
    expect([...repository.chats.keys()].sort()).toEqual(['latest', 'older']);
    expect((await ai.chat.list()).map(chat => chat.id).sort()).toEqual(['latest', 'older']);
  });

  test('a chat created while another one is being loaded replaces it', async () => {
    const repository = seededRepository();
    await mount(repository);

    repository.delayMs = 60;
    let loading: Promise<void> = Promise.resolve();
    await act(async () => {
      loading = ai.chat.load('older');
      await tick(5);
    });
    repository.delayMs = 0;
    let createdId = '';
    await act(async () => {
      createdId = await ai.chat.create();
      await loading;
      await tick(80);
    });

    expect(ui.history.currentId).toBe(createdId);
    expect(texts()).toEqual([]);
  });

  test('of two chats being loaded, the one asked for last is shown', async () => {
    const repository = seededRepository();
    repository.seed('third', ['third question', 'third answer'], new Date(500));
    await mount(repository);

    await act(async () => {
      repository.delayMs = 60;
      const slow = ai.chat.load('older');
      await tick(5);
      repository.delayMs = 0;
      await ai.chat.load('third');
      await slow;
      await tick(80);
    });

    expect(ui.history.currentId).toBe('third');
    expect(texts()).toEqual(['third question', 'third answer']);
  });

  test('a message sent while a chat is being loaded is rejected, and the next one goes to that chat', async () => {
    const repository = seededRepository();
    await mount(repository);
    expect(ui.init!.acceptsMessages).toBe(true);

    let failure: unknown = null;
    await act(async () => {
      repository.delayMs = 60;
      void ai.chat.load('older');
      await tick(5);
      await ui.sendMessage('to the chat being loaded').catch((reason: unknown) => { failure = reason; });
    });
    // Not to the chat that is still on screen, and not kept for the one being opened.
    expect(isMessageNotAdded(failure)).toBe(true);
    expect(ui.init!.acceptsMessages).toBe(false);
    expect(runAgents()).toHaveLength(0);
    expect(texts()).toEqual(['latest question', 'latest answer']);

    await waitFor(() => ui.history.currentId === 'older', 'the loaded chat');
    expect(ui.init!.acceptsMessages).toBe(true);
    await act(async () => {
      await ui.sendMessage('again');
      await tick(20);
    });
    expect(runAgents()[0].threadId).toBe('older');
    expect(texts()).toEqual(['older question', 'older answer', 'again']);
    expect(contents(repository.stored('latest'))).toEqual(['latest question', 'latest answer']);
  });

  test('a chat deleted in the tick its read returns is not put on screen', async () => {
    const repository = seededRepository();
    await mount(repository);

    let release: (() => void) | null = null;
    const realLoad = repository.loadChat.bind(repository);
    repository.loadChat = (id: string) => (id === 'older'
      ? new Promise((resolve) => { release = () => resolve(structuredClone(repository.chats.get(id)!)); })
      : realLoad(id));
    repository.delayMs = 30;
    let loadError: unknown = null;
    await act(async () => {
      const loading = ai.chat.load('older').catch((reason: unknown) => { loadError = reason; });
      await tick(5);
      release!();
      queueMicrotask(() => { void ai.chat.delete('older').catch(() => {}); });
      await loading;
      await tick(100);
    });
    expect(repository.chats.has('older')).toBe(false);
    expect({ displayed: ui.history.currentId, loadFailed: loadError !== null })
      .toEqual({ displayed: 'latest', loadFailed: true });
  });
});

describe('UseAIProvider — a chat that is deleted while it is in use', () => {
  useQuietProvider();

  test('a message sent while the displayed chat is being deleted goes to the chat opened in its place', async () => {
    const repository = seededRepository();
    await mount(repository);

    repository.delayMs = 40;
    await act(async () => {
      const deleting = ai.chat.delete('latest');
      await tick(5);
      const sending = ui.sendMessage('typed during the delete');
      await deleting;
      await sending;
      await tick();
    });
    const chatId = ui.history.currentId!;
    expect(chatId).not.toBe('latest');
    expect(texts()).toEqual(['typed during the delete']);

    await answer('the answer');
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    expect(contents(repository.stored(chatId))).toEqual(['typed during the delete', 'the answer']);
    expect(repository.chats.has('latest')).toBe(false);
  });

  test('deleting the chat of the run in flight ends the run, and after a failed delete the chat has an error under the message', async () => {
    const repository = seededRepository();
    await mount(repository);
    await act(async () => {
      await ui.sendMessage('question');
      await tick();
    });
    const run = await startAnswer('half an answer');

    repository.deleteChat = async () => {
      await tick(40);
      throw new Error('delete failed');
    };
    let error: unknown = null;
    await act(async () => {
      const deleting = ai.chat.delete('latest').then(() => null, reason => reason);
      await tick(5);
      expect(aborts()).toEqual([run.runId]);
      // The run has ended: what the server still sends for it is not taken.
      endAnswer(run);
      error = await deleting;
      await tick();
    });

    expect(error).toBeInstanceOf(Error);
    // The new chat stays on screen.
    expect(isNewChat(repository, ai.chat.currentId)).toBe(true);
    expect(ui.loading).toBe(false);
    expect(texts()).toEqual([]);
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    expect(contents(repository.stored('latest')).slice(0, 3)).toEqual(['latest question', 'latest answer', 'question']);
    expect(repository.stored('latest').messages.map(message => message.displayMode))
      .toEqual([undefined, undefined, undefined, 'error']);
  });

  test('deleting another chat does not stop the run', async () => {
    const repository = seededRepository();
    await mount(repository);
    await act(async () => {
      await ui.sendMessage('question');
      await tick();
    });
    const run = await startAnswer('the answer');

    await act(async () => {
      await ai.chat.delete('older');
      endAnswer(run);
      await tick();
    });

    expect(aborts()).toEqual([]);
    expect(ui.history.currentId).toBe('latest');
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    expect(contents(repository.stored('latest'))).toEqual(['latest question', 'latest answer', 'question', 'the answer']);
    expect(repository.chats.has('older')).toBe(false);
  });

  test('a chat that is deleted while it is being loaded is not shown and does not come back', async () => {
    const repository = seededRepository();
    await mount(repository);

    repository.delayMs = 40;
    let loadError: unknown = null;
    await act(async () => {
      const loading = ai.chat.load('older').then(() => null, reason => reason);
      await tick(5);
      const deleting = ai.chat.delete('older');
      loadError = await loading;
      await deleting;
      await tick(100);
    });
    expect(loadError).toBeInstanceOf(Error);
    expect(ui.history.currentId).toBe('latest');
    expect(texts()).toEqual(['latest question', 'latest answer']);

    await act(async () => {
      await ui.sendMessage('next');
      await tick();
    });
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    expect(repository.chats.has('older')).toBe(false);
    expect(contents(repository.stored('latest'))).toEqual(['latest question', 'latest answer', 'next']);
  });

  test('deleting a chat that is only being viewed opens a new chat too, also when the delete fails', async () => {
    const repository = seededRepository();
    await mount(repository);
    await act(async () => {
      await ui.sendMessage('question');
      await tick();
    });
    await answer('the answer');
    await act(async () => {
      await ai.chat.load('older');
    });
    expect(ui.history.currentId).toBe('older');

    const deleteChat = repository.deleteChat.bind(repository);
    repository.deleteChat = async () => { throw new Error('delete failed'); };
    let failure: unknown = null;
    await act(async () => {
      failure = await ai.chat.delete('older').then(() => null, error => error);
      await tick();
    });
    expect((failure as Error).message).toBe('delete failed');
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);
    expect(texts()).toEqual([]);

    repository.deleteChat = deleteChat;
    await act(async () => {
      await ai.chat.delete('older');
      await tick();
    });
    expect(ai.chat.status).toBe('ready');
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);
    expect(texts()).toEqual([]);
    expect([...repository.chats.keys()]).toEqual(['latest']);
  });

  test('deleting a chat twice deletes it once', async () => {
    const repository = seededRepository();
    await mount(repository);
    let deletes = 0;
    const deleteChat = repository.deleteChat.bind(repository);
    repository.deleteChat = async (id) => {
      deletes++;
      await deleteChat(id);
    };

    repository.delayMs = 20;
    await act(async () => {
      await Promise.all([ai.chat.delete('latest'), ai.chat.delete('latest')]);
      await tick();
    });
    expect(deletes).toBe(1);
    expect([...repository.chats.keys()]).toEqual(['older']);
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);
  });
});
