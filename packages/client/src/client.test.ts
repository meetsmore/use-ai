import { describe, test, expect, beforeEach, afterEach, spyOn, mock } from 'bun:test';
import type { ToolDefinition, UseAIClientMessage } from './types';
import { installSocketIOMock } from '../test/socketIOMock';
import { FakeWebSocket, FakeWebSocketConstructor, waitUntil } from '../test/fakeWebSocket';

/**
 * The UseAIClient suite, run over every bundled transport.
 *
 * Each harness drives its transport at that transport's own wire level, so the
 * two are held to one behaviour. Wiring specific to a single transport is tested
 * next to it, in transport/*.test.ts.
 */

const sio = installSocketIOMock();

// Imported after the module mock so SocketIOTransport picks it up.
const { UseAIClient } = await import('./client');
const { SocketIOTransport } = await import('./transport/SocketIOTransport');
const { WebSocketTransport } = await import('./transport/WebSocketTransport');

type Client = InstanceType<typeof UseAIClient>;

/** Controls over the wire beneath a connected client. */
interface Harness {
  client: Client;
  /**
   * Simulates the connection being accepted. After a drop, waits for the
   * transport's own reconnection first, so the two transports read the same
   * in a test even though only one of them owns its retry loop.
   */
  open(): Promise<void>;
  /** Simulates the connection dropping. */
  close(reason: string): void;
  /** Simulates a named payload arriving from the server. */
  deliver(name: 'event' | 'agents' | 'config', data: unknown): void;
  /** Messages the client has sent upstream, oldest first. */
  sent(): UseAIClientMessage[];
}

/** The client tools and the state of the page the clients under test are on. A test sets them. */
const page = {
  definitions: [] as ToolDefinition[],
  context: null as unknown,
  tools: () => page.definitions,
  state: () => page.context,
};

const HARNESSES: Array<[string, () => Harness]> = [
  [
    'SocketIOTransport',
    () => {
      const client = new UseAIClient(new SocketIOTransport('http://localhost:8081'), page);
      client.connect();
      const socket = sio.socket;

      return {
        client,
        async open() {
          socket.connected = true;
          sio.fire('connect');
        },
        close(reason: string) {
          socket.connected = false;
          sio.fire('disconnect', reason);
        },
        deliver(name, data) {
          sio.fire(name, data);
        },
        sent() {
          const emit = socket.emit as unknown as { mock: { calls: unknown[][] } };
          return emit.mock.calls
            .filter(call => call[0] === 'message')
            .map(call => call[1] as UseAIClientMessage);
        },
      };
    },
  ],
  [
    'WebSocketTransport',
    () => {
      FakeWebSocket.reset();
      const client = new UseAIClient(
        new WebSocketTransport('wss://localhost:8081', {
          reconnectionDelay: 1,
          reconnectionDelayMax: 1,
          WebSocket: FakeWebSocketConstructor,
        }),
        page,
      );
      client.connect();
      // partysocket opens the socket asynchronously, and opens a fresh one after a drop.
      const liveSocket = async () => {
        await waitUntil(() => FakeWebSocket.latest !== undefined && FakeWebSocket.latest.readyState < 2);
        return FakeWebSocket.latest!;
      };
      const sent: string[] = [];

      return {
        client,
        async open() {
          const socket = await liveSocket();
          socket.sent = sent;
          socket.serverOpen();
        },
        close(reason: string) {
          // The reason a plain WebSocket reports comes from the close frame, not
          // from the caller; the client only logs it.
          void reason;
          FakeWebSocket.latest?.serverClose();
        },
        deliver(name, data) {
          const frame = name === 'event' ? data : { type: 'CUSTOM', name, value: data };
          FakeWebSocket.latest?.serverSend(JSON.stringify(frame));
        },
        sent() {
          return sent.map(frame => JSON.parse(frame) as UseAIClientMessage);
        },
      };
    },
  ],
];

describe.each(HARNESSES)('UseAIClient over %s', (_name, createHarness) => {
  let consoleLogSpy: ReturnType<typeof spyOn>;
  let consoleWarnSpy: ReturnType<typeof spyOn>;
  let harness: Harness;
  let client: Client;

  /** The last message the client sent upstream. */
  const lastSent = () => {
    const all = harness.sent();
    return all[all.length - 1];
  };
  // Like the server: every event of a run carries the id of the run that was sent.
  const emitEvent = (event: Record<string, unknown>) => harness.deliver('event', client.currentRunId ? { ...event, runId: client.currentRunId } : event);

  beforeEach(() => {
    consoleLogSpy = spyOn(console, 'log').mockImplementation(() => {});
    consoleWarnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    // Never reconnects during a test: the harness owns connection lifecycle.
    harness = createHarness();
    client = harness.client;
    page.definitions = [];
    page.context = null;
  });

  afterEach(() => {
    client.disconnect();
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
  });

  describe('connection state', () => {
    test('notifies connected state on successful connection', async () => {
      const stateChanges: boolean[] = [];
      client.onConnectionStateChange(connected => stateChanges.push(connected));

      await harness.open();

      // Changes only: the state before the connection is not reported
      expect(stateChanges).toEqual([true]);
    });

    test('notifies disconnected state on disconnect', async () => {
      const stateChanges: boolean[] = [];
      client.onConnectionStateChange(connected => stateChanges.push(connected));

      await harness.open();
      harness.close('transport close');

      expect(stateChanges).toEqual([true, false]);
    });

    test('reconnects after disconnect', async () => {
      const stateChanges: boolean[] = [];
      client.onConnectionStateChange(connected => stateChanges.push(connected));

      await harness.open();
      harness.close('transport close');
      await harness.open();

      // true (connect) -> false (disconnect) -> true (reconnect)
      expect(stateChanges).toEqual([true, false, true]);
    });

    test('handles multiple disconnect/reconnect cycles', async () => {
      const stateChanges: boolean[] = [];
      client.onConnectionStateChange(connected => stateChanges.push(connected));

      await harness.open();
      harness.close('ping timeout');
      await harness.open();
      harness.close('transport error');
      await harness.open();

      expect(stateChanges).toEqual([true, false, true, false, true]);
    });
  });

  describe('onConnectionStateChange()', () => {
    test('a handler hears changes only, not the state it was added in', async () => {
      const stateChanges: boolean[] = [];

      await harness.open();
      client.onConnectionStateChange(connected => stateChanges.push(connected));

      expect(stateChanges).toEqual([]);
      expect(client.isConnected()).toBe(true);
      harness.close('transport close');
      expect(stateChanges).toEqual([false]);
    });

    test('unsubscribe stops notifications', async () => {
      const stateChanges: boolean[] = [];
      const unsubscribe = client.onConnectionStateChange(connected => stateChanges.push(connected));

      await harness.open();
      unsubscribe();
      harness.close('transport close');

      // Only connect (true), no disconnect notification
      expect(stateChanges).toEqual([true]);
    });

    test('supports multiple subscribers', async () => {
      const stateChanges1: boolean[] = [];
      const stateChanges2: boolean[] = [];
      client.onConnectionStateChange(connected => stateChanges1.push(connected));
      client.onConnectionStateChange(connected => stateChanges2.push(connected));

      await harness.open();

      expect(stateChanges1).toEqual([true]);
      expect(stateChanges2).toEqual([true]);
    });
  });

  describe('isConnected()', () => {
    test('returns false before the connection is accepted', () => {
      expect(client.isConnected()).toBe(false);
    });

    test('returns true when connected', async () => {
      await harness.open();
      expect(client.isConnected()).toBe(true);
    });

    test('returns false after disconnect', async () => {
      await harness.open();
      harness.close('transport close');
      expect(client.isConnected()).toBe(false);
    });
  });

  describe('server payloads', () => {
    test('the agents and the config of the server go to the onServerInfo handlers, and to no onEvent handler', async () => {
      const received: unknown[] = [];
      const events: unknown[] = [];
      client.onServerInfo(info => received.push(info));
      client.onEvent('test', event => events.push(event));

      await harness.open();
      harness.deliver('agents', {
        agents: [{ id: 'claude', name: 'Claude' }],
        defaultAgent: 'claude',
      });
      harness.deliver('config', { langfuseEnabled: true });
      harness.deliver('config', {});

      expect(received).toEqual([
        { agents: [{ id: 'claude', name: 'Claude' }], defaultAgent: 'claude' },
        { langfuseEnabled: true },
        { langfuseEnabled: false },
      ]);
      expect(events).toEqual([]);
    });

    test('submitFeedback sends feedback', async () => {
      await harness.open();

      client.submitFeedback('msg-1', 'trace-1', 'upvote');

      expect(lastSent()).toEqual({
        type: 'message_feedback',
        data: { messageId: 'msg-1', traceId: 'trace-1', feedback: 'upvote' },
      });
    });

    test('submitFeedback is a no-op while disconnected', () => {
      client.submitFeedback('msg-1', 'trace-1', 'upvote');

      expect(harness.sent()).toEqual([]);
      expect(consoleWarnSpy).toHaveBeenCalledWith('[UseAI] Cannot submit feedback: not connected');
    });
  });

  describe('sendToolApprovalResponse()', () => {
    test('sends modifiedArgs with an approval', async () => {
      await harness.open();

      client.sendToolApprovalResponse('tc-1', true, undefined, { title: 'Edited' });

      expect(lastSent()).toEqual({
        type: 'tool_approval_response',
        data: { toolCallId: 'tc-1', approved: true, modifiedArgs: { title: 'Edited' } },
      });
    });

    test('sends no modifiedArgs when none are given', async () => {
      await harness.open();

      client.sendToolApprovalResponse('tc-1', true);

      const message = lastSent();
      expect(message.type).toBe('tool_approval_response');
      expect(message.data).not.toHaveProperty('modifiedArgs');
    });
  });

  describe('sendPrompt()', async () => {
    test('sends message without forwardedProps when not provided', async () => {
      await harness.open();

      await client.sendPrompt('Hello');

      const message = lastSent();
      expect(message.type).toBe('run_agent');
      expect((message.data as { forwardedProps: unknown }).forwardedProps).toEqual({});
    });

    test('sends message with forwardedProps when provided', async () => {
      await harness.open();

      await client.sendPrompt('Hello', undefined, {
        mcpHeaders: {
          'https://api.example.com': { headers: { Authorization: 'Bearer token' } },
        },
        telemetryMetadata: { userId: 'user-123', evaluationId: 'eval-456' },
      });

      const message = lastSent();
      expect(message.type).toBe('run_agent');
      expect((message.data as { forwardedProps: unknown }).forwardedProps).toEqual({
        mcpHeaders: {
          'https://api.example.com': { headers: { Authorization: 'Bearer token' } },
        },
        telemetryMetadata: { userId: 'user-123', evaluationId: 'eval-456' },
      });
    });

    test('merges forwardedProps with the agent of the run', async () => {
      await harness.open();

      await client.sendPrompt('Hello', undefined, {
        telemetryMetadata: { userId: 'user-123' },
      }, { threadId: 'thread-1', messages: [], agent: 'claude-opus' });

      const message = lastSent();
      expect(message.type).toBe('run_agent');
      expect((message.data as { forwardedProps: unknown }).forwardedProps).toEqual({
        agent: 'claude-opus',
        telemetryMetadata: { userId: 'user-123' },
      });
    });
  });

  describe('the tools and the state of the page', () => {
    const tool = (description: string) => ({
      name: 'addTodo',
      description,
      parameters: { type: 'object' as const, properties: {} },
    });

    test('a run goes out with what the page has when it is sent', async () => {
      await harness.open();
      page.definitions = [tool('Add a todo')];
      page.context = { context: 'no todos' };
      await client.sendPrompt('Hello');
      expect(lastSent().data).toMatchObject({ tools: [{ name: 'addTodo', description: 'Add a todo' }], state: { context: 'no todos' } });

      // Same name, another description: nothing has to be told to the client.
      page.definitions = [tool('Add a todo to the shopping list')];
      page.context = { context: 'one todo' };
      await client.sendPrompt('Again');
      expect(lastSent().data).toMatchObject({ tools: [{ name: 'addTodo', description: 'Add a todo to the shopping list' }], state: { context: 'one todo' } });
    });

    test('a tool result goes out with what the page has by then', async () => {
      await harness.open();
      page.definitions = [tool('Add a todo')];
      await client.sendPrompt('Hello');

      page.definitions = [tool('Add another todo')];
      page.context = { context: 'one todo' };
      client.sendToolResponse('toolu_1', { ok: true });

      expect(lastSent()).toMatchObject({
        type: 'tool_result',
        data: { forwardedProps: { tools: [{ description: 'Add another todo' }], state: { context: 'one todo' } } },
      });
    });
  });

  describe('getRunTool()', () => {
    const tool = (name: string, destructive = false) => ({
      name,
      description: name,
      parameters: { type: 'object' as const, properties: {} },
      ...(destructive ? { annotations: { destructiveHint: true } } : {}),
    });

    test('finds the tools sent with the run', async () => {
      await harness.open();
      page.definitions = [tool('addTodo', true)];

      await client.sendPrompt('Hello');

      expect(client.getRunTool('addTodo')?.annotations?.destructiveHint).toBe(true);
      // Server and MCP tools are never sent by the client.
      expect(client.getRunTool('mcp_search')).toBeUndefined();
    });

    test('keeps a tool removed during the run, and adds tools sent with a tool result', async () => {
      await harness.open();
      page.definitions = [tool('addTodo')];
      await client.sendPrompt('Hello');

      // The component that owned addTodo unmounts, another one mounts.
      page.definitions = [tool('editRow')];
      client.sendToolResponse('toolu_1', { ok: true });

      expect(client.getRunTool('addTodo')).toBeDefined();
      expect(client.getRunTool('editRow')).toBeDefined();
    });

    test('forgets the tools of the previous run', async () => {
      await harness.open();
      page.definitions = [tool('addTodo')];
      await client.sendPrompt('Hello');

      page.definitions = [tool('editRow')];
      await client.sendPrompt('Again');

      expect(client.getRunTool('addTodo')).toBeUndefined();
      expect(client.getRunTool('editRow')).toBeDefined();
    });
  });

  describe('onToolResult()', () => {
    let consoleErrorSpy: ReturnType<typeof spyOn>;
    beforeEach(() => {
      consoleErrorSpy = spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      consoleErrorSpy.mockRestore();
    });

    test('a throwing handler stops neither the other handlers nor sending the result', async () => {
      await harness.open();
      const second = mock(() => {});
      client.onToolResult(() => { throw new Error('handler failed'); });
      client.onToolResult(second);

      client.sendToolResponse('toolu_1', { ok: true });

      expect(second).toHaveBeenCalledWith('toolu_1', '{"ok":true}');
      expect(lastSent()).toMatchObject({ type: 'tool_result', data: { toolCallId: 'toolu_1' } });
      expect(consoleErrorSpy).toHaveBeenCalledWith('[UseAI] onToolResult handler threw:', expect.any(Error));
    });

    // JSON.stringify(undefined) is undefined, which a saved chat cannot read back.
    test('records a tool that returns nothing as null', async () => {
      await harness.open();
      const handler = mock(() => {});
      client.onToolResult(handler);

      client.sendToolResponse('toolu_1', undefined);

      expect(handler).toHaveBeenCalledWith('toolu_1', 'null');
      expect(lastSent()).toMatchObject({ type: 'tool_result', data: { content: 'null' } });
    });
  });

  describe('message ordering after tool call turn', async () => {
    function simulateToolCallTurn() {
      // Simulate sending a user message
      client.sendPrompt('Add a todo: buy groceries');

      // Simulate server events for a tool call turn
      emitEvent({ type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' });
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'toolu_123', toolCallName: 'addTodo' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'toolu_123', delta: '{"text":"buy groceries"}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'toolu_123' });

      // Client executes tool and sends result
      client.sendToolResponse('toolu_123', { success: true, message: 'Todo added' });

      // Server emits STEP_FINISHED after the tool-call step (the real AISDKAgent
      // emits one per step), which flushes assistant(toolCalls) + tool_result.
      emitEvent({ type: 'STEP_FINISHED' });

      // Server sends final text response
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'msg-1' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: "I've added the todo!" });
      emitEvent({ type: 'TEXT_MESSAGE_END', messageId: 'msg-1' });

      emitEvent({ type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' });
    }

    test('messages are in correct API order: user → assistant(toolCalls) → tool → assistant(text)', async () => {
      await harness.open();

      simulateToolCallTurn();

      const messages = client.runMessages;

      // Should have 4 messages in correct API order
      expect(messages).toHaveLength(4);

      const [user, assistantToolCall, toolResult, assistantText] = messages;

      expect(user.role).toBe('user');

      expect(assistantToolCall.role).toBe('assistant');
      expect((assistantToolCall as Record<string, unknown>).toolCalls).toBeDefined();
      expect(assistantToolCall.content).toBe('');

      expect(toolResult.role).toBe('tool');
      expect((toolResult as Record<string, unknown>).toolCallId).toBe('toolu_123');

      expect(assistantText.role).toBe('assistant');
      expect(assistantText.content).toBe("I've added the todo!");
      expect((assistantText as Record<string, unknown>).toolCalls).toBeUndefined();
    });

    test('TOOL_CALL_RESULT stores server-side tool result in conversation history', async () => {
      await harness.open();

      client.sendPrompt('What is the weather in Tokyo?');

      // Server-side tool call (MCP tool) — client does NOT call sendToolResponse
      emitEvent({ type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' });
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'toolu_mcp_1', toolCallName: 'mcp_get_weather' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'toolu_mcp_1', delta: '{"location":"Tokyo"}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'toolu_mcp_1' });

      // Server sends the actual MCP tool result via TOOL_CALL_RESULT
      emitEvent({
        type: 'TOOL_CALL_RESULT',
        messageId: 'msg-result-1',
        toolCallId: 'toolu_mcp_1',
        content: '{"temperature":15,"condition":"cloudy"}',
        role: 'tool',
      });

      // STEP_FINISHED flushes the tool-call step (assistant(toolCalls) + result).
      emitEvent({ type: 'STEP_FINISHED' });

      // Server sends final text response
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'msg-1' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: 'It is 15°C and cloudy in Tokyo.' });
      emitEvent({ type: 'TEXT_MESSAGE_END', messageId: 'msg-1' });
      emitEvent({ type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' });

      const messages = client.runMessages;
      expect(messages).toHaveLength(4); // user, assistant(toolCalls), tool, assistant(text)

      const toolResult = messages[2];
      expect(toolResult.role).toBe('tool');
      expect(toolResult.content).toBe('{"temperature":15,"condition":"cloudy"}');
      expect((toolResult as Record<string, unknown>).toolCallId).toBe('toolu_mcp_1');
    });

    test('TOOL_CALL_RESULT does not duplicate result for client-side tools', async () => {
      await harness.open();

      client.sendPrompt('Add a todo: buy groceries');

      emitEvent({ type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' });
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'toolu_client_1', toolCallName: 'addTodo' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'toolu_client_1', delta: '{"text":"buy groceries"}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'toolu_client_1' });

      // Client executes tool and sends result (this pushes to _pendingToolResults)
      client.sendToolResponse('toolu_client_1', { success: true });

      // Server also sends TOOL_CALL_RESULT for the same toolCallId (should be deduplicated)
      emitEvent({
        type: 'TOOL_CALL_RESULT',
        messageId: 'msg-result-dup',
        toolCallId: 'toolu_client_1',
        content: '{"success":true}',
        role: 'tool',
      });

      // STEP_FINISHED flushes the tool-call step (assistant(toolCalls) + result).
      emitEvent({ type: 'STEP_FINISHED' });

      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'msg-1' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: 'Done!' });
      emitEvent({ type: 'TEXT_MESSAGE_END', messageId: 'msg-1' });
      emitEvent({ type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' });

      const messages = client.runMessages;
      const toolResults = messages.filter(m => m.role === 'tool');
      expect(toolResults).toHaveLength(1); // Only one, not duplicated
    });

    test('abortRun sends abort_run with the in-flight runId from sendPrompt, and the run is over for the client', async () => {
      await harness.open();

      client.sendPrompt('Hello');
      const runId = client.currentRunId;
      expect(typeof runId).toBe('string');

      client.abortRun();

      expect(lastSent()).toEqual({ type: 'abort_run', data: { runId } });
      expect(client.currentRunId).toBeNull();
    });

    test('what a run put together is gone with the next sendPrompt, and readable until then', async () => {
      await harness.open();

      client.sendPrompt('Hello');
      emitEvent({ type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' });
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'tool-1', toolCallName: 'test_tool' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'tool-1', delta: '{}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'tool-1' });
      emitEvent({ type: 'TOOL_CALL_RESULT', toolCallId: 'tool-1', messageId: 'result-1', content: '{}' });
      emitEvent({ type: 'STEP_FINISHED', stepName: 'step-1' });
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'msg-1', role: 'assistant' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: 'Done' });
      emitEvent({ type: 'TEXT_MESSAGE_END', messageId: 'msg-1' });
      emitEvent({ type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' });

      // The run has ended: what it produced is still there to be saved.
      expect(client.currentMessageContent).toBe('Done');
      expect(client.getToolCallData('tool-1')).toEqual({ name: 'test_tool', args: '{}' });
      expect(client.runMessages.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);

      client.sendPrompt('Again');
      expect(client.currentMessageContent).toBe('');
      expect(client.getToolCallData('tool-1')).toBeUndefined();
      expect(client.runMessages.map(message => message.role)).toEqual(['user']);
    });

    test('only an event that names the run in flight is taken', async () => {
      await harness.open();
      const seen: string[] = [];
      client.onEvent('test', (event) => { seen.push(event.type); });

      // No run was sent: the event reaches nobody.
      harness.deliver('event', { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-0' });
      expect(seen).toEqual([]);

      client.sendPrompt('Hello');
      const first = client.currentRunId;
      harness.deliver('event', { type: 'RUN_STARTED', threadId: 'thread-1', runId: first });
      harness.deliver('event', { type: 'TEXT_MESSAGE_START', messageId: 'msg-1', role: 'assistant', runId: first });
      harness.deliver('event', { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: 'Hi', runId: first });
      // An event that names no run belongs to none: the error the server sends when it
      // could not handle a message is one, and it does not end the run.
      harness.deliver('event', { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: '?' });
      harness.deliver('event', { type: 'RUN_ERROR', message: 'UNKNOWN_ERROR' });
      expect(seen).toEqual(['RUN_STARTED', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT']);
      expect(client.currentMessageContent).toBe('Hi');
      expect(client.currentRunId).toBe(first);

      // The run is aborted: what the server still sends for it is dropped, also once a later
      // run is in flight and after that one ended.
      client.abortRun();
      harness.deliver('event', { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: ' there', runId: first });
      client.sendPrompt('Again');
      const second = client.currentRunId;
      harness.deliver('event', { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: ' there', runId: first });
      harness.deliver('event', { type: 'RUN_FINISHED', threadId: 'thread-1', runId: second });
      harness.deliver('event', { type: 'RUN_ERROR', message: 'late', runId: first });
      expect(seen).toEqual(['RUN_STARTED', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'RUN_FINISHED']);
      expect(client.currentMessageContent).toBe('');
    });

    test('abortRun is a no-op when no run is in flight', async () => {
      await harness.open();

      client.abortRun();

      expect(harness.sent()).toEqual([]);
    });

    test('currentRunId is cleared after RUN_FINISHED', async () => {
      await harness.open();

      client.sendPrompt('Hello');
      expect(client.currentRunId).not.toBeNull();

      emitEvent({ type: 'RUN_STARTED', threadId: 't', runId: 'r' });
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'm' });
      emitEvent({ type: 'TEXT_MESSAGE_END', messageId: 'm' });
      emitEvent({ type: 'RUN_FINISHED', threadId: 't', runId: 'r' });

      expect(client.currentRunId).toBeNull();
    });

    test('currentRunId is cleared after RUN_ERROR', async () => {
      await harness.open();

      client.sendPrompt('Hello');
      expect(client.currentRunId).not.toBeNull();

      emitEvent({ type: 'RUN_ERROR', message: 'ABORTED' });

      expect(client.currentRunId).toBeNull();
    });

    test('stopping while a tool is still running backfills results for the unanswered tool calls', async () => {
      await harness.open();

      client.sendPrompt('Add two todos');

      emitEvent({ type: 'RUN_STARTED', threadId: 't', runId: 'r' });
      // Two tool_use blocks streamed, but the client never responds for the
      // second one (aborted mid-execution).
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'addTodo' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{"text":"a"}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'tc2', toolCallName: 'addTodo' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc2', delta: '{"text":"b"}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'tc2' });

      // Only the first tool got a result before abort.
      client.sendToolResponse('tc1', { ok: 1 });

      client.finalizeRun({ aborted: true });

      const msgs = client.runMessages;
      // user + assistant(toolCalls) + tool(tc1) + tool(tc2-synthetic)
      expect(msgs).toHaveLength(4);

      const assistant = msgs[1] as Record<string, unknown>;
      expect(assistant.role).toBe('assistant');
      const toolCalls = assistant.toolCalls as Array<{ id: string }>;
      expect(toolCalls.map(t => t.id)).toEqual(['tc1', 'tc2']);

      const tools = msgs.filter(m => m.role === 'tool') as Array<{ toolCallId?: string; content: string }>;
      expect(tools.map(t => t.toolCallId).sort()).toEqual(['tc1', 'tc2']);

      const synthetic = tools.find(t => t.toolCallId === 'tc2');
      expect(synthetic).toBeDefined();
      expect(JSON.parse(synthetic!.content)).toMatchObject({ aborted: true });
    });

    test('stopping mid-TOOL_CALL_ARGS (before TOOL_CALL_END) leaves no orphaned tool_use in history', async () => {
      await harness.open();

      client.sendPrompt('Add a todo');

      emitEvent({ type: 'RUN_STARTED', threadId: 't', runId: 'r' });
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'addTodo' });
      // Partial args delta — TOOL_CALL_END never arrives before abort.
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{"text":"buy' });

      client.finalizeRun({ aborted: true });

      const msgs = client.runMessages;
      // Only the user message: the half-streamed tool_use has no TOOL_CALL_END so
      // it never moved to _currentAssistantToolCalls. No orphaned tool_use block,
      // no assistant message without a matching tool_result.
      expect(msgs).toHaveLength(1);
      expect(msgs[0].role).toBe('user');

      const assistantWithToolCalls = msgs.filter(
        m => m.role === 'assistant' && (m as Record<string, unknown>).toolCalls,
      );
      expect(assistantWithToolCalls).toHaveLength(0);

      // No partial text was streamed.
      expect(client.currentMessageContent).toBe('');

      // finalizeAbortedRun clears in-progress reasoning blocks.
      expect(client.currentReasoningBlocks).toEqual([]);
    });

    test('does not duplicate the step text in _messages after a STEP_FINISHED → ABORT sequence', async () => {
      // Regression: aborting between STEP_FINISHED and the next TEXT_MESSAGE_START used to save the step text twice.
      await harness.open();

      client.sendPrompt('test prompt');

      emitEvent({ type: 'RUN_STARTED', threadId: 't', runId: 'r' });
      emitEvent({ type: 'STEP_STARTED', stepName: 'step-0' });
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'm1' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'step text' });
      emitEvent({ type: 'TEXT_MESSAGE_END', messageId: 'm1' });
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'testTool' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
      emitEvent({ type: 'TOOL_CALL_RESULT', messageId: 'tr1', toolCallId: 'tc1', content: '[]', role: 'tool' });
      emitEvent({ type: 'STEP_FINISHED', stepName: 'step-0' });

      client.finalizeRun({ aborted: true });

      const textMatches = (client.runMessages as Array<Record<string, unknown>>).filter(
        m => m.role === 'assistant' && m.content === 'step text',
      );
      expect(textMatches).toHaveLength(1);
      expect(textMatches[0].toolCalls).toBeDefined();
      expect((textMatches[0].toolCalls as Array<{ id: string }>)[0].id).toBe('tc1');
    });

    test("a tool-only aborted run does not leak the previous run's text", async () => {
      await harness.open();

      // Run 1: ends with a final text answer.
      client.sendPrompt('list the tools');
      emitEvent({ type: 'RUN_STARTED', threadId: 't', runId: 'r1' });
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'm1' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Here are the tools' });
      emitEvent({ type: 'TEXT_MESSAGE_END', messageId: 'm1' });
      emitEvent({ type: 'RUN_FINISHED', threadId: 't', runId: 'r1' });

      // Run 2: tool-only step (no TEXT_MESSAGE_START), aborted mid-execution.
      // RUN_STARTED must reset the leftover text so it is not persisted again.
      // The second run of the same chat carries the first run's messages as its history.
      client.sendPrompt('wait 5 seconds', undefined, undefined, { threadId: 't', messages: [...client.runMessages], agent: null });
      emitEvent({ type: 'RUN_STARTED', threadId: 't', runId: 'r2' });
      expect(client.currentMessageContent).toBe('');

      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'wait' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{"seconds":5}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
      client.finalizeRun({ aborted: true });

      // No assistant message carries the run-1 text after run 2's abort.
      const leaked = client.runMessages.filter(
        m => m.role === 'assistant' && m.content === 'Here are the tools' && !(m as Record<string, unknown>).toolCalls,
      );
      expect(leaked).toHaveLength(1); // only the legitimate run-1 message
    });

    test('stopping while the assistant is streaming text keeps the partial text', async () => {
      await harness.open();

      client.sendPrompt('Tell me a story');

      emitEvent({ type: 'RUN_STARTED', threadId: 't', runId: 'r' });
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'm' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'Once upon a' });
      // Note: no TEXT_MESSAGE_END — mid-stream abort.

      client.finalizeRun({ aborted: true });

      const msgs = client.runMessages;
      expect(msgs).toHaveLength(2);
      expect(msgs[1].role).toBe('assistant');
      expect(msgs[1].content).toBe('Once upon a');
    });

    test("stopping while the assistant is reasoning drops the unfinished thinking but keeps earlier steps' reasoning", async () => {
      await harness.open();

      client.sendPrompt('Do two things');

      emitEvent({ type: 'RUN_STARTED', threadId: 't', runId: 'r' });

      // Step 1: complete reasoning + tool_use + STEP_FINISHED. Reasoning gets
      // attached to the step-1 assistant message and survives the abort.
      emitEvent({ type: 'REASONING_MESSAGE_START', messageId: 'rm1' });
      emitEvent({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'rm1', delta: 'think 1' });
      emitEvent({ type: 'REASONING_MESSAGE_END', messageId: 'rm1' });
      emitEvent({ type: 'REASONING_ENCRYPTED_VALUE', subtype: 'message', encryptedValue: 'sig1' });
      emitEvent({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'doThing' });
      emitEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{}' });
      emitEvent({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
      client.sendToolResponse('tc1', { ok: 1 });
      emitEvent({ type: 'STEP_FINISHED' });

      // Step 2: reasoning streamed but END/encrypted not received before abort.
      emitEvent({ type: 'REASONING_MESSAGE_START', messageId: 'rm2' });
      emitEvent({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'rm2', delta: 'think 2 partial' });
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'm2' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'About to' });

      client.finalizeRun({ aborted: true });

      // Step 1's reasoning is preserved on its flushed assistant message.
      const step1Assistant = client.runMessages[1] as Record<string, unknown>;
      expect(step1Assistant.role).toBe('assistant');
      expect(Array.isArray(step1Assistant.reasoningParts)).toBe(true);
      expect((step1Assistant.reasoningParts as Array<{ text: string }>)[0].text).toBe('think 1');

      // Aborted step (step 2): partial text saved as a plain assistant
      // message with no reasoningParts attached.
      const last = client.runMessages[client.runMessages.length - 1] as Record<string, unknown>;
      expect(last.role).toBe('assistant');
      expect(last.content).toBe('About to');
      expect(last.reasoningParts).toBeUndefined();

      // The in-progress reasoning buffer is dropped.
      expect(client.currentReasoningBlocks).toEqual([]);
    });

    test('simple text response (no tool calls) still works', async () => {
      await harness.open();

      client.sendPrompt('Hello');

      emitEvent({ type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1' });
      emitEvent({ type: 'TEXT_MESSAGE_START', messageId: 'msg-1' });
      emitEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: 'Hi there!' });
      emitEvent({ type: 'TEXT_MESSAGE_END', messageId: 'msg-1' });
      emitEvent({ type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' });

      const messages = client.runMessages;
      expect(messages).toHaveLength(2);
      expect(messages[0].role).toBe('user');
      expect(messages[1].role).toBe('assistant');
      expect(messages[1].content).toBe('Hi there!');
    });
  });
});

describe('UseAIClient construction', () => {
  test('a server URL builds a Socket.IO transport', () => {
    const client = new UseAIClient('http://localhost:8081');
    client.connect();

    expect(sio.socket).toBeDefined();
    expect(client.isConnected()).toBe(false);

    sio.socket.connected = true;
    expect(client.isConnected()).toBe(true);

    client.disconnect();
  });

  test('disconnect() unsubscribes from the transport', async () => {
    FakeWebSocket.reset();
    const client = new UseAIClient(
      new WebSocketTransport('wss://localhost:8081', { WebSocket: FakeWebSocketConstructor }),
    );
    const stateChanges: boolean[] = [];
    client.onConnectionStateChange(connected => stateChanges.push(connected));
    client.connect();
    await waitUntil(() => FakeWebSocket.latest !== undefined);
    const socket = FakeWebSocket.latest!;
    socket.serverOpen();

    client.disconnect();
    // The transport is closed, but a late frame from the old socket must not
    // reach a client that has stopped listening.
    socket.serverClose();

    expect(stateChanges).toEqual([true]);
  });
});
