import { describe, test, expect } from 'bun:test';
import { act } from '@testing-library/react';
import {
  installSocketMock,
  RemoteLikeRepository,
  isNewChat,
  ui,
  ai,
  tick,
  emit,
  runAgents,
  texts,
  mount,
  answer,
  waitFor,
  seededRepository,
  useQuietProvider,
  contents,
} from '../../test/chat-repository-test-utils';

installSocketMock();

describe('UseAIProvider — a new chat is in memory until its first message', () => {
  useQuietProvider();

  test('a new chat reaches the repository with its first message, with what it was created with and given since', async () => {
    const repository = seededRepository();
    await mount(repository);

    let chatId = '';
    await act(async () => {
      chatId = await ai.chat.create({ metadata: { document: 'a' }, agent: 'document-agent' });
      await ai.chat.updateMetadata({ step: 1 });
      await ai.chat.clear();
      await tick();
    });
    expect(ui.history.currentId).toBe(chatId);
    expect(ai.chat.saveStatus).toBe('saved');
    expect(repository.chats.has(chatId)).toBe(false);
    expect((await ai.chat.list()).map(chat => chat.id)).toEqual(['latest', 'older']);
    expect((await ai.chat.get())!.metadata).toEqual({ document: 'a', step: 1 });

    await act(async () => {
      await ui.sendMessage('first message');
      await tick();
    });
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save');
    const stored = repository.stored(chatId);
    expect(contents(stored)).toEqual(['first message']);
    expect(stored.metadata).toEqual({ document: 'a', step: 1 });
    expect(stored.agent).toBe('document-agent');
    expect((await ai.chat.list()).map(chat => chat.id)).toContain(chatId);
  });

  test('the id of a new chat can be used after another chat was opened', async () => {
    const repository = seededRepository();
    await mount(repository);

    let chatId = '';
    await act(async () => {
      chatId = await ai.chat.create({ metadata: { document: 'a' } });
      await ai.chat.load('older');
    });
    expect(ui.history.currentId).toBe('older');

    await act(async () => {
      await ai.chat.load(chatId);
    });
    expect(ui.history.currentId).toBe(chatId);
    expect(texts()).toEqual([]);
    expect((await ai.chat.get())!.metadata).toEqual({ document: 'a' });
  });

  test('deleting a new chat asks nothing of the repository, and another new chat takes its place', async () => {
    const repository = seededRepository();
    let deletes = 0;
    const deleteChat = repository.deleteChat.bind(repository);
    repository.deleteChat = async (id) => {
      deletes++;
      await deleteChat(id);
    };
    await mount(repository, 'new');
    const chatId = ui.history.currentId!;

    await act(async () => {
      await ai.chat.delete(chatId);
      await tick();
    });
    expect(deletes).toBe(0);
    expect(ai.chat.status).toBe('ready');
    expect(ui.history.currentId).not.toBe(chatId);
    expect(isNewChat(repository, ui.history.currentId)).toBe(true);

    let failure: unknown = null;
    await act(async () => {
      failure = await ai.chat.load(chatId).then(() => null, error => error);
    });
    expect((failure as Error).message).toContain('Chat not found');
  });

  test('a cleared chat that is being deleted is not taken for the new chat that replaces it', async () => {
    const repository = seededRepository();
    // Without a title, as a repository may store it: cleared, it looks like a new chat.
    repository.stored('latest').title = undefined;
    await mount(repository);
    await act(async () => {
      await ai.chat.clear();
      await tick();
    });
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save');

    repository.delayMs = 30;
    await act(async () => {
      const deleting = ai.chat.delete('latest');
      await tick(5);
      // Sent while the repository is still deleting the chat.
      await ui.sendMessage('after the delete');
      await deleting;
      await tick();
    });
    expect(ui.history.currentId).not.toBe('latest');
    expect(runAgents()[0].threadId).toBe(ui.history.currentId);
    expect(repository.chats.has('latest')).toBe(false);
  });

  test('a new chat opened while another chat is being loaded stays on screen, also when the displayed blank chat is used for it', async () => {
    const repository = seededRepository();
    await mount(repository, 'new');
    const blankId = ui.history.currentId!;

    repository.delayMs = 60;
    let createdId = '';
    await act(async () => {
      const loading = ai.chat.load('older');
      await tick(5);
      createdId = await ai.chat.create();
      await loading;
      await tick(80);
    });
    expect(createdId).toBe(blankId);
    expect(ui.history.currentId).toBe(blankId);

    // And a message does not wait for the load that no longer applies.
    await act(async () => {
      void ai.chat.load('older').catch(() => {});
      await tick(5);
      await ai.chat.create();
      await ui.sendMessage('to the new chat');
    });
    expect(runAgents()[0].threadId).toBe(blankId);
  });

  test('chat.list() has a new chat whose first save finishes while the repository makes the list', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const chatId = ui.history.currentId!;
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    repository.listChats = async () => {
      // The list is made now, and arrives later.
      const snapshot = [...repository.chats.values()].map(({ messages: _messages, ...rest }) => rest);
      await gate;
      return snapshot;
    };

    repository.delayMs = 30;
    let listing: Promise<Array<{ id: string }>> = Promise.resolve([]);
    await act(async () => {
      await ui.sendMessage('question');
      listing = ai.chat.list();
    });
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save');
    release();
    expect((await listing).map(chat => chat.id)).toEqual([chatId]);
  });

  test('a new chat whose first save failed is deleted without asking the repository, which never had it', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const chatId = ui.history.currentId!;
    const deleted: string[] = [];
    repository.deleteChat = async (id) => {
      deleted.push(id);
      throw new Error('404');
    };

    repository.failSaves = true;
    await act(async () => {
      await ui.sendMessage('question');
      await tick();
    });
    await answer('the answer');
    expect(ai.chat.saveStatus).toBe('error');
    repository.failSaves = false;

    let failure: unknown = 'not settled';
    await act(async () => {
      failure = await ai.chat.delete(chatId).then(() => null, error => error);
      // A second delete of a chat that is gone does nothing.
      await ai.chat.delete(chatId);
      await tick(30);
    });
    expect(failure).toBeNull();
    expect(deleted).toEqual([]);
    expect(repository.chats.has(chatId)).toBe(false);
    expect(ai.chat.saveStatus).toBe('saved');
    expect(ui.history.currentId).not.toBe(chatId);
  });

  test('a run the server refuses before it starts adds only its error to the chat, not the tool calls of earlier runs', async () => {
    const repository = new RemoteLikeRepository('repo');
    repository.chats.set('with-tools', {
      id: 'with-tools',
      title: 'delete 7',
      createdAt: new Date(0),
      updatedAt: new Date(5000),
      messages: [
        { id: 'u1', role: 'user', content: 'delete 7', createdAt: new Date(0) },
        { id: 'a1', role: 'assistant', content: '', createdAt: new Date(0), toolCalls: [{ id: 'tc1', type: 'function', function: { name: 'deleteItem', arguments: '{"id":7}' } }] },
        { id: 't1', role: 'tool', content: '{"deleted":7}', createdAt: new Date(0), toolCallId: 'tc1' },
        { id: 'a2', role: 'assistant', content: 'done', createdAt: new Date(0) },
      ],
    });
    await mount(repository);

    // Twice: RUN_ERROR without RUN_STARTED, as for a rate limit.
    for (const text of ['next', 'again']) {
      await act(async () => {
        await ui.sendMessage(text);
        await tick();
      });
      await act(async () => {
        emit({ type: 'RUN_ERROR', message: 'RATE_LIMITED' });
        await tick();
      });
    }
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    const stored = repository.stored('with-tools').messages;
    expect(stored.map(message => `${message.role}${message.toolCalls ? '+toolCalls' : ''}${message.displayMode === 'error' ? ':error' : ''}`)).toEqual([
      'user', 'assistant+toolCalls', 'tool', 'assistant', 'user', 'assistant:error', 'user', 'assistant:error',
    ]);
  });

  test('changing the metadata of an open chat saves the chat, and rejects when that fails', async () => {
    const repository = seededRepository();
    await mount(repository);

    repository.failSaves = true;
    let failure: unknown = null;
    await act(async () => {
      failure = await ai.chat.updateMetadata({ reviewed: true }).then(() => null, error => error);
      await tick();
    });
    expect((failure as Error).message).toBe('save failed');
    expect(ai.chat.saveStatus).toBe('error');
    // In memory it is changed, as a message that could not be saved stays on screen.
    expect((await ai.chat.get())!.metadata).toEqual({ reviewed: true });
    expect(repository.stored('latest').metadata).toBeUndefined();

    repository.failSaves = false;
    await act(async () => {
      ai.chat.retrySave();
      await tick();
    });
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the retry');
    expect(repository.stored('latest').metadata).toEqual({ reviewed: true });
    expect(contents(repository.stored('latest'))).toEqual(['latest question', 'latest answer']);
  });

  test('a chat whose delete failed can be opened again, and the new chat keeps what was written in it meanwhile', async () => {
    const repository = seededRepository();
    await mount(repository);
    repository.deleteChat = async () => {
      await tick(40);
      throw new Error('delete failed');
    };

    let failure: unknown = null;
    await act(async () => {
      const deleting = ai.chat.delete('latest').then(() => null, error => error);
      await tick(5);
      await ui.sendMessage('in the new chat');
      failure = await deleting;
      await tick();
    });
    expect((failure as Error).message).toBe('delete failed');
    const chatId = ui.history.currentId!;
    expect(chatId).not.toBe('latest');
    expect(texts()).toEqual(['in the new chat']);

    // The chat that was not deleted is still there, and can be opened.
    expect((await ai.chat.list()).map(chat => chat.id)).toContain('latest');
    await answer('ok');
    await act(async () => {
      await ai.chat.load('latest');
    });
    expect(texts()).toEqual(['latest question', 'latest answer']);
  });
});
