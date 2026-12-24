import { describe, it, expect, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import { RunToolCalls } from './runToolCalls';
import { defineTool, executeDefinedTool, type ToolExecutionContext, type ToolsDefinition } from '../../defineTool';
import type { UseAIClient } from '../../client';

/**
 * The calls of a run over `tools`, as the page would have registered them. `settle` is the
 * wait for the page. `endRun` ends the run: it aborts the run's signal, as `ChatRun.end` does.
 */
function makeCalls(client: UseAIClient, tools: ToolsDefinition, settle: () => Promise<void> = async () => {}) {
  const run = new AbortController();
  const calls = new RunToolCalls({
    client: () => client,
    tools: {
      get: name => tools[name],
      execute: (name, input, ctx) => executeDefinedTool(tools, name, input, ctx),
      tools: () => [],
      state: () => null,
      settle,
    },
    signal: run.signal,
    onChange: () => {},
  });
  return { calls, endRun: () => run.abort() };
}

function setup({ settle }: { settle?: () => Promise<void> } = {}) {
  const client = { sendToolResponse: mock(), sendToolApprovalResponse: mock() } as unknown as UseAIClient;
  const contexts: ToolExecutionContext[] = [];
  let release: (value: unknown) => void = () => {};
  const tool = defineTool('Waits until released', (ctx) => {
    contexts.push(ctx);
    return new Promise(resolve => { release = resolve; });
  });
  const { calls, endRun } = makeCalls(client, { wait: tool }, settle);
  return { calls, endRun, client, contexts, release: (value: unknown) => release(value) };
}

describe('RunToolCalls — ctx.toolCallId and ctx.signal', () => {
  let logSpy: ReturnType<typeof spyOn>;
  beforeEach(() => { logSpy = spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { logSpy.mockRestore(); });

  it('hands the tool its call id and a signal that aborts when the run ends', async () => {
    const { calls, endRun, client, contexts, release } = setup();

    const execution = calls.executeToolCall('tc1', 'wait', {});
    await Promise.resolve();
    expect(contexts[0].toolCallId).toBe('tc1');
    expect(contexts[0].signal.aborted).toBe(false);

    endRun();
    expect(contexts[0].signal.aborted).toBe(true);

    // The tool gives up after the run ended; its result has nowhere to go.
    release({ aborted: true });
    await execution;
    expect(client.sendToolResponse).not.toHaveBeenCalled();
  });

  it('drops a call still waiting for approval when the run ends, so approving later runs nothing', async () => {
    const { calls, endRun, client, contexts } = setup();
    calls.storePendingToolCall('tc1', 'wait', {}, { name: 'wait', args: '{}' });
    calls.handleApprovalRequest({ toolCallId: 'tc1', toolCallName: 'wait', toolCallArgs: {} } as never);
    expect(calls.pendingApprovals).toHaveLength(1);

    // The run ends (stopped, failed or disconnected) before the user answers.
    endRun();
    expect(calls.pendingApprovals).toHaveLength(0);

    await calls.approveAll();
    expect(client.sendToolApprovalResponse).not.toHaveBeenCalled();
    expect(contexts).toHaveLength(0);
  });

  it('stops approving the rest when the run ends while an approved tool runs', async () => {
    const { calls, endRun, client, release } = setup();
    calls.storePendingToolCall('tc1', 'wait', {}, { name: 'wait', args: '{}' });
    calls.storePendingToolCall('tc2', 'wait', {}, { name: 'wait', args: '{}' });
    calls.handleApprovalRequest({ toolCallId: 'tc1', toolCallName: 'wait', toolCallArgs: {} } as never);
    calls.handleApprovalRequest({ toolCallId: 'tc2', toolCallName: 'wait', toolCallArgs: {} } as never);

    const approving = calls.approveAll();
    await Promise.resolve();
    endRun();
    release({ ok: true });
    await approving;

    expect(client.sendToolApprovalResponse).toHaveBeenCalledTimes(1);
    expect(client.sendToolApprovalResponse).toHaveBeenCalledWith('tc1', true, undefined, undefined);
  });

  it('answers a tool waiting in ctx.requestApproval with not approved when the run ends', async () => {
    const client = { sendToolResponse: mock(), sendToolApprovalResponse: mock() } as unknown as UseAIClient;
    let answer: { approved: boolean; reason?: string } | undefined;
    const tool = defineTool('Asks for approval at runtime', async (ctx) => {
      answer = await ctx.requestApproval({ message: 'Go?' });
      return { done: true };
    });
    const { calls, endRun } = makeCalls(client, { ask: tool });

    const execution = calls.executeToolCall('tc1', 'ask', {});
    await Promise.resolve();
    expect(calls.pendingApprovals).toHaveLength(1);

    endRun();
    await execution;

    expect(answer).toEqual({ approved: false, reason: 'The run ended before the user answered' });
    expect(calls.pendingApprovals).toHaveLength(0);
    expect(client.sendToolResponse).not.toHaveBeenCalled();
  });

  it('skips waiting for the prompt to update when the run ended while the tool worked', async () => {
    const waiter = mock(async () => {});
    const { calls, endRun, client, release } = setup({ settle: waiter });

    const execution = calls.executeToolCall('tc1', 'wait', {});
    await Promise.resolve();
    endRun();
    release({ ok: true });
    await execution;

    expect(waiter).not.toHaveBeenCalled();
    expect(client.sendToolResponse).not.toHaveBeenCalled();
  });

  it('sends an error result when sending the tool result throws', async () => {
    const { calls, endRun, client, release } = setup();
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    (client.sendToolResponse as ReturnType<typeof mock>).mockImplementationOnce(() => {
      throw new TypeError('Do not know how to serialize a BigInt');
    });

    const execution = calls.executeToolCall('tc1', 'wait', {});
    await Promise.resolve();
    release({ id: 1n });
    await execution;

    expect(client.sendToolResponse).toHaveBeenLastCalledWith('tc1', { error: 'Do not know how to serialize a BigInt' });
    errorSpy.mockRestore();
  });

  it('sends an error result for a tool that is not registered', async () => {
    const { calls, endRun, client } = setup();
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

    await calls.executeToolCall('tc1', 'removedTool', {});

    expect(client.sendToolResponse).toHaveBeenLastCalledWith('tc1', { error: 'Tool "removedTool" is not available' });
    errorSpy.mockRestore();
  });
});
