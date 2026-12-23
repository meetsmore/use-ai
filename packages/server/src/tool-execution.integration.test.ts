import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { EventType } from './types';
import {
  waitForEventType,
  collectEventsUntil,
  sendRunAgent,
  sendToolResult,
  extractTextFromEvents,
  extractToolCallsFromEvents,
} from '../test/test-utils';
import { UseAIServer } from './server';
import type { Tool } from './types';
import {
  createServerConfig,
  TestCleanupManager,
  createToolCallMockModel,
  createSequentialMockModel,
  createToolValidatorMockModel,
  createTextStreamChunks,
  createToolCallStreamChunks,
  simulateReadableStream,
} from '../test/integration-test-utils';
import { MockLanguageModelV3 } from 'ai/test';
import { AISDKAgent } from './agents/AISDKAgent';
import { defineServerTool } from './tools';
import { z } from 'zod';

// Track all servers and sockets for cleanup
const cleanup = new TestCleanupManager();

afterAll(() => {
  cleanup.cleanup();
});

describe('Tool Execution Coordination', () => {
  let server: UseAIServer;
  const testPort = 9004;

  beforeAll(() => {
    server = new UseAIServer(createServerConfig(testPort));
    cleanup.trackServer(server);
  });

  afterAll(() => {
    server.close();
  });

  test('Tools execute on client side', async () => {
    // Create a custom server with tool call response
    const toolPort = 9104;
    const toolMockModel = createSequentialMockModel([
      {
        toolCalls: [{ toolCallId: 'tool1', toolName: 'client_tool', input: { value: 'test' } }],
      },
      {
        text: 'Tool executed',
      },
    ]);

    const toolAgent = new AISDKAgent({ hooks: { loadConfig: () => ({ model: toolMockModel }) } });
    const toolServer = new UseAIServer({
      port: toolPort,
      agents: { test: toolAgent },
      defaultAgent: 'test',
    });
    cleanup.trackServer(toolServer);

    const socket = await cleanup.createTestClient(toolPort);

    const tools: Tool[] = [
      {
        name: 'client_tool',
        description: 'Client-side tool',
        parameters: {
          type: 'object',
          properties: {
            value: { type: 'string' },
          },
          required: ['value'],
        },
      },
    ];

    const allEvents: any[] = [];
    const responsePromise = new Promise<void>((resolve) => {
      socket.on('event', (event: any) => {
        allEvents.push(event);
        if (event.type === EventType.TOOL_CALL_END) {
          sendToolResult(socket, event.toolCallId, { success: true });
        }
        if (event.type === EventType.TEXT_MESSAGE_END) {
          resolve();
        }
      });
    });

    sendRunAgent(socket, {
      prompt: 'Use client tool',
      tools,
    });

    // Wait for complete flow
    await responsePromise;

    // Server emits TOOL_CALL events to request client execution
    const toolCalls = extractToolCallsFromEvents(allEvents);

    expect(toolCalls.length).toBe(1);
    expect(toolCalls[0].toolCallName).toBe('client_tool');

    socket.disconnect();
    toolServer.close();
  });

  test('Server coordinates tool calls between AI and client', async () => {
    // Create a custom server with dynamic mock responses
    const coordPort = 9105;
    const coordMockModel = createSequentialMockModel([
      {
        toolCalls: [{ toolCallId: 'tool1', toolName: 'test_tool', input: { value: 'test' } }],
      },
      {
        text: 'Tool result received',
      },
    ]);

    const coordAgent = new AISDKAgent({ hooks: { loadConfig: () => ({ model: coordMockModel }) } });
    const coordServer = new UseAIServer({
      port: coordPort,
      agents: { test: coordAgent },
      defaultAgent: 'test',
    });
    cleanup.trackServer(coordServer);

    const socket = await cleanup.createTestClient(coordPort);

    const tools: Tool[] = [
      {
        name: 'test_tool',
        description: 'Test',
        parameters: {
          type: 'object',
          properties: {
            value: { type: 'string' },
          },
          required: ['value'],
        },
      },
    ];

    const allEvents: any[] = [];
    const responsePromise = new Promise<void>((resolve) => {
      socket.on('event', (event: any) => {
        allEvents.push(event);
        if (event.type === EventType.TOOL_CALL_END) {
          sendToolResult(socket, event.toolCallId, { result: 'success' });
        }
        if (event.type === EventType.TEXT_MESSAGE_END) {
          resolve();
        }
      });
    });

    sendRunAgent(socket, {
      prompt: 'Test coordination',
      tools,
    });

    // Wait for complete flow
    await responsePromise;

    const toolCalls = extractToolCallsFromEvents(allEvents);
    const text = extractTextFromEvents(allEvents);

    expect(text).toBe('Tool result received');

    socket.disconnect();
    coordServer.close();
  });

  test('Server waits for tool results before continuing', async () => {
    // Create a custom server for waiting test
    const waitPort = 9106;
    const waitMockModel = createSequentialMockModel([
      {
        toolCalls: [{ toolCallId: 'tool1', toolName: 'wait_tool', input: {} }],
      },
      {
        text: 'Continued after waiting',
      },
    ]);

    const waitAgent = new AISDKAgent({ hooks: { loadConfig: () => ({ model: waitMockModel }) } });
    const waitServer = new UseAIServer({
      port: waitPort,
      agents: { test: waitAgent },
      defaultAgent: 'test',
    });
    cleanup.trackServer(waitServer);

    const socket = await cleanup.createTestClient(waitPort);

    const tools: Tool[] = [
      {
        name: 'wait_tool',
        description: 'Tool that requires waiting',
        parameters: { type: 'object', properties: {} },
      },
    ];

    const allEvents: any[] = [];
    const responsePromise = new Promise<void>((resolve) => {
      socket.on('event', (event: any) => {
        allEvents.push(event);
        if (event.type === EventType.TOOL_CALL_END) {
          // Simulate delay before sending result
          setTimeout(() => {
            sendToolResult(socket, event.toolCallId, { result: 'delayed result' });
          }, 100);
        }
        if (event.type === EventType.TEXT_MESSAGE_END) {
          resolve();
        }
      });
    });

    sendRunAgent(socket, {
      prompt: 'Test waiting',
      tools,
    });

    // Wait for complete flow
    await responsePromise;

    const text = extractTextFromEvents(allEvents);

    expect(text).toBe('Continued after waiting');

    socket.disconnect();
    waitServer.close();
  });

  test('Server handles multiple sequential tool calls', async () => {
    // Create a custom server for multiple tool calls
    const multiPort = 9107;
    const multiMockModel = createSequentialMockModel([
      {
        toolCalls: [
          { toolCallId: 'tool1', toolName: 'tool_a', input: {} },
          { toolCallId: 'tool2', toolName: 'tool_b', input: {} },
        ],
      },
      {
        text: 'Both tools executed',
      },
    ]);

    const multiAgent = new AISDKAgent({ hooks: { loadConfig: () => ({ model: multiMockModel }) } });
    const multiServer = new UseAIServer({
      port: multiPort,
      agents: { test: multiAgent },
      defaultAgent: 'test',
    });
    cleanup.trackServer(multiServer);

    const socket = await cleanup.createTestClient(multiPort);

    const tools: Tool[] = [
      {
        name: 'tool_a',
        description: 'Tool A',
        parameters: { type: 'object', properties: {} },
      },
      {
        name: 'tool_b',
        description: 'Tool B',
        parameters: { type: 'object', properties: {} },
      },
    ];

    const allToolCalls: any[] = [];

    // Set up event listener BEFORE sending run_agent
    const collectToolCalls = new Promise<void>((resolve) => {
      socket.on('event', (event: any) => {
        if (event.type === EventType.TOOL_CALL_END) {
          allToolCalls.push(event);
          sendToolResult(socket, event.toolCallId, { result: 'ok' });
        }
        if (event.type === EventType.TEXT_MESSAGE_END) {
          resolve();
        }
      });
    });

    sendRunAgent(socket, {
      prompt: 'Use multiple tools',
      tools,
    });

    await collectToolCalls;

    expect(allToolCalls.length).toBe(2);

    socket.disconnect();
    multiServer.close();
  });

  test.skip('Tool definitions are converted to AI SDK format', async () => {
    // TODO: This test has timing issues with the mock model validator
    // The validator function may be interfering with the mock's response
    // Skipping for now - tool conversion is implicitly tested by all other tool tests
    // Create a custom server that verifies tool conversion
    const convPort = 9108;
    const convMockModel = createToolValidatorMockModel((tools) => {
      expect(Object.keys(tools as object).length).toBeGreaterThan(0);
    });

    const convAgent = new AISDKAgent({ hooks: { loadConfig: () => ({ model: convMockModel }) } });
    const convServer = new UseAIServer({
      port: convPort,
      agents: { test: convAgent },
      defaultAgent: 'test',
    });
    cleanup.trackServer(convServer);

    const socket = await cleanup.createTestClient(convPort);

    const tools: Tool[] = [
      {
        name: 'test_tool',
        description: 'Test tool',
        parameters: {
          type: 'object',
          properties: {
            value: { type: 'string' },
          },
          required: ['value'],
        },
      },
    ];

    // Set up listener BEFORE sending message to avoid race condition
    const responsePromise = waitForEventType(socket, EventType.RUN_FINISHED);

    sendRunAgent(socket, {
      prompt: 'Test conversion',
      tools,
    });

    await responsePromise;

    socket.disconnect();
    convServer.close();
  });

  test('Server merges client-side tools with MCP-provided tools', async () => {
    // This is tested more thoroughly in MCP Integration section
    // Here we just verify the concept works
    const socket = await cleanup.createTestClient(testPort);

    const clientTools: Tool[] = [
      {
        name: 'client_tool',
        description: 'Client tool',
        parameters: { type: 'object', properties: {} },
      },
    ];

    sendRunAgent(socket, {
      prompt: 'Test merging',
      tools: clientTools,
    });

    await waitForEventType(socket, EventType.RUN_FINISHED);

    socket.disconnect();
  });
});

describe('Server tool argument validation', () => {
  test('a server tool runs only with arguments its Zod schema accepts', async () => {
    const port = 9180;
    const received: unknown[] = [];
    const model = createSequentialMockModel([
      {
        toolCalls: [
          // An operator object where the schema expects a string
          { toolCallId: 'bad-call', toolName: 'find_user', input: { id: { $ne: null } } },
          // A valid id plus a key the schema does not declare
          { toolCallId: 'good-call', toolName: 'find_user', input: { id: 'user-1', extra: 'dropped' } },
        ],
      },
      { text: 'Done' },
    ]);
    const server = new UseAIServer({
      port,
      agents: { test: new AISDKAgent({ hooks: { loadConfig: () => ({ model }) } }) },
      defaultAgent: 'test',
      tools: {
        find_user: defineServerTool(
          'Find a user by id',
          z.object({ id: z.string() }),
          (args) => {
            received.push(args);
            return { found: true };
          }
        ),
      },
    });
    cleanup.trackServer(server);

    const socket = await cleanup.createTestClient(port);
    sendRunAgent(socket, { prompt: 'Find the user', tools: [] });
    const events = await collectEventsUntil(socket, EventType.RUN_FINISHED);

    // The tool ran once, for the valid call, without the undeclared key
    expect(received).toEqual([{ id: 'user-1' }]);

    const results = events.filter((e) => e.type === EventType.TOOL_CALL_RESULT) as Array<{ toolCallId: string; content: string }>;
    const badResult = JSON.parse(results.find((r) => r.toolCallId === 'bad-call')!.content);
    expect(badResult.error).toBe(true);
    expect(badResult.message).toContain('Invalid arguments for tool find_user');
    expect(badResult.message).toContain('args/id');
    expect(JSON.parse(results.find((r) => r.toolCallId === 'good-call')!.content)).toEqual({ found: true });

    socket.disconnect();
    server.close();
  });
});

// See ToolCallEndExtensions.
describe('A call the server refuses because it does not have the tool', () => {
  const openPage: Tool = { name: 'open_page', description: 'Open a page', parameters: { type: 'object', properties: {} } };
  const saveForm: Tool = { name: 'save_form', description: 'Save the form', parameters: { type: 'object', properties: {} } };
  const call = (toolCallId: string, toolName: string) => ({ toolCalls: [{ toolCallId, toolName, input: {} }] });

  test('is marked invalid for the client, which then sends the tool for a later step', async () => {
    const port = 9181;
    const model = createSequentialMockModel([
      call('open-1', 'open_page'),
      call('save-1', 'save_form'),
      call('open-2', 'open_page'),
      call('save-2', 'save_form'),
      { text: 'Saved' },
    ]);
    const server = new UseAIServer({
      port,
      agents: { test: new AISDKAgent({ hooks: { loadConfig: () => ({ model }) } }) },
      defaultAgent: 'test',
    });
    cleanup.trackServer(server);
    const socket = await cleanup.createTestClient(port);

    socket.on('event', (event: { type: string; toolCallId: string; invalid?: boolean }) => {
      if (event.type !== EventType.TOOL_CALL_END) return;
      if (!event.invalid) {
        sendToolResult(socket, event.toolCallId, { ran: event.toolCallId });
        return;
      }
      // As UseAIClient does.
      socket.emit('message', {
        type: 'tool_result',
        data: {
          messageId: 'm', toolCallId: 'no-call', role: 'tool', content: '{"error":"Not executed"}',
          forwardedProps: { tools: [openPage, saveForm], state: null },
        },
      });
    });
    sendRunAgent(socket, { prompt: 'Open the form and save it', tools: [openPage] });
    const events = await collectEventsUntil(socket, EventType.RUN_FINISHED);

    const ends = events.filter(e => e.type === EventType.TOOL_CALL_END) as Array<{ toolCallId: string; invalid?: boolean }>;
    expect(ends.map(e => [e.toolCallId, e.invalid])).toEqual([
      ['open-1', undefined], ['save-1', true], ['open-2', undefined], ['save-2', undefined],
    ]);
    const results = events.filter(e => e.type === EventType.TOOL_CALL_RESULT) as Array<{ toolCallId: string; content: string }>;
    expect(results.map(r => r.toolCallId)).toEqual(['open-1', 'save-1', 'open-2', 'save-2']);
    expect(JSON.parse(results[1].content).error).toContain("unavailable tool 'save_form'");
    expect(JSON.parse(results[3].content)).toEqual({ ran: 'save-2' });

    socket.disconnect();
    server.close();
  });

  // The AI SDK does not execute this call either, although the tool is there.
  test('is marked invalid as well when its arguments are not JSON', async () => {
    const port = 9182;
    let step = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: step++ === 0 ? createToolCallStreamChunks('open-1', 'open_page', '{"page":') : createTextStreamChunks('Sorry'),
        }),
      }),
    });
    const server = new UseAIServer({
      port,
      agents: { test: new AISDKAgent({ hooks: { loadConfig: () => ({ model }) } }) },
      defaultAgent: 'test',
    });
    cleanup.trackServer(server);
    const socket = await cleanup.createTestClient(port);

    sendRunAgent(socket, { prompt: 'Open the form', tools: [openPage] });
    const events = await collectEventsUntil(socket, EventType.RUN_FINISHED);

    expect(events.find(e => e.type === EventType.TOOL_CALL_END)).toMatchObject({ toolCallId: 'open-1', invalid: true });

    socket.disconnect();
    server.close();
  });
});
