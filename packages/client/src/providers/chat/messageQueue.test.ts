import { describe, test, expect, mock } from 'bun:test';
import { MessageQueue } from './messageQueue';

function createOptions(sendFn: (message: string) => Promise<void>) {
  return {
    sendFn,
    createNewChat: mock(async () => 'chat-id'),
    setOpen: mock(),
    connected: () => true,
    idle: async () => {},
    closed: () => false,
  };
}

describe('MessageQueue', () => {
  test('processes a later message after an earlier send rejects', async () => {
    const sendFn = mock((message: string) => {
      if (message === 'fails') {
        return Promise.reject(new Error('upload failed'));
      }
      return Promise.resolve();
    });

    const queue = new MessageQueue(createOptions(sendFn));

    await expect(queue.sendMessage('fails')).rejects.toThrow('upload failed');

    await queue.sendMessage('second');

    expect(sendFn).toHaveBeenCalledTimes(2);
    expect(sendFn).toHaveBeenNthCalledWith(1, 'fails', undefined, undefined, undefined, undefined);
    expect(sendFn).toHaveBeenNthCalledWith(2, 'second', undefined, undefined, undefined, undefined);
  });

  test('passes the chat that newChat created to sendFn', async () => {
    const sendFn = mock(async (_message: string) => {});
    const queue = new MessageQueue(createOptions(sendFn));

    await queue.sendMessage('hello', { newChat: true });

    expect(sendFn).toHaveBeenCalledWith('hello', undefined, undefined, undefined, 'chat-id');
  });

  function queueBehindFailingSend() {
    let rejectA: (error: Error) => void = () => {};
    const sendFn = mock((message: string) => {
      if (message === 'A') {
        return new Promise<void>((_resolve, reject) => {
          rejectA = reject;
        });
      }
      return Promise.resolve();
    });
    const queue = new MessageQueue(createOptions(sendFn));
    return { sendFn, queue, rejectA: (error: Error) => rejectA(error) };
  }

  test('does not resolve a queued caller while the message before it is being sent', async () => {
    const { queue } = queueBehindFailingSend();

    let bSettled = false;
    queue.sendMessage('A').catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    queue.sendMessage('B').then(() => { bSettled = true; }, () => { bSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bSettled).toBe(false);
  });

  test('delivers a message queued behind a failing send', async () => {
    const { sendFn, queue, rejectA } = queueBehindFailingSend();

    const sendAPromise = queue.sendMessage('A');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const sendBPromise = queue.sendMessage('B');
    await new Promise((resolve) => setTimeout(resolve, 0));

    rejectA(new Error('upload failed'));
    await expect(sendAPromise).rejects.toThrow('upload failed');
    await sendBPromise;

    expect(sendFn.mock.calls.map((call) => call[0])).toEqual(['A', 'B']);
  });
});
