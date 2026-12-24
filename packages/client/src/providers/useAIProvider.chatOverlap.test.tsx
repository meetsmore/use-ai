import React from 'react';
import { describe, test, expect } from 'bun:test';
import { render, act, cleanup } from '@testing-library/react';
import {
  installSocketMock,
  socketHandlers,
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

describe('UseAIProvider — two chat operations at the same time', () => {
  useQuietProvider();

  type Operation = 'send' | 'load' | 'create' | 'delete' | 'failing delete';
  const operations: Operation[] = ['send', 'load', 'create', 'delete', 'failing delete'];

  async function scenario(first: Operation, second: Operation, runInFlight: boolean) {
    const repository = seededRepository();
    let failDelete = false;
    repository.deleteChat = async (id) => {
      await tick(repository.delayMs);
      if (failDelete) {
        failDelete = false;
        throw new Error('delete failed');
      }
      repository.chats.delete(id);
    };
    await mount(repository);

    /** Messages whose send resolved. */
    const accepted: string[] = [];
    let deleted = false;

    let run: Record<string, unknown> | null = null;
    if (runInFlight) {
      await act(async () => {
        await ui.sendMessage('first');
        await tick();
      });
      accepted.push('first');
      run = await startAnswer('first answer');
    }

    const start = (operation: Operation, index: number): Promise<unknown> => {
      switch (operation) {
        case 'send': {
          const text = `message ${index}`;
          return ui.sendMessage(text).then(() => accepted.push(text), () => {});
        }
        case 'load':
          return ai.chat.load('older').catch(() => {});
        case 'create':
          return ai.chat.create();
        case 'failing delete':
          failDelete = true;
          return ai.chat.delete('latest').then(() => { deleted = true; }, () => {});
        case 'delete':
          return ai.chat.delete('latest').then(() => { deleted = true; }, () => {});
      }
    };

    repository.delayMs = 15;
    await act(async () => {
      const one = start(first, 1);
      await tick(5);
      const two = start(second, 2);
      await tick(5);
      // The run in flight ends while both operations are waiting for the repository.
      if (run) endAnswer(run);
      await Promise.all([one, two]);
      await tick(40);
    });
    // A run that one of the operations started.
    if (!run && runAgents().length > 0) {
      const started = await startAnswer('an answer');
      await act(async () => {
        endAnswer(started);
        await tick();
      });
    }
    await waitFor(() => ai.chat.status === 'ready' && ai.chat.saveStatus === 'saved', 'the operations');

    // A chat is open, and the screen shows what the repository has of it.
    const displayedId = ui.history.currentId!;
    expect(displayedId).not.toBeNull();
    // A new chat without a message is not in the repository.
    expect(texts()).toEqual(repository.chats.has(displayedId) ? contents(repository.stored(displayedId)) : []);

    // A deleted chat is gone. A chat whose delete failed still has what it had.
    expect(repository.chats.has('latest')).toBe(!deleted);
    if (!deleted) {
      expect(contents(repository.stored('latest')).slice(0, 2)).toEqual(['latest question', 'latest answer']);
    }
    expect(contents(repository.stored('older')).slice(0, 2)).toEqual(['older question', 'older answer']);

    // Every message that was sent is in one chat, unless that chat was deleted.
    const stored = [...repository.chats.values()].flatMap(chat => contents(chat));
    for (const text of accepted) {
      const copies = stored.filter(content => content === text).length;
      expect({ text, copies: deleted ? Math.max(copies, 1) : copies }).toEqual({ text, copies: 1 });
    }
    // An answer is in the chat of its question, right after it.
    for (const chat of repository.chats.values()) {
      const inChat = contents(chat);
      for (const [question, reply] of [['first', 'first answer'], ['message 1', 'an answer'], ['message 2', 'an answer']]) {
        if (inChat.includes(question) && inChat.includes(reply)) {
          expect(inChat.indexOf(reply)).toBe(inChat.indexOf(question) + 1);
        }
      }
      expect({ chat: chat.id, answerWithoutQuestion: inChat.includes('first answer') && !inChat.includes('first') })
        .toEqual({ chat: chat.id, answerWithoutQuestion: false });
    }

    // The chat can be used: the next message and its answer go to the displayed chat.
    await act(async () => {
      await ui.sendMessage('last');
      await tick();
    });
    await answer('last answer');
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the last save');
    expect(ui.history.currentId).toBe(displayedId);
    expect(contents(repository.stored(displayedId)).slice(-2)).toEqual(['last', 'last answer']);
    expect(texts().slice(-2)).toEqual(['last', 'last answer']);
  }

  for (const runInFlight of [false, true]) {
    for (const first of operations) {
      for (const second of operations) {
        // The chat does not take a message while a run is in flight or another message is being sent.
        if (runInFlight && (first === 'send' || second === 'send')) continue;
        if (first === 'send' && second === 'send') continue;
        test(`${first}, then ${second}${runInFlight ? ', while a run is in flight' : ''}`, async () => {
          await scenario(first, second, runInFlight);
        });
      }
    }
  }
});

describe('UseAIProvider — operations that overlap with a read, a retry or a failed save', () => {
  useQuietProvider();

  test('deleting the displayed chat while another chat is being opened still opens that chat, also when the delete fails', async () => {
    for (const deleteFails of [false, true]) {
      const repository = seededRepository();
      await mount(repository);
      if (deleteFails) repository.deleteChat = async () => { await tick(10); throw new Error('delete failed'); };
      repository.delayMs = 40;
      await act(async () => {
        const loading = ai.chat.load('older');
        await tick(5);
        const deleting = ai.chat.delete('latest').catch(() => {});
        await Promise.all([loading, deleting]);
        await tick(60);
      });
      expect(ui.history.currentId).toBe('older');
      expect(texts()).toEqual(['older question', 'older answer']);
      expect(repository.chats.has('latest')).toBe(deleteFails);
      cleanup();
      socketHandlers.clear();
      sent.length = 0;
    }
  });

  test('a chat asked for while the first chat is being opened is shown, also when the first chat is a new one', async () => {
    const repository = seededRepository();
    repository.delayMs = 40;
    render(
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository} initialChat={{ chatId: 'not there' }}>
        <Probe />
      </UseAIProvider>
    );
    await connect();
    expect(ai.chat.status).toBe('initializing');
    await act(async () => {
      await ai.chat.load('older');
      await tick(60);
    });
    expect(ui.history.currentId).toBe('older');
    expect(texts()).toEqual(['older question', 'older answer']);
  });

  test('a new chat that was saved after its delete failed is deleted from the repository the next time', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const chatId = ui.history.currentId!;
    const deleteChat = repository.deleteChat.bind(repository);
    repository.deleteChat = async () => { throw new Error('delete failed'); };
    repository.delayMs = 30;
    repository.failSaves = true;
    await act(async () => {
      // The first save is on the way, so the delete goes to the repository after it. Both fail.
      await ui.sendMessage('question');
      emit({ type: 'RUN_ERROR', message: 'RATE_LIMITED' });
      await tick(5);
      const deleting = ai.chat.delete(chatId).catch(() => {});
      await tick(15);
      expect(repository.chats.has(chatId)).toBe(false);
      await deleting;
      // The repository never got the chat. It is saved now that the delete failed.
      expect(repository.chats.has(chatId)).toBe(false);
      repository.failSaves = false;
      await tick(100);
    });
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save after the failed delete');
    expect(repository.chats.has(chatId)).toBe(true);

    repository.deleteChat = deleteChat;
    await act(async () => { await ai.chat.delete(chatId); await tick(60); });
    expect(repository.chats.has(chatId)).toBe(false);
  });

  test('two loads whose reads finish in the same tick: the one asked for last is shown and usable', async () => {
    const repository = seededRepository();
    repository.seed('third', ['third question', 'third answer'], new Date(500));
    await mount(repository);
    // Like LocalStorageChatRepository: answers without a timer.
    repository.loadChat = async (id) => {
      const chat = repository.chats.get(id);
      return chat ? structuredClone(chat) : null;
    };
    await act(async () => {
      const one = ai.chat.load('older');
      const two = ai.chat.load('third');
      await Promise.all([one, two]);
      await tick();
    });
    expect(ui.history.currentId).toBe('third');
    expect(texts()).toEqual(['third question', 'third answer']);
    let failure: unknown = null;
    await act(async () => {
      failure = await ui.sendMessage('more').then(() => null, error => error);
      await tick();
    });
    expect(failure).toBeNull();
  });

  test('a new chat whose first save failed and was saved on retry is deleted from the repository', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const chatId = ui.history.currentId!;
    repository.failSaves = true;
    await act(async () => {
      await ui.sendMessage('question');
      await tick();
    });
    await answer('the answer');
    expect(ai.chat.saveStatus).toBe('error');
    repository.failSaves = false;
    await act(async () => {
      ai.chat.retrySave();
      await tick();
    });
    expect(ai.chat.saveStatus).toBe('saved');
    expect(repository.chats.has(chatId)).toBe(true);
    await act(async () => {
      await ai.chat.delete(chatId);
      await tick(30);
    });
    expect(repository.chats.has(chatId)).toBe(false);
  });

  test('clearing a new chat while its first save is running: the repository ends up cleared too', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const newId = ui.history.currentId!;
    repository.delayMs = 60;
    await act(async () => {
      await ui.sendMessage('secret');
      emit({ type: 'RUN_ERROR', message: 'RATE_LIMITED' });
      await tick(5);
      await ai.chat.clear();
    });
    expect(texts()).toEqual([]);
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    await act(async () => { await tick(150); });
    expect(texts()).toEqual([]);
    expect(repository.chats.has(newId) ? contents(repository.stored(newId)) : []).toEqual([]);
  });

  test('after a failed start, a load and then a send made together: the chat is opened, and the message is rejected', async () => {
    const repository = seededRepository();
    const listChats = repository.listChats.bind(repository);
    repository.listChats = async () => { throw new Error('unreachable'); };
    await mount(repository);
    expect(ai.chat.status).toBe('error');
    repository.listChats = listChats;
    repository.delayMs = 10;
    let failure: unknown = null;
    await act(async () => {
      const loading = ai.chat.load('older');
      const sending = ui.sendMessage('one').catch((reason: unknown) => { failure = reason; });
      await Promise.all([loading, sending]);
      await tick(60);
    });
    expect(ui.history.currentId).toBe('older');
    expect(isMessageNotAdded(failure)).toBe(true);
    expect(runAgents()).toHaveLength(0);
  });

  test('after a failed start, a retry and then create() made together: the created chat is not replaced', async () => {
    const repository = seededRepository();
    const listChats = repository.listChats.bind(repository);
    repository.listChats = async () => { throw new Error('unreachable'); };
    await mount(repository);
    expect(ai.chat.status).toBe('error');
    repository.listChats = listChats;
    repository.delayMs = 10;
    let createdId = '';
    await act(async () => {
      ui.init!.retry();
      createdId = await ai.chat.create();
      await tick(80);
    });
    expect(ui.history.currentId).toBe(createdId);
  });

  test('deleting twice a chat that is not in memory, when the repository fails: both callers learn it', async () => {
    const repository = seededRepository();
    await mount(repository);
    repository.deleteChat = async () => { await tick(10); throw new Error('delete failed'); };
    let results: unknown[] = [];
    await act(async () => {
      const one = ai.chat.delete('older').then(() => 'resolved', () => 'rejected');
      const two = ai.chat.delete('older').then(() => 'resolved', () => 'rejected');
      results = await Promise.all([one, two]);
    });
    expect(results).toEqual(['rejected', 'rejected']);
  });
});
