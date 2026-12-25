import { describe, test, expect, spyOn, beforeEach, afterEach } from 'bun:test';
import { ChatWriteQueue } from './chatWriteQueue';
import type { Chat, ChatRepository } from '../chatRepository/types';

type Deferred = { resolve: () => void; reject: (error: unknown) => void };

/** A repository whose writes finish only when the test settles them. */
function createControlledRepository() {
  const calls: string[] = [];
  const pending: Deferred[] = [];
  const wait = () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
  const repository: ChatRepository = {
    loadChat: async () => null,
    listChats: async () => [],
    deleteAll: async () => {},
    saveChat: (chat: Chat) => {
      calls.push(`save:${chat.id}:${chat.messages.length}`);
      return wait();
    },
    deleteChat: (id: string) => {
      calls.push(`delete:${id}`);
      return wait();
    },
  };
  const settle = async (action: (deferred: Deferred) => void) => {
    action(pending.shift()!);
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  return {
    repository,
    calls,
    succeed: () => settle(deferred => deferred.resolve()),
    fail: (error: unknown = new Error('offline')) => settle(deferred => deferred.reject(error)),
  };
}

const chatWith = (id: string, messageCount: number): Chat => ({
  id,
  messages: Array.from({ length: messageCount }, (_, index) => ({
    id: `m${index}`,
    role: 'user' as const,
    content: `message ${index}`,
    createdAt: new Date(0),
  })),
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

describe('ChatWriteQueue', () => {
  let errorSpy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
  });

  test('runs the writes of one chat one at a time, in order', async () => {
    const { repository, calls, succeed } = createControlledRepository();
    const queue = new ChatWriteQueue(repository, () => {});

    void queue.save(chatWith('a', 1));
    const deleted = queue.delete('a');
    expect(calls).toEqual(['save:a:1']);

    await succeed();
    expect(calls).toEqual(['save:a:1', 'delete:a']);
    await succeed();
    await deleted;
    expect(queue.status).toBe('saved');
  });

  test('replaces a waiting save with the newer save of the same chat', async () => {
    const { repository, calls, succeed } = createControlledRepository();
    const queue = new ChatWriteQueue(repository, () => {});

    void queue.save(chatWith('a', 1));
    void queue.save(chatWith('a', 2));
    void queue.save(chatWith('a', 3));
    await succeed();
    await succeed();

    expect(calls).toEqual(['save:a:1', 'save:a:3']);
    expect(queue.status).toBe('saved');
  });

  test('writes of different chats do not wait for each other', () => {
    const { repository, calls } = createControlledRepository();
    const queue = new ChatWriteQueue(repository, () => {});

    void queue.save(chatWith('a', 1));
    void queue.save(chatWith('b', 1));

    expect(calls).toEqual(['save:a:1', 'save:b:1']);
  });

  test('reports a failed save as error until a later save of the chat succeeds', async () => {
    const { repository, succeed, fail } = createControlledRepository();
    const statuses: string[] = [];
    const queue: ChatWriteQueue = new ChatWriteQueue(repository, () => statuses.push(queue.status));
    const offline = new Error('offline');

    void queue.save(chatWith('a', 1));
    expect(queue.status).toBe('saving');
    await fail(offline);
    expect(queue.status).toBe('error');
    expect(queue.error).toBe(offline);
    expect(queue.failures()).toEqual(['a']);
    expect(queue.hasUnsaved('a')).toBe(true);

    void queue.save(chatWith('a', 2));
    expect(queue.status).toBe('saving');
    await succeed();
    expect(queue.status).toBe('saved');
    expect(queue.error).toBeNull();
    expect(queue.hasUnsaved('a')).toBe(false);
    expect(statuses[statuses.length - 1]).toBe('saved');
  });

  test('save() resolves when the chat is stored and rejects when it is not, for each save it replaced too', async () => {
    const { repository, calls, succeed, fail } = createControlledRepository();
    const queue = new ChatWriteQueue(repository, () => {});

    const first = queue.save(chatWith('a', 1)).then(() => 'stored', () => 'failed');
    const second = queue.save(chatWith('a', 2)).then(() => 'stored', () => 'failed');
    // Replaces the second, which has not started.
    const third = queue.save(chatWith('a', 3)).then(() => 'stored', () => 'failed');
    await succeed();
    await fail();

    expect(calls).toEqual(['save:a:1', 'save:a:3']);
    expect([await first, await second, await third]).toEqual(['stored', 'failed', 'failed']);
    expect(queue.status).toBe('error');
  });

  test('a save that fails while a newer save waits is not reported: the newer one is its retry', async () => {
    const { repository, succeed, fail } = createControlledRepository();
    const queue = new ChatWriteQueue(repository, () => {});

    void queue.save(chatWith('a', 1));
    void queue.save(chatWith('a', 2));
    await fail();
    expect(queue.status).toBe('saving');
    await succeed();
    expect(queue.status).toBe('saved');
  });

  test('a delete runs after the writes already made to the chat', async () => {
    const { repository, calls, succeed } = createControlledRepository();
    const queue = new ChatWriteQueue(repository, () => {});

    void queue.save(chatWith('a', 1));
    void queue.save(chatWith('a', 2));
    const deleted = queue.delete('a');
    await succeed();
    await succeed();
    await succeed();
    await deleted;

    expect(calls).toEqual(['save:a:1', 'save:a:2', 'delete:a']);
    expect(queue.status).toBe('saved');
  });

  test('a delete clears the failed save of the chat, and a failed delete leaves it', async () => {
    const { repository, succeed, fail } = createControlledRepository();
    const queue = new ChatWriteQueue(repository, () => {});

    void queue.save(chatWith('a', 1));
    await fail();
    const failedDelete = queue.delete('a').then(() => null, error => error);
    await fail();
    expect(await failedDelete).toBeInstanceOf(Error);
    expect(queue.status).toBe('error');

    const deleted = queue.delete('a');
    await succeed();
    await deleted;
    expect(queue.status).toBe('saved');
    expect(queue.hasUnsaved('a')).toBe(false);
  });

  test('a second delete of a chat shares the waiting delete', async () => {
    const { repository, calls, succeed, fail } = createControlledRepository();
    const queue = new ChatWriteQueue(repository, () => {});

    void queue.save(chatWith('a', 1));
    const first = queue.delete('a').then(() => null, error => error);
    const second = queue.delete('a').then(() => null, error => error);
    await succeed();
    await fail();

    expect(await first).toBeInstanceOf(Error);
    expect(await second).toBeInstanceOf(Error);
    expect(calls).toEqual(['save:a:1', 'delete:a']);
    expect(queue.status).toBe('saved');
  });

  test('close: the waiting writes are dropped, the running one is left alone, and every promise rejects', async () => {
    const { repository, calls, fail } = createControlledRepository();
    const statuses: string[] = [];
    const queue: ChatWriteQueue = new ChatWriteQueue(repository, () => statuses.push(queue.status));
    const rejected = (promise: Promise<void>) => promise.then(() => null, (error: Error) => error.message);

    const running = rejected(queue.save(chatWith('a', 1)));
    const waiting = rejected(queue.delete('a'));
    queue.close();
    const heard = statuses.length;

    expect(await running).toBe('The chat was closed');
    expect(await waiting).toBe('The chat was closed');
    expect(await rejected(queue.save(chatWith('b', 1)))).toBe('The chat was closed');
    expect(await rejected(queue.delete('b'))).toBe('The chat was closed');

    // The save the repository was working on fails: nobody looks at it.
    await fail();
    expect(calls).toEqual(['save:a:1']);
    expect(queue.status).toBe('saved');
    expect(queue.failures()).toEqual([]);
    expect(statuses.length).toBe(heard);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
