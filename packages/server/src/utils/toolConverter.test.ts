import { describe, expect, test } from 'bun:test';
import { createClientToolExecutor } from './toolConverter';
import { abortRun, RunAbortedByUser, RunAbortedByClientDisconnect } from './abortReason';
import type { ClientSession } from '../agents/types';

/**
 * Helper to create a minimal session for testing
 */
function createTestSession(overrides: Partial<ClientSession> = {}): ClientSession {
  return {
    clientId: 'client-1',
    ipAddress: '127.0.0.1',
    socket: {} as never,
    pendingToolCalls: new Map(),
    pendingToolApprovals: new Map(),
    ...overrides,
  };
}

describe('createClientToolExecutor', () => {
  test('resolves when client sends result', async () => {
    const abortController = new AbortController();
    const session = createTestSession();
    const executor = createClientToolExecutor({ session, tools: [], state: null });

    const resultPromise = executor({ value: 'test' }, { toolCallId: 'tool-1', abortSignal: abortController.signal });

    // Simulate client sending result
    const resolver = session.pendingToolCalls.get('tool-1');
    expect(resolver).toBeDefined();
    resolver!.resolve(JSON.stringify({ success: true }));

    const result = await resultPromise;
    expect(result).toEqual({ success: true });
  });

  test('rejects when abort signal fires during pending tool call', async () => {
    const abortController = new AbortController();
    const session = createTestSession();
    const executor = createClientToolExecutor({ session, tools: [], state: null });

    const resultPromise = executor({ value: 'test' }, { toolCallId: 'tool-1', abortSignal: abortController.signal });

    // Verify tool call is pending
    expect(session.pendingToolCalls.has('tool-1')).toBe(true);

    // Abort the run (simulates client disconnect)
    abortController.abort();

    // Promise should reject
    await expect(resultPromise).rejects.toThrow('Run aborted');

    // Pending tool call should be cleaned up
    expect(session.pendingToolCalls.has('tool-1')).toBe(false);
  });

  test('rejects immediately when already aborted', async () => {
    const abortController = new AbortController();
    abortController.abort(); // Pre-abort

    const session = createTestSession();
    const executor = createClientToolExecutor({ session, tools: [], state: null });

    await expect(
      executor({ value: 'test' }, { toolCallId: 'tool-1', abortSignal: abortController.signal })
    ).rejects.toThrow('Run aborted');

    // Should not have registered a pending tool call
    expect(session.pendingToolCalls.has('tool-1')).toBe(false);
  });

  test('surfaces the abort cause in the rejection message (user stop)', async () => {
    const abortController = new AbortController();
    const session = createTestSession();
    const executor = createClientToolExecutor({ session, tools: [], state: null });

    const resultPromise = executor({ value: 'test' }, { toolCallId: 'tool-1', abortSignal: abortController.signal });
    expect(session.pendingToolCalls.has('tool-1')).toBe(true);

    abortRun(abortController, new RunAbortedByUser());

    await expect(resultPromise).rejects.toThrow('Run aborted by user');
  });

  test('surfaces the abort cause in the rejection message (client disconnect)', async () => {
    const abortController = new AbortController();
    abortRun(abortController, new RunAbortedByClientDisconnect()); // Pre-abort with cause

    const session = createTestSession();
    const executor = createClientToolExecutor({ session, tools: [], state: null });

    await expect(
      executor({ value: 'test' }, { toolCallId: 'tool-1', abortSignal: abortController.signal })
    ).rejects.toThrow('Run aborted by client disconnect');
  });

  test('abort listener does not interfere with normal resolution', async () => {
    const abortController = new AbortController();
    const session = createTestSession();
    const executor = createClientToolExecutor({ session, tools: [], state: null });

    const resultPromise = executor({ value: 'test' }, { toolCallId: 'tool-1', abortSignal: abortController.signal });

    // Resolve normally
    const resolver = session.pendingToolCalls.get('tool-1');
    resolver!.resolve(JSON.stringify({ data: 'hello' }));

    const result = await resultPromise;
    expect(result).toEqual({ data: 'hello' });

    // Aborting after resolution should not cause issues
    abortController.abort();
  });

  test('works without an abort signal', async () => {
    const session = createTestSession();
    const executor = createClientToolExecutor({ session, tools: [], state: null });

    const resultPromise = executor({ value: 'test' }, { toolCallId: 'tool-1', abortSignal: undefined });

    const resolver = session.pendingToolCalls.get('tool-1');
    resolver!.resolve(JSON.stringify({ ok: true }));

    const result = await resultPromise;
    expect(result).toEqual({ ok: true });
  });
});
