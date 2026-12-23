import { describe, it, expect, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import { renderHook, act } from '@testing-library/react';
import { useServerEvents, type ChatStreamingPart } from './useServerEvents';
import { useToolSystem } from './useToolSystem';
import { UseAIClient } from '../client';
import { convertToolsToDefinitions, defineTool, type ToolsDefinition } from '../defineTool';
import { defaultStrings } from '../theme/strings';
import { EventType } from '../types';
import type { AGUIEvent, Message, ToolResultMessage, UseAIClientMessage } from '../types';
import type { UseAITransport } from '../transport/types';

/**
 * Wires the real client, tool system and event hook together, as
 * UseAIProvider does. Only the transport is a stub.
 */
class StubTransport implements UseAITransport {
  readonly url = 'stub';
  readonly connected = true;
  readonly sent: UseAIClientMessage[] = [];
  private handler: (event: AGUIEvent) => void = () => {};
  connect() {}
  disconnect() {}
  send(message: UseAIClientMessage) { this.sent.push(message); }
  onEvent(handler: (event: AGUIEvent) => void) { this.handler = handler; return () => {}; }
  onConnectionChange() { return () => {}; }
  deliver(event: Record<string, unknown>) { this.handler({ timestamp: 0, ...event } as unknown as AGUIEvent); }
}

const UNAVAILABLE = '{"error":"Model tried to call unavailable tool \'saveForm\'. Available tools: openPage."}';

async function setup() {
  const transport = new StubTransport();
  const client = new UseAIClient(transport);
  client.connect();
  const clientRef = { current: client };
  const hook = renderHook(() => {
    const toolSystem = useToolSystem({ clientRef, buildState: () => ({ context: 'page' }) });
    const events = useServerEvents({ toolSystem, saveAIResponse: mock(async () => {}), strings: defaultStrings });
    return { toolSystem, events };
  });
  client.onEvent('provider', event => { void hook.result.current.events.handleServerEvent(client, event); });
  client.onToolResult((toolCallId, content) => hook.result.current.events.handleToolResult(toolCallId, content));

  /** Mounts a component that owns `tools`, and lets the provider's effect tell the client. */
  const mount = (id: string, tools: ToolsDefinition) => act(() => {
    hook.result.current.toolSystem.registerTools(id, tools, { invisible: true });
    hook.result.current.toolSystem.signalReady(id);
  });
  const register = () => client.registerTools(convertToolsToDefinitions(hook.result.current.toolSystem.aggregatedTools));

  /** Delivers events back to back, as the server sends them, then lets running tools finish. */
  const deliver = (...events: Array<Record<string, unknown>>) => act(async () => {
    events.forEach(event => transport.deliver(event));
    await new Promise(resolve => setTimeout(resolve, 20));
  });

  const saveForm = mock(() => ({ saved: true }));
  mount('nav', { openPage: defineTool('Open a page', () => ({ opened: true })) });
  register();
  await client.sendPrompt('Open the form and save it');

  await deliver({ type: EventType.RUN_STARTED, threadId: 't', runId: 'run-1' }, ...callTool('open-1', 'openPage'));
  await deliver(...endStep('open-1', '{"opened":true}'));
  // The new page mounts after openPage was answered, so the server has not heard of saveForm.
  mount('form', { saveForm: defineTool('Save the form', saveForm) });
  register();

  const toolResultsSent = () => transport.sent.filter((m): m is ToolResultMessage => m.type === 'tool_result');
  const parts = () => hook.result.current.events.streamingParts;
  return { client, deliver, saveForm, toolResultsSent, parts };
}

function callTool(toolCallId: string, name: string, end: Record<string, unknown> = {}) {
  return [
    { type: EventType.TOOL_CALL_START, toolCallId, toolCallName: name },
    { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: '{}' },
    { type: EventType.TOOL_CALL_END, toolCallId, ...end },
  ];
}

function endStep(toolCallId: string, content: string) {
  return [
    { type: EventType.TOOL_CALL_RESULT, messageId: `result-${toolCallId}`, toolCallId, content, role: 'tool' },
    { type: EventType.STEP_FINISHED, stepName: 'step' },
  ];
}

/** Each message as the call ids it makes or answers, e.g. `['call open-1', 'result open-1']`. */
function outline(messages: Message[]): string[] {
  return messages.flatMap(message => {
    if (message.role === 'tool') return [`result ${message.toolCallId}`];
    if (message.role === 'assistant' && message.toolCalls) return message.toolCalls.map(call => `call ${call.id}`);
    return [];
  });
}

const resultOf = (messages: Message[], toolCallId: string) =>
  messages.find(message => message.role === 'tool' && message.toolCallId === toolCallId)?.content;

const partOf = (parts: ChatStreamingPart[], toolCallId: string) =>
  parts.find(part => part.kind === 'tool_call' && part.toolCallId === toolCallId);

describe('useServerEvents — a call the server refused because it does not have the tool', () => {
  let logSpy: ReturnType<typeof spyOn>;
  beforeEach(() => { logSpy = spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { logSpy.mockRestore(); });

  it('does not run the tool, and keeps the one result the AI was given', async () => {
    const { client, deliver, saveForm, parts } = await setup();

    await deliver(...callTool('save-1', 'saveForm', { invalid: true }), ...endStep('save-1', UNAVAILABLE));
    expect(partOf(parts(), 'save-1')).toMatchObject({ status: 'error', result: UNAVAILABLE });
    await deliver(...callTool('open-2', 'openPage'));
    await deliver(...endStep('open-2', '{"opened":true}'));

    expect(saveForm).not.toHaveBeenCalled();
    expect(outline(client.messages)).toEqual([
      'call open-1', 'result open-1', 'call save-1', 'result save-1', 'call open-2', 'result open-2',
    ]);
    expect(resultOf(client.messages, 'save-1')).toBe(UNAVAILABLE);
  });

  it('sends the current tools, so the AI can call the tool in a later step', async () => {
    const { deliver, saveForm, toolResultsSent } = await setup();

    await deliver(...callTool('save-1', 'saveForm', { invalid: true }), ...endStep('save-1', UNAVAILABLE));

    const last = toolResultsSent().at(-1)!;
    // Not the id of the call: a later call with the same id would take this as its result.
    expect(last.data.toolCallId).not.toBe('save-1');
    expect(last.data.forwardedProps?.tools?.map(tool => tool.name)).toEqual(['openPage', 'saveForm']);

    await deliver(...callTool('save-2', 'saveForm'));
    expect(saveForm).toHaveBeenCalledTimes(1);
  });
});

// A server that does not send `invalid`: the browser still runs the call.
describe('useServerEvents — a late result of a call the server already answered', () => {
  let logSpy: ReturnType<typeof spyOn>;
  beforeEach(() => { logSpy = spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { logSpy.mockRestore(); });

  it('is not added to the next step', async () => {
    const { client, deliver, parts } = await setup();

    await deliver(...callTool('save-1', 'saveForm'), ...endStep('save-1', UNAVAILABLE));
    await deliver(...callTool('open-2', 'openPage'));
    await deliver(...endStep('open-2', '{"opened":true}'));

    expect(outline(client.messages)).toEqual([
      'call open-1', 'result open-1', 'call save-1', 'result save-1', 'call open-2', 'result open-2',
    ]);
    expect(resultOf(client.messages, 'save-1')).toBe(UNAVAILABLE);
    expect(partOf(parts(), 'save-1')).toMatchObject({ status: 'error', result: UNAVAILABLE });
  });

  it('is not added to the same step, while another call is still running', async () => {
    const { client, deliver } = await setup();

    const [result, stepFinished] = endStep('save-1', UNAVAILABLE);
    await deliver(...callTool('save-1', 'saveForm'), result, ...callTool('open-2', 'openPage'));
    await deliver(stepFinished);

    expect(outline(client.messages)).toEqual([
      'call open-1', 'result open-1', 'call save-1', 'call open-2', 'result save-1', 'result open-2',
    ]);
    expect(resultOf(client.messages, 'save-1')).toBe(UNAVAILABLE);
  });

  it('is not added when the user stops the run in the next step', async () => {
    const { client, deliver } = await setup();

    await deliver(...callTool('save-1', 'saveForm'), ...endStep('save-1', UNAVAILABLE));
    await deliver(
      { type: EventType.TOOL_CALL_START, toolCallId: 'other-1', toolCallName: 'serverTool' },
      { type: EventType.TOOL_CALL_ARGS, toolCallId: 'other-1', delta: '{}' },
      { type: EventType.TOOL_CALL_END, toolCallId: 'other-1' },
      { type: EventType.RUN_ERROR, message: 'ABORTED' },
    );

    expect(outline(client.messages)).toEqual([
      'call open-1', 'result open-1', 'call save-1', 'result save-1', 'call other-1', 'result other-1',
    ]);
  });

  it('does not stop a later call with the same id from getting its result', async () => {
    const { client, deliver } = await setup();

    await deliver(...callTool('open-1', 'openPage'));
    await deliver(...endStep('open-1', '{"opened":true}'));

    expect(outline(client.messages)).toEqual(['call open-1', 'result open-1', 'call open-1', 'result open-1']);
  });
});
