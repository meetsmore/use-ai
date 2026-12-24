import { describe, test, expect, spyOn, beforeEach, afterEach } from 'bun:test';
import { RepositoryScope, type RepositoryScopeHost } from './repositoryScope';
import type { Chat, ChatRepository } from '../chatRepository/types';
import { Connection } from '../connection/connection';
import type { UseAITransport } from '../../transport/types';
import type { AGUIEvent, UseAIClientMessage } from '../../types';
import { convertToolsToDefinitions, defineTool, executeDefinedTool, type ToolsDefinition } from '../../defineTool';
import type { PageTools } from './runToolCalls';
import { defaultStrings } from '../../theme/strings';
import { isMessageNotAdded, isRunStopped } from '../../utils/sendErrors';
import type { FileUploadConfig } from '../../fileUpload/types';

/** A repository in memory. */
function createRepository(seed: Chat[] = []) {
  const chats = new Map<string, Chat>(seed.map(chat => [chat.id, chat]));
  const repository: ChatRepository = {
    loadChat: async id => (chats.has(id) ? structuredClone(chats.get(id)!) : null),
    saveChat: async (chat) => { chats.set(chat.id, structuredClone(chat)); },
    deleteChat: async (id) => { chats.delete(id); },
    listChats: async () => [...chats.values()].map(({ messages: _messages, ...rest }) => rest),
    deleteAll: async () => { chats.clear(); },
  };
  return { repository, chats };
}

const chatOf = (id: string, ...texts: string[]): Chat => ({
  id,
  title: texts[0],
  messages: texts.map((content, index) => ({
    id: `${id}-${index}`,
    role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
    content,
    createdAt: new Date(index),
  })),
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

const settle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The page a scope is on, without React: a real client over a transport the test plays
 * the server on, and the tools a component would have registered.
 */
function createPage(tools: ToolsDefinition = {}) {
  const sent: UseAIClientMessage[] = [];
  const eventHandlers = new Set<(event: AGUIEvent) => void>();
  const connectionHandlers = new Set<(connected: boolean) => void>();
  const transport = {
    url: 'ws://test',
    connected: true,
    connect: () => {},
    disconnect: () => {},
    send: (message: UseAIClientMessage) => { sent.push(message); },
    onEvent: (handler: (event: AGUIEvent) => void) => {
      eventHandlers.add(handler);
      return () => { eventHandlers.delete(handler); };
    },
    onConnectionChange: (handler: (connected: boolean) => void) => {
      connectionHandlers.add(handler);
      return () => { connectionHandlers.delete(handler); };
    },
  };
  // What a component would have registered: the run calls it, and the client reads it when it sends.
  const pageTools: PageTools = {
    get: name => tools[name],
    tools: () => convertToolsToDefinitions(tools),
    state: () => ({ context: 'page state' }),
    execute: (name, input, ctx) => executeDefinedTool(tools, name, input, ctx),
    settle: async () => {},
  };
  const page = {
    scope: null as RepositoryScope | null,
    opened: [] as boolean[],
    fileUploadConfig: undefined as FileUploadConfig | undefined,
    selectedAgent: null as string | null,
  };
  // As UseAIProvider does: what the connection brings goes to the scope in use.
  const connection = new Connection(transport as UseAITransport, { page: pageTools, runs: () => page.scope });
  connection.start();
  const { client } = connection;
  const host: RepositoryScopeHost = {
    client: () => client,
    tools: pageTools,
    selectedAgent: () => page.selectedAgent,
    strings: () => defaultStrings,
    initialChat: () => 'latest',
    fileUploadConfig: () => page.fileUploadConfig,
    forwardedPropsProvider: () => undefined,
    setOpen: open => { page.opened.push(open); },
  };


  /** Makes the scope of `repository` the one in use, and waits for its first chat. */
  const use = async (repository: ChatRepository) => {
    const scope = new RepositoryScope(repository, host);
    const previous = page.scope;
    page.scope = scope;
    previous?.close();
    scope.start();
    while (scope.state.status === 'initializing') await settle();
    return scope;
  };

  const runAgents = () => sent.filter(message => message.type === 'run_agent').map(message => message.data as { runId: string; threadId: string; messages: Array<{ content: unknown }> });
  const typesSent = () => sent.map(message => message.type);
  /** Plays the server: an event of the latest run that was sent. */
  const emit = async (event: Record<string, unknown>) => {
    const run = runAgents().at(-1)!;
    const full = { timestamp: 0, runId: run.runId, threadId: run.threadId, ...event } as unknown as AGUIEvent;
    for (const handler of [...eventHandlers]) handler(full);
    await settle();
  };
  /** Plays the server answering the latest run with `text`. */
  const answer = async (text: string) => {
    await emit({ type: 'RUN_STARTED' });
    await emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
    await emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: text });
    await emit({ type: 'TEXT_MESSAGE_END', messageId: 'm1' });
    await emit({ type: 'RUN_FINISHED' });
  };
  const disconnect = () => {
    transport.connected = false;
    for (const handler of [...connectionHandlers]) handler(false);
  };
  return { page, host, client, sent, use, runAgents, typesSent, emit, answer, disconnect };
}

const texts = (scope: RepositoryScope) => scope.state.messages.map(message => message.content);
const rejection = (promise: Promise<unknown>) => promise.then(() => { throw new Error('did not reject'); }, (error: unknown) => error as Error);

describe('RepositoryScope — everything of one repository, without React', () => {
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

  test('sends a message to the displayed chat and saves the answer there', async () => {
    const { repository, chats } = createRepository([chatOf('first', 'first question', 'first answer')]);
    const { use, runAgents, emit, answer } = createPage();
    const scope = await use(repository);
    expect(scope.state).toMatchObject({ status: 'ready', displayedChatId: 'first', acceptsMessages: true, runInFlight: false });

    await scope.send('second question');
    expect(scope.state).toMatchObject({ runInFlight: true, runInDisplayedChat: true });
    expect(texts(scope)).toEqual(['first question', 'first answer', 'second question']);
    // U3: the history of the run is the chat's messages when it started.
    expect(runAgents()[0].threadId).toBe('first');
    expect(runAgents()[0].messages.map(message => message.content)).toEqual(['first question', 'first answer', 'second question']);

    await emit({ type: 'RUN_STARTED' });
    await emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
    await emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'second ' });
    expect(scope.state.streamingParts).toEqual([{ kind: 'text', text: 'second ', messageId: 'm1' }]);
    expect(scope.state.streamingMessageId).not.toBeNull();

    await answer('second answer');
    expect(scope.state).toMatchObject({ runInFlight: false, streamingParts: [], streamingMessageId: null });
    expect(texts(scope)).toEqual(['first question', 'first answer', 'second question', 'second answer']);
    await settle();
    expect(chats.get('first')!.messages.map(message => message.content)).toEqual(['first question', 'first answer', 'second question', 'second answer']);
  });

  test('state is the same object until something shown changes, and listeners hear of each change', async () => {
    const { repository } = createRepository([chatOf('first', 'q', 'a')]);
    const { use, answer } = createPage();
    const scope = await use(repository);

    const before = scope.state;
    expect(scope.state).toBe(before);
    let heard = 0;
    const stop = scope.subscribe(() => { heard++; });

    await scope.send('again');
    expect(scope.state).not.toBe(before);
    expect(heard).toBeGreaterThan(0);

    stop();
    const heardBefore = heard;
    await answer('ok');
    expect(heard).toBe(heardBefore);
  });

  test('an answer is saved with the trace id of its run, and with none when the run is not traced', async () => {
    const { repository } = createRepository();
    const { use, emit, answer } = createPage();
    const scope = await use(repository);

    await scope.send('traced');
    await emit({ type: 'RUN_STARTED' });
    await emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
    await emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'one' });
    await emit({ type: 'TEXT_MESSAGE_END', messageId: 'm1' });
    await emit({ type: 'RUN_FINISHED', traceId: 'trace-1' });

    // The run id is not a trace id: feedback on this answer would name no trace.
    await scope.send('not traced');
    await answer('two');

    expect(scope.state.messages.map(message => message.traceId)).toEqual([undefined, 'trace-1', undefined, undefined]);
  });

  test('what a run shows is gone when it ends, and an event that comes without a run changes nothing', async () => {
    const { repository } = createRepository();
    const { use, emit } = createPage();
    const scope = await use(repository);
    const empty = scope.state.streamingParts;

    await scope.send('question');
    await emit({ type: 'RUN_STARTED' });
    await emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
    await emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'partial' });
    expect(scope.state.streamingParts).toMatchObject([{ kind: 'text', text: 'partial' }]);
    expect(scope.state.streamingMessageId).toEqual(expect.any(String));

    await emit({ type: 'TEXT_MESSAGE_END', messageId: 'm1' });
    await emit({ type: 'RUN_FINISHED' });
    // The same empty values as before the run: nothing was cleared, the run is gone.
    expect(scope.state.streamingParts).toBe(empty);
    expect(scope.state.streamingMessageId).toBeNull();
    expect(scope.state.executingTool).toBeNull();
    expect(scope.state.pendingApprovals).toHaveLength(0);

    // The server says more of the run that ended: it is about nothing.
    const state = scope.state;
    await emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' late' });
    await emit({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'tool' });
    expect(scope.state).toBe(state);
  });

  test('U1, U9: a message sent during a run waits for it to end, then goes out', async () => {
    const { repository } = createRepository();
    const { use, runAgents, answer } = createPage();
    const scope = await use(repository);

    await scope.send('one');
    let secondSent = false;
    const second = scope.send('two').then(() => { secondSent = true; });
    await settle();
    expect(runAgents()).toHaveLength(1);
    expect(secondSent).toBe(false);

    await answer('first answer');
    await second;
    expect(runAgents()).toHaveLength(2);
    expect(texts(scope)).toEqual(['one', 'first answer', 'two']);
  });

  test('U6: the user\'s stop ends the run at once, keeps what it answered, and tells the server', async () => {
    const { repository } = createRepository();
    const { use, typesSent, emit, answer, runAgents } = createPage();
    const scope = await use(repository);

    await scope.send('question');
    await emit({ type: 'RUN_STARTED' });
    await emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
    await emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'partial' });

    scope.stopRun();
    expect(scope.state).toMatchObject({ runInFlight: false, streamingParts: [] });
    expect(texts(scope)).toEqual(['question', 'partial', defaultStrings.notices.aborted]);
    expect(typesSent().at(-1)).toBe('abort_run');
    // No feedback on a stopped run: the server would drop it.
    expect(scope.state.messages.map(message => message.traceId)).toEqual([undefined, undefined, undefined]);

    // U5: what the server still says about that run changes nothing.
    await emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' and more' });
    await emit({ type: 'RUN_FINISHED' });
    expect(texts(scope)).toEqual(['question', 'partial', defaultStrings.notices.aborted]);

    // The next message goes out without waiting for the server.
    await scope.send('next');
    expect(runAgents()).toHaveLength(2);
    await answer('done');
    expect(texts(scope).slice(-2)).toEqual(['next', 'done']);
  });

  test('the file progress is the run\'s: a run that ended shows none, and its late return clears none of the next run', async () => {
    const { repository } = createRepository([chatOf('first', 'q', 'a')]);
    const { page, use } = createPage();
    const finish: Array<(results: string[]) => void> = [];
    page.fileUploadConfig = {
      transformers: { 'application/pdf': { transform: () => new Promise<string[]>((resolve) => { finish.push(resolve); }) } },
    };
    const scope = await use(repository);
    const pdf = (name: string) => new File([name], name, { type: 'application/pdf', lastModified: 0 });

    const first = rejection(scope.send('read this', [{ id: 'f1', file: pdf('one.pdf') }]));
    await settle();
    expect(scope.state.fileProcessing).toEqual({ status: 'processing' });

    scope.stopRun();
    expect(scope.state.fileProcessing).toBeNull();

    const second = scope.send('and this', [{ id: 'f2', file: pdf('two.pdf') }]);
    second.catch(() => {});
    await settle();
    expect(scope.state.fileProcessing).toEqual({ status: 'processing' });

    // The transformer of the run that was stopped returns now.
    finish[0](['one']);
    await first;
    await settle();
    expect(scope.state.fileProcessing).toEqual({ status: 'processing' });

    finish[1](['two']);
    await second;
    expect(scope.state.fileProcessing).toBeNull();
    scope.stopRun();
  });

  test('a stop before the run went out rejects its send as stopped and not added', async () => {
    const { repository } = createRepository();
    const { page, use, runAgents } = createPage();
    let finishUpload: (url: string) => void = () => {};
    page.fileUploadConfig = {
      backend: { prepareForSend: () => new Promise<string>((resolve) => { finishUpload = resolve; }) },
    };
    const scope = await use(repository);

    const sending = rejection(scope.send('with a file', [{ id: 'f1', file: new File(['x'], 'photo.png', { type: 'image/png' }) }]));
    await settle(10);
    expect(scope.state.runInFlight).toBe(true);

    scope.stopRun();
    expect(scope.state.runInFlight).toBe(false);

    // Giving the run up ends the run, not the upload: the send goes on when it returns.
    finishUpload('https://files.test/photo.png');
    const error = await sending;
    expect(isRunStopped(error)).toBe(true);
    expect(isMessageNotAdded(error)).toBe(true);
    expect(runAgents()).toHaveLength(0);
    expect(texts(scope)).toEqual([]);
    expect(scope.state.fileProcessing).toBeNull();
  });

  test('U7: a lost connection ends the run with an error under the message', async () => {
    const { repository } = createRepository();
    const { use, emit, disconnect } = createPage();
    const scope = await use(repository);

    await scope.send('question');
    await emit({ type: 'RUN_STARTED' });
    disconnect();

    expect(scope.state.runInFlight).toBe(false);
    expect(scope.state.messages.at(-1)).toMatchObject({ content: defaultStrings.errors.CONNECTION_LOST, displayMode: 'error' });
    const error = await rejection(scope.send('while disconnected'));
    expect(isMessageNotAdded(error)).toBe(true);
  });

  test('a message is rejected as not added while no chat is open', async () => {
    const { repository } = createRepository();
    let release: (chats: []) => void = () => {};
    repository.listChats = () => new Promise<[]>((resolve) => { release = resolve; });
    const { host } = createPage();
    const scope = new RepositoryScope(repository, host);
    scope.start();
    expect(scope.state.status).toBe('initializing');

    const error = await rejection(scope.send('too early'));
    expect(error.message).toBe('No chat is open');
    expect(isMessageNotAdded(error)).toBe(true);
    release([]);
  });

  describe('closing: the repository was replaced', () => {
    test('R1, U6: the run in flight is stopped, nothing more is shown or saved, and the server is told', async () => {
      const { repository, chats } = createRepository([chatOf('first', 'q', 'a')]);
      const other = createRepository([chatOf('other', 'other q', 'other a')]);
      const { use, typesSent, emit } = createPage();
      const scope = await use(repository);

      await scope.send('in flight');
      await emit({ type: 'RUN_STARTED' });
      await settle();
      let heard = 0;
      scope.subscribe(() => { heard++; });

      const next = await use(other.repository);
      expect(scope.closed).toBe(true);
      expect(typesSent()).toContain('abort_run');
      expect(heard).toBe(0);
      expect(next.state).toMatchObject({ displayedChatId: 'other', runInFlight: false, streamingParts: [], pendingApprovals: [] });

      // What the server still sends for the run that was stopped reaches no scope.
      await emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
      await emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'late' });
      await emit({ type: 'RUN_FINISHED' });
      expect(texts(next)).toEqual(['other q', 'other a']);
      expect(next.state.streamingParts).toEqual([]);
      await settle();
      // The save the repository was working on is left to finish. Nothing is added after it.
      expect(chats.get('first')!.messages.map(message => message.content)).toEqual(['q', 'a', 'in flight']);
      expect(other.chats.get('other')!.messages).toHaveLength(2);
    });

    test('what a file transformer returns late for the closed scope is not used by the next one', async () => {
      const { repository } = createRepository([chatOf('first', 'q', 'a')]);
      const other = createRepository([chatOf('other', 'other q', 'other a')]);
      const { page, use, runAgents } = createPage();
      const file = new File(['scan'], 'scan.pdf', { type: 'application/pdf', lastModified: 0 });
      const transformed = () => JSON.stringify(runAgents().at(-1)?.messages.at(-1)?.content);

      let finishFirst: (results: string[]) => void = () => {};
      page.fileUploadConfig = {
        transformers: { 'application/pdf': { transform: () => new Promise<string[]>((resolve) => { finishFirst = resolve; }) } },
      };
      const scope = await use(repository);
      const sentToFirst = rejection(scope.send('read this', [{ id: 'f1', file }]));
      await settle();

      let calls = 0;
      page.fileUploadConfig = {
        transformers: { 'application/pdf': { transform: async () => { calls++; return ['of the second repository']; } } },
      };
      const next = await use(other.repository);
      finishFirst(['of the first repository']);
      expect((await sentToFirst).message).toBe('The chat was closed');

      await next.send('read this', [{ id: 'f2', file }]);
      expect(calls).toBe(1);
      expect(transformed()).toContain('of the second repository');
      expect(transformed()).not.toContain('of the first repository');

      // The same file again, in the same scope: the transformer is not asked again.
      next.stopRun();
      await next.send('again', [{ id: 'f3', file }]);
      expect(calls).toBe(1);
    });

    test('R1: the functions of a closed scope reject, and those that return nothing do nothing', async () => {
      const { repository, chats } = createRepository([chatOf('first', 'q', 'a')]);
      const { use, runAgents } = createPage();
      const scope = await use(repository);
      await use(createRepository().repository);

      // Every function that was handed out goes through one gate.
      const { functions } = scope;
      for (const send of [() => functions.send('late'), () => functions.sendMessage('late')]) {
        const error = await rejection(send());
        expect(error.message).toBe('The chat was closed');
        expect(isMessageNotAdded(error)).toBe(true);
      }
      const rejected = [
        () => functions.createNewChat(),
        () => functions.loadChat('first'),
        () => functions.deleteChat('first'),
        () => functions.listChats(),
        () => functions.getCurrentChat(),
        () => functions.clearCurrentChat(),
        () => functions.updateMetadata({ a: 1 }),
        () => functions.transformFiles([], { transform: async () => [] }, { chat: null }),
      ];
      for (const call of rejected) {
        const error = await rejection(call());
        expect(error.message).toBe('The chat was closed');
        expect(isMessageNotAdded(error)).toBe(false);
      }
      functions.setMessageFeedback('first-1', 'upvote');
      functions.retrySave();
      functions.retryInitialization();
      // The gate has every function: one that is added is covered without a check of its own.
      expect(Object.keys(functions).sort()).toEqual([
        'clearCurrentChat', 'createNewChat', 'deleteChat', 'getCurrentChat', 'listChats', 'loadChat',
        'retryInitialization', 'retrySave', 'send', 'sendMessage', 'setMessageFeedback', 'transformFiles', 'updateMetadata',
      ]);
      scope.stopRun();
      await settle();

      expect(runAgents()).toHaveLength(0);
      expect(chats.get('first')).toEqual(chatOf('first', 'q', 'a'));
    });

    test('R1: what the repository returns after the scope closed is not handed to the caller', async () => {
      const { repository } = createRepository([chatOf('first', 'q', 'a')]);
      const { page, use } = createPage();
      const scope = await use(repository);

      let answerList: () => void = () => {};
      const listChats = repository.listChats.bind(repository);
      repository.listChats = async (options) => {
        await new Promise<void>((resolve) => { answerList = resolve; });
        return listChats(options);
      };
      let finishTransform: (results: string[]) => void = () => {};
      const transformer = { transform: () => new Promise<string[]>((resolve) => { finishTransform = resolve; }) };
      const file = new File(['scan'], 'scan.pdf', { type: 'application/pdf', lastModified: 0 });

      const listed = rejection(scope.functions.listChats());
      const transformed = rejection(scope.functions.transformFiles([file], transformer, { chat: null }));
      await settle();
      page.scope = null;
      scope.close();
      answerList();
      finishTransform(['text']);

      expect((await listed).message).toBe('The chat was closed');
      expect((await transformed).message).toBe('The chat was closed');
    });

    test('R1: a send that was waiting for the run of the closed scope is rejected as not added', async () => {
      const { repository } = createRepository();
      const other = createRepository([chatOf('other', 'other q', 'other a')]);
      const { use, runAgents } = createPage();
      const scope = await use(repository);

      await scope.send('one');
      const waiting = rejection(scope.send('two'));
      const queued = rejection(scope.sendMessage('three'));
      await settle();
      const next = await use(other.repository);

      expect(isMessageNotAdded(await waiting)).toBe(true);
      expect(isMessageNotAdded(await queued)).toBe(true);
      expect(runAgents()).toHaveLength(1);
      expect(texts(next)).toEqual(['other q', 'other a']);
    });
  });

  describe('programmatic messages', () => {
    test('go out one at a time, each after the run before it', async () => {
      const { repository } = createRepository();
      const { page, use, runAgents, answer } = createPage();
      const scope = await use(repository);

      const first = scope.sendMessage('one');
      const second = scope.sendMessage('two', { openChat: false });
      await first;
      expect(runAgents()).toHaveLength(1);
      expect(page.opened).toEqual([true]);

      await answer('first answer');
      await second;
      expect(runAgents()).toHaveLength(2);
      expect(page.opened).toEqual([true]);
      expect(texts(scope)).toEqual(['one', 'first answer', 'two']);
    });

    test('newChat sends to a chat of its own, which is displayed', async () => {
      const { repository } = createRepository([chatOf('first', 'q', 'a')]);
      const { use, runAgents } = createPage();
      const scope = await use(repository);

      await scope.sendMessage('fresh', { newChat: true, metadata: { kind: 'report' } });
      expect(scope.state.displayedChatId).not.toBe('first');
      expect(runAgents()[0].threadId).toBe(scope.state.displayedChatId!);
      expect(texts(scope)).toEqual(['fresh']);
      expect((await scope.getCurrentChat())!.metadata).toEqual({ kind: 'report' });
    });
  });

  describe('approvals', () => {
    let deleted = 0;
    const tools = {
      deleteItem: defineTool('Delete the item', () => { deleted++; return { ok: true }; }, { annotations: { destructiveHint: true } }),
    };
    beforeEach(() => { deleted = 0; });

    async function askForApproval() {
      const { repository } = createRepository([chatOf('first', 'q', 'a')]);
      const page = createPage(tools);
      const scope = await page.use(repository);
      await scope.send('delete it');
      await page.emit({ type: 'RUN_STARTED' });
      await page.emit({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'deleteItem' });
      await page.emit({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{}' });
      await page.emit({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
      await page.emit({ type: 'TOOL_APPROVAL_REQUEST', toolCallId: 'tc1', toolCallName: 'deleteItem', toolCallArgs: {} });
      expect(scope.state.pendingApprovals.map(approval => approval.toolCallId)).toEqual(['tc1']);
      expect(scope.state.streamingParts).toMatchObject([{ kind: 'tool_call', toolCallId: 'tc1', status: 'awaiting-approval' }]);
      return { scope, ...page };
    }
    const approvalResponses = (sent: UseAIClientMessage[]) => sent.filter(message => message.type === 'tool_approval_response').map(message => message.data);

    test('an approved call runs the tool and sends its result with the state of the page', async () => {
      const { scope, sent } = await askForApproval();

      await scope.approveAll();
      expect(deleted).toBe(1);
      expect(scope.state.pendingApprovals).toEqual([]);
      expect(approvalResponses(sent)).toMatchObject([{ toolCallId: 'tc1', approved: true }]);
      expect(sent.at(-1)).toMatchObject({ type: 'tool_result', data: { toolCallId: 'tc1', content: '{"ok":true}', forwardedProps: { state: { context: 'page state' } } } });
    });

    test('are rejected when another chat is displayed', async () => {
      const { scope, sent } = await askForApproval();

      await scope.createNewChat();
      await settle();
      expect(scope.state.pendingApprovals).toEqual([]);
      expect(approvalResponses(sent)).toMatchObject([{ toolCallId: 'tc1', approved: false, reason: 'The user switched to another chat' }]);
      expect(deleted).toBe(0);
      // The run goes on in its chat.
      expect(scope.state).toMatchObject({ runInFlight: true, runInDisplayedChat: false });
    });

    test('U6: are gone with the run, unanswered, when its chat is deleted', async () => {
      const { scope, sent, typesSent } = await askForApproval();

      void scope.deleteChat('first');
      await settle();
      expect(scope.state).toMatchObject({ pendingApprovals: [], runInFlight: false });
      expect(approvalResponses(sent)).toEqual([]);
      expect(typesSent().at(-1)).toBe('abort_run');

      await scope.approveAll();
      expect(deleted).toBe(0);
    });

    test('U6: are gone when the user stops the run', async () => {
      const { scope, sent } = await askForApproval();

      scope.stopRun();
      expect(scope.state.pendingApprovals).toEqual([]);
      await scope.approveAll();
      expect(deleted).toBe(0);
      expect(approvalResponses(sent)).toEqual([]);
    });
  });
});
