import { describe, test, expect, spyOn, beforeEach, afterEach } from 'bun:test';
import { ChatStore } from './chatStore';
import { ChatRun } from './chatRun';
import type { Chat, ChatRepository, PersistedMessage } from '../chatRepository/types';
import { defaultStrings } from '../../theme/strings';

/** A repository in memory whose deletes can be held back or made to fail. */
function createRepository() {
  const chats = new Map<string, Chat>();
  let deleteGate: Promise<void> = Promise.resolve();
  const repository: ChatRepository = {
    loadChat: async id => (chats.has(id) ? structuredClone(chats.get(id)!) : null),
    saveChat: async (chat) => { chats.set(chat.id, structuredClone(chat)); },
    deleteChat: async (id) => {
      await deleteGate;
      chats.delete(id);
    },
    listChats: async () => [...chats.values()].map(({ messages: _messages, ...rest }) => rest),
    deleteAll: async () => { chats.clear(); },
  };
  chats.set('first', {
    id: 'first',
    title: 'first question',
    messages: [{ id: 'm0', role: 'user', content: 'first question', createdAt: new Date(0) }],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });
  return { repository, chats, holdDeletes: (gate: Promise<void>) => { deleteGate = gate; } };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const answerOf = (content: string): PersistedMessage => ({ id: `a-${content}`, role: 'assistant', content, createdAt: new Date() });
const contents = (chat: Chat | undefined) => chat?.messages.map(message => message.content);

async function openStore(repository: ChatRepository) {
  const store = new ChatStore(repository, {
    onChange: () => {},
    initialChat: () => 'latest',
  });
  store.start();
  while (store.status === 'initializing') await settle();
  return { store };
}

/** What a run needs of the page: no connection, no tools. */
const page = {
  client: () => null,
  tools: { get: () => undefined, tools: () => [], state: () => null, execute: async () => undefined, settle: async () => {} },
  strings: () => defaultStrings,
  onChange: () => {},
};

function beginRun(store: ChatStore, newChatId?: string, onEnd?: (run: ChatRun) => void) {
  const calls: string[] = [];
  const run = ChatRun.begin(store, {
    onEnd: (ended, reason) => {
      calls.push(reason);
      onEnd?.(ended);
    },
    ...page,
  }, newChatId);
  return { run, calls };
}

describe('ChatRun — a run and the chat it belongs to, without React', () => {
  let errorSpy: ReturnType<typeof spyOn>;
  let warnSpy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  test('a run takes the displayed chat, its history, and saves its message, steps and answer there', async () => {
    const { repository, chats } = createRepository();
    const { store } = await openStore(repository);
    const { run } = beginRun(store);

    expect(run!.chatId).toBe('first');
    expect(run!.history.map(message => message.content)).toEqual(['first question']);
    run!.addUserMessage('more');
    expect(run!.messageAdded).toBe(true);
    run!.markSent('run-1');
    run!.addSteps([
      { id: 's1', role: 'assistant', content: '', createdAt: new Date(), toolCalls: [{ id: 't1', type: 'function', function: { name: 'tool', arguments: '{}' } }] },
      { id: 's2', role: 'tool', content: '{"ok":true}', createdAt: new Date(), toolCallId: 't1' },
    ]);
    run!.save(answerOf('done'));
    // The steps are saved once: a second save adds only what is new.
    run!.save(answerOf('and more'));
    run!.end('finished');
    await settle();

    expect(store.messages.map(message => message.id)).toEqual(['m0', expect.any(String), 's1', 's2', 'a-done', 'a-and more']);
    expect(contents(chats.get('first'))).toEqual(['first question', 'more', '', '{"ok":true}', 'done', 'and more']);
  });

  test('a run ends once, and saves nothing afterwards', async () => {
    const { repository } = createRepository();
    const { store } = await openStore(repository);
    const { run, calls } = beginRun(store);

    run!.end('finished');
    run!.end('finished');
    run!.save(answerOf('too late'));
    expect(calls).toEqual(['finished']);
    expect(run!.endReason).toBe('finished');
    expect(store.messages.map(message => message.content)).toEqual(['first question']);
    // The chat is free for the next run, which is another object.
    const next = beginRun(store).run;
    expect(next).not.toBeNull();
    expect(next).not.toBe(run);
  });

  test('deleting the chat ends its run, and what the run saves as it is stopped is kept for a failed delete', async () => {
    const { repository, chats, holdDeletes } = createRepository();
    const { store } = await openStore(repository);
    const { run, calls } = beginRun(store, undefined, stopped => stopped.save(answerOf('stopped')));
    run!.addUserMessage('more');
    await settle();

    let failDelete: (error: Error) => void = () => {};
    holdDeletes(new Promise<void>((_resolve, reject) => { failDelete = reject; }));
    const deleting = store.deleteChat('first').catch((error: Error) => error.message);
    // Cancelled, then ended at once: the run does not wait for the server.
    expect(calls).toEqual(['closed']);
    expect(run!.endReason).toBe('closed');
    expect(run!.ended).toBe(true);
    expect(run!.signal.aborted).toBe(true);
    expect(store.displayedChatId).not.toBe('first');

    // After it ended, the run saves nothing.
    run!.save(answerOf('too late'));
    failDelete(new Error('delete failed'));
    expect(await deleting).toBe('delete failed');
    await settle();
    // The chat exists again, with what the run saved as it was stopped. It is not displayed.
    expect(store.displayedChatId).not.toBe('first');
    expect(contents(chats.get('first'))).toEqual(['first question', 'more', 'stopped']);
  });

  test('closing the store cancels its run, and nothing of it is saved or shown afterwards', async () => {
    const { repository, chats } = createRepository();
    const { store } = await openStore(repository);
    const { run, calls } = beginRun(store);
    run!.addUserMessage('more');
    await settle();

    store.close();
    expect(calls).toEqual(['closed']);
    expect(run!.endReason).toBe('closed');
    run!.save(answerOf('too late'));
    await settle();
    expect(contents(chats.get('first'))).toEqual(['first question', 'more']);
    // A closed store changes no chat and takes no run. What its callers get is the scope's.
    await store.updateMetadata({ late: true });
    await settle();
    expect(chats.get('first')?.metadata).toBeUndefined();
    expect(ChatRun.begin(store, { onEnd: () => {}, ...page })).toBeNull();
  });

  test('a run accepts the server\'s events only once it was sent, and only those of its own run id', async () => {
    const { repository } = createRepository();
    const { store } = await openStore(repository);
    const { run } = beginRun(store);

    expect(run!.accepts({ type: 'RUN_ERROR' })).toBe(false);
    run!.markSent('run-1');
    // An event that names no run belongs to none.
    expect(run!.accepts({ type: 'TEXT_MESSAGE_CONTENT' })).toBe(false);
    expect(run!.accepts({ type: 'RUN_STARTED', runId: 'run-1' })).toBe(true);
    expect(run!.accepts({ type: 'RUN_FINISHED', runId: 'another' })).toBe(false);
    expect(run!.signal.aborted).toBe(false);
    // A run that lost its chat has ended, and takes nothing more: no tool call, no approval,
    // no text, not the server's word that it stopped.
    store.close();
    expect(run!.endReason).toBe('closed');
    expect(run!.ended).toBe(true);
    expect(run!.signal.aborted).toBe(true);
    expect(run!.accepts({ type: 'TOOL_CALL_END', runId: 'run-1' })).toBe(false);
    expect(run!.accepts({ type: 'RUN_ERROR', runId: 'run-1' })).toBe(false);
    expect(run!.accepts({ type: 'RUN_FINISHED', runId: 'run-1' })).toBe(false);
  });

  test('a run in a new chat shows that chat, and no run starts in a chat that is gone', async () => {
    const { repository } = createRepository();
    const { store } = await openStore(repository);
    const newChatId = await store.createNewChat();
    await store.loadChat('first');
    expect(store.displayedChatId).toBe('first');

    const { run } = beginRun(store, newChatId);
    expect(run!.chatId).toBe(newChatId);
    expect(store.displayedChatId).toBe(newChatId);
    run!.end('finished');

    await store.deleteChat(newChatId);
    expect(beginRun(store, newChatId).run).toBeNull();
  });

  test('what a run shows of its files is gone when it ends, and is not set afterwards', async () => {
    const { repository } = createRepository();
    const { store } = await openStore(repository);
    const { run } = beginRun(store);
    run!.setFileProcessing({ status: 'processing', progress: 40 });
    expect(run!.fileProcessing).toEqual({ status: 'processing', progress: 40 });

    run!.end('aborted');
    expect(run!.fileProcessing).toBeNull();
    run!.setFileProcessing({ status: 'processing', progress: 80 });
    expect(run!.fileProcessing).toBeNull();
  });

  test('what a run has on the page is its own and is over when it ends: its signal is aborted before the host hears of the end', async () => {
    const { repository } = createRepository();
    const { store } = await openStore(repository);
    let seen: { aborted: boolean; approvals: number } | null = null;
    const { run } = beginRun(store, undefined, (ended) => {
      seen = { aborted: ended.signal.aborted, approvals: ended.toolCalls.pendingApprovals.length };
    });
    run!.toolCalls.handleApprovalRequest({ toolCallId: 'tc1', toolCallName: 'tool', toolCallArgs: {} } as never);
    expect(run!.toolCalls.pendingApprovals).toHaveLength(1);

    run!.end('aborted');
    expect(seen!).toEqual({ aborted: true, approvals: 0 });

    // The next run of the chat has its own, with nothing of this one.
    const next = beginRun(store).run!;
    expect(next.toolCalls).not.toBe(run!.toolCalls);
    expect(next.stream).not.toBe(run!.stream);
    expect(next.toolCalls.pendingApprovals).toHaveLength(0);
    next.end('finished');
  });
});
