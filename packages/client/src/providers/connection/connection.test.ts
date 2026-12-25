import { describe, test, expect } from 'bun:test';
import { Connection, type ConnectionRuns } from './connection';
import type { UseAITransport } from '../../transport/types';
import type { AGUIEvent, UseAIClientMessage } from '../../types';

/** A transport the test plays the server on. */
function createTransport(url = 'ws://test') {
  const sent: UseAIClientMessage[] = [];
  const eventHandlers = new Set<(event: AGUIEvent) => void>();
  const connectionHandlers = new Set<(connected: boolean) => void>();
  const transport = {
    url,
    connected: false,
    connects: 0,
    disconnects: 0,
    connect: () => { transport.connects++; },
    disconnect: () => { transport.disconnects++; transport.connected = false; },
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
  const server = {
    accept: () => { transport.connected = true; for (const handler of [...connectionHandlers]) handler(true); },
    drop: () => { transport.connected = false; for (const handler of [...connectionHandlers]) handler(false); },
    say: (event: Record<string, unknown>) => { for (const handler of [...eventHandlers]) handler(event as unknown as AGUIEvent); },
    listeners: () => eventHandlers.size + connectionHandlers.size,
  };
  return { transport: transport as unknown as UseAITransport, counts: transport, sent, server };
}

/** The page of a connection: what keeps the runs, and a record of what it was handed. */
function createPage() {
  const handed: string[] = [];
  const runs: ConnectionRuns = {
    handleServerEvent: async (_client, event) => { handed.push(`event:${event.type}`); },
    handleRunStep: () => { handed.push('step'); },
    handleToolResult: (toolCallId) => { handed.push(`result:${toolCallId}`); },
    handleDisconnect: () => { handed.push('disconnect'); },
  };
  const page = { runs: runs as ConnectionRuns | null };
  const host = {
    page: { tools: () => [], state: () => ({ context: 'page state' }) },
    runs: () => page.runs,
  };
  return { page, host, handed };
}

describe('Connection: everything of the connection to one server, without React', () => {
  test('making one opens nothing; start() opens it once', () => {
    const { transport, counts } = createTransport();
    const connection = new Connection(transport, createPage().host);
    expect(connection.url).toBe('ws://test');
    expect(counts.connects).toBe(0);

    connection.start();
    connection.start();
    expect(counts.connects).toBe(1);
  });

  test('its state is what the server said on it, and listeners hear of each change once', () => {
    const { transport, server } = createTransport();
    const connection = new Connection(transport, createPage().host);
    let changes = 0;
    connection.subscribe(() => { changes++; });
    connection.start();
    expect(connection.state).toEqual({ connected: false, agents: [], defaultAgent: null, langfuseEnabled: false });

    server.accept();
    server.say({ type: 'CUSTOM', name: 'agents', value: { agents: [{ id: 'a', name: 'A' }], defaultAgent: 'a' } });
    server.say({ type: 'CUSTOM', name: 'config', value: { langfuseEnabled: true } });
    expect(connection.state).toEqual({ connected: true, agents: [{ id: 'a', name: 'A' }], defaultAgent: 'a', langfuseEnabled: true });
    expect(changes).toBe(3);

    // Said again with the same value: the state is the same object, and nobody is told.
    const before = connection.state;
    server.say({ type: 'CUSTOM', name: 'config', value: { langfuseEnabled: true } });
    expect(connection.state).toBe(before);
    expect(changes).toBe(3);
  });

  test('what it brings goes to what keeps the runs at that moment', async () => {
    const { transport, server } = createTransport();
    const { page, host, handed } = createPage();
    const connection = new Connection(transport, host);
    connection.start();
    server.accept();

    await connection.client.sendPrompt('hello');
    const runId = connection.client.currentRunId;
    server.say({ type: 'RUN_STARTED', runId });
    expect(handed).toEqual(['event:RUN_STARTED']);

    // Nothing keeps the runs (no scope is in use): what arrives is dropped, without an error.
    page.runs = null;
    server.say({ type: 'TEXT_MESSAGE_START', runId, messageId: 'm1' });
    expect(handed).toEqual(['event:RUN_STARTED']);
  });

  test('U7: a lost connection ends the run in flight', () => {
    const { transport, server } = createTransport();
    const { host, handed } = createPage();
    const connection = new Connection(transport, host);
    connection.start();
    server.accept();

    server.drop();
    expect(connection.state.connected).toBe(false);
    expect(handed).toEqual(['disconnect']);
  });

  test('close() disconnects, ends the run in flight, and leaves nothing listening', () => {
    const { transport, counts, server } = createTransport();
    const { host, handed } = createPage();
    const connection = new Connection(transport, host);
    let changes = 0;
    connection.subscribe(() => { changes++; });
    connection.start();
    server.accept();
    expect(changes).toBe(1);

    connection.close();
    connection.close();
    expect(connection.closed).toBe(true);
    expect(counts.disconnects).toBe(1);
    expect(handed).toEqual(['disconnect']);
    expect(server.listeners()).toBe(0);

    // A closed connection is not opened again.
    connection.start();
    expect(counts.connects).toBe(1);
    expect(changes).toBe(1);
  });

  test('feedback goes to a server that takes it, and nowhere otherwise', () => {
    const { transport, sent, server } = createTransport();
    const connection = new Connection(transport, createPage().host);
    connection.start();
    server.accept();

    connection.submitFeedback('m1', 'trace1', 'upvote');
    expect(sent).toEqual([]);

    server.say({ type: 'CUSTOM', name: 'config', value: { langfuseEnabled: true } });
    connection.submitFeedback('m1', 'trace1', 'upvote');
    expect(sent).toEqual([{ type: 'message_feedback', data: { messageId: 'm1', traceId: 'trace1', feedback: 'upvote' } }]);
  });
});
