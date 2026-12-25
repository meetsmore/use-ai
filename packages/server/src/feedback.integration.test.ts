/**
 * Integration tests for the feedback feature.
 *
 * Tests the full feedback flow from client connection to Langfuse score submission.
 * Langfuse is mocked to verify the correct API calls are made.
 */

import { describe, expect, test, beforeEach, afterEach, afterAll, mock } from 'bun:test';
import { UseAIServer } from './server';
import { langfuse, _resetTracing } from './instrumentation';
import { FeedbackPlugin } from './plugins/FeedbackPlugin';
import { EventType } from './types';
import {
  createTestAgent,
  TestCleanupManager,
} from '../test/integration-test-utils';
import {
  sendRunAgent,
  collectEventsUntil,
} from '../test/test-utils';
import type { LangfuseClient } from '@langfuse/client';
import type { Agent } from './agents/types';
import type { Socket } from 'socket.io-client';

// Mock Langfuse client factory
const mockScore = mock(() => {});
const mockFlush = mock(() => Promise.resolve());

function createMockLangfuseClient(): LangfuseClient {
  return {
    score: { create: mockScore },
    flush: mockFlush,
  } as unknown as LangfuseClient;
}

const cleanup = new TestCleanupManager();

/** Runs the agent once on this connection and returns the trace ID from RUN_FINISHED. */
async function runOnce(socket: Socket): Promise<string> {
  const eventsPromise = collectEventsUntil(socket, EventType.RUN_FINISHED);
  sendRunAgent(socket, { prompt: 'Hello' });
  const events = await eventsPromise;
  const runFinished = events.find(e => e.type === EventType.RUN_FINISHED) as { traceId: string };
  return runFinished.traceId;
}

/** An agent whose runs are traced: RUN_FINISHED has the trace ID in `traceId`. */
function createTracedAgent(): Agent {
  return {
    getName: () => 'traced',
    run: async (input, events) => {
      events.emit({ type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId });
      events.emit({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm1', delta: 'Hi' });
      events.emit({ type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId, traceId: `trace-for-${input.runId}` });
      return { success: true, conversationHistory: [] };
    },
  };
}

afterAll(() => {
  cleanup.cleanup();
});

describe('Feedback Integration', () => {
  beforeEach(() => {
    mockScore.mockClear();
    mockFlush.mockClear();
  });

  describe('Client Configuration', () => {
    test('client receives langfuseEnabled=true when FeedbackPlugin is enabled', async () => {
      const port = 9100;

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      expect(feedbackPlugin.isEnabled()).toBe(true);

      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);

      // Wait for config event
      const configPromise = new Promise<{ langfuseEnabled: boolean }>((resolve) => {
        socket.on('config', (config) => {
          resolve(config);
        });
      });

      const config = await configPromise;
      expect(config.langfuseEnabled).toBe(true);

      socket.disconnect();
      server.close();
    });

    test('client receives langfuseEnabled=false when FeedbackPlugin is disabled', async () => {
      const port = 9101;

      const feedbackPlugin = new FeedbackPlugin(undefined);
      expect(feedbackPlugin.isEnabled()).toBe(false);

      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);

      // Wait for config event
      const configPromise = new Promise<{ langfuseEnabled: boolean }>((resolve) => {
        socket.on('config', (config) => {
          resolve(config);
        });
      });

      const config = await configPromise;
      expect(config.langfuseEnabled).toBe(false);

      socket.disconnect();
      server.close();
    });
  });

  describe('Feedback Submission', () => {
    test('feedback message triggers Langfuse score submission', async () => {
      const port = 9102;

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      const traceId = await runOnce(socket);

      // Send feedback message
      socket.emit('message', {
        type: 'message_feedback',
        data: {
          messageId: 'msg-integration-test',
          traceId,
          feedback: 'upvote',
        },
      });

      // Wait for message to be processed
      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).toHaveBeenCalledWith({
        traceId,
        name: 'user-feedback',
        value: 1,
        id: 'msg-integration-test-user-feedback',
      });

      socket.disconnect();
      server.close();
    });

    test('thumbs down feedback submits value 0', async () => {
      const port = 9103;

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      const traceId = await runOnce(socket);

      socket.emit('message', {
        type: 'message_feedback',
        data: {
          messageId: 'msg-thumbs-down',
          traceId,
          feedback: 'downvote',
        },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).toHaveBeenCalledWith({
        traceId,
        name: 'user-feedback',
        value: 0,
        id: 'msg-thumbs-down-user-feedback',
      });

      socket.disconnect();
      server.close();
    });

    test('null feedback (removal) does not submit to Langfuse', async () => {
      const port = 9104;

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      const traceId = await runOnce(socket);

      socket.emit('message', {
        type: 'message_feedback',
        data: {
          messageId: 'msg-null-feedback',
          traceId,
          feedback: null,
        },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).not.toHaveBeenCalled();

      socket.disconnect();
      server.close();
    });

    test('feedback is not submitted when plugin is disabled', async () => {
      const port = 9105;

      const feedbackPlugin = new FeedbackPlugin(undefined);
      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      await new Promise(resolve => setTimeout(resolve, 100));

      socket.emit('message', {
        type: 'message_feedback',
        data: {
          messageId: 'msg-disabled',
          traceId: 'trace-disabled',
          feedback: 'upvote',
        },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).not.toHaveBeenCalled();

      socket.disconnect();
      server.close();
    });
  });

  describe('Traces not returned on the connection', () => {
    test('feedback for a trace no run on this connection returned is dropped', async () => {
      const port = 9108;

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      await new Promise(resolve => setTimeout(resolve, 100));

      socket.emit('message', {
        type: 'message_feedback',
        data: { messageId: 'msg-invented', traceId: 'trace-invented', feedback: 'upvote' },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).not.toHaveBeenCalled();

      socket.disconnect();
      server.close();
    });

    test('another connection cannot rate a trace returned on the first connection', async () => {
      const port = 9109;

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const first = await cleanup.createTestClient(port);
      const traceId = await runOnce(first);

      const second = await cleanup.createTestClient(port);
      await new Promise(resolve => setTimeout(resolve, 100));

      second.emit('message', {
        type: 'message_feedback',
        data: { messageId: 'msg-from-second', traceId, feedback: 'downvote' },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).not.toHaveBeenCalled();

      first.disconnect();
      second.disconnect();
      server.close();
    });

    test('takes feedback for a run that started and has not finished (the user stopped it)', async () => {
      const port = 9113;

      let finish = () => {};
      const slowAgent: Agent = {
        getName: () => 'slow',
        run: async (input, events) => {
          events.emit({ type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId, traceId: `trace-for-${input.runId}` });
          await new Promise<void>(resolve => { finish = resolve; });
          return { success: false, error: 'stopped', conversationHistory: [] };
        },
      };

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({ port, agents: { slow: slowAgent }, defaultAgent: 'slow', plugins: [feedbackPlugin] });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      const eventsPromise = collectEventsUntil(socket, EventType.RUN_STARTED);
      sendRunAgent(socket, { prompt: 'Hello' });
      const started = (await eventsPromise).find(e => e.type === EventType.RUN_STARTED) as { traceId: string };

      socket.emit('message', {
        type: 'message_feedback',
        data: { messageId: 'msg-stopped', traceId: started.traceId, feedback: 'downvote' },
      });
      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).toHaveBeenCalledWith({
        traceId: started.traceId,
        name: 'user-feedback',
        value: 0,
        id: 'msg-stopped-user-feedback',
      });

      finish();
      socket.disconnect();
      server.close();
    });

    test('matches the trace ID the server returned, not the runId the client sent', async () => {
      const port = 9111;

      // With tracing on, an agent emits RUN_FINISHED with the Langfuse trace ID in `traceId`.
      // `runId` is the request's on every event of the run, and is not a trace ID.
      const tracedAgent = createTracedAgent();

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({
        port,
        agents: { traced: tracedAgent },
        defaultAgent: 'traced',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      const eventsPromise = collectEventsUntil(socket, EventType.RUN_FINISHED);
      sendRunAgent(socket, { prompt: 'Hello' });
      const events = await eventsPromise;
      const requestRunId = (events.find(e => e.type === EventType.RUN_STARTED) as { runId: string }).runId;
      const traceId = (events.find(e => e.type === EventType.RUN_FINISHED) as { traceId: string }).traceId;
      expect(traceId).toBe(`trace-for-${requestRunId}`);
      expect(events.map(e => (e as { runId?: string }).runId)).toEqual([requestRunId, requestRunId, requestRunId]);

      socket.emit('message', {
        type: 'message_feedback',
        data: { messageId: 'msg-request-run-id', traceId: requestRunId, feedback: 'downvote' },
      });
      socket.emit('message', {
        type: 'message_feedback',
        data: { messageId: 'msg-trace-id', traceId, feedback: 'upvote' },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).toHaveBeenCalledTimes(1);
      expect(mockScore).toHaveBeenCalledWith({
        traceId,
        name: 'user-feedback',
        value: 1,
        id: 'msg-trace-id-user-feedback',
      });

      socket.disconnect();
      server.close();
    });

    test('a run refused by beforeRunAgent gives no trace to rate', async () => {
      const port = 9110;

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [
          feedbackPlugin,
          {
            getName: () => 'refuse-all',
            registerHandlers: () => {},
            beforeRunAgent: async () => ({ abort: true as const, message: 'Unauthorized' }),
          },
        ],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      const refusedRunId = 'run-refused-by-hook';
      const eventsPromise = collectEventsUntil(socket, EventType.RUN_ERROR);
      socket.emit('message', {
        type: 'run_agent',
        data: {
          threadId: 'thread-refused',
          runId: refusedRunId,
          messages: [{ id: 'msg-user', role: 'user', content: 'Hello' }],
          tools: [],
          state: null,
          context: [],
          forwardedProps: {},
        },
      });
      const events = await eventsPromise;

      // Rate the refused run's own runId: the only ID the client could know for it.
      socket.emit('message', {
        type: 'message_feedback',
        data: { messageId: 'msg-refused', traceId: refusedRunId, feedback: 'upvote' },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(events.some(e => e.type === EventType.RUN_FINISHED)).toBe(false);
      expect(mockScore).not.toHaveBeenCalled();

      socket.disconnect();
      server.close();
    });
  });

  describe('RUN_FINISHED Event', () => {
    // Another test file in this process may have started tracing: turn it off, so the run here is not traced.
    let langfuseWasEnabled: boolean;

    beforeEach(() => {
      langfuseWasEnabled = langfuse.enabled;
      langfuse.enabled = false;
      _resetTracing();
    });

    afterEach(() => {
      langfuse.enabled = langfuseWasEnabled;
    });

    test('RUN_FINISHED of a run that is not traced has the run id and no trace id', async () => {
      const port = 9106;

      const server = new UseAIServer({
        port,
        agents: { test: createTestAgent() },
        defaultAgent: 'test',
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);

      // Set up event collection before sending message
      const eventsPromise = collectEventsUntil(socket, EventType.RUN_FINISHED);

      // Send a message to trigger AI response
      sendRunAgent(socket, {
        prompt: 'Hello',
      });

      // Wait for events including RUN_FINISHED
      const events = await eventsPromise;

      // Find RUN_FINISHED event
      const runFinishedEvent = events.find(e => e.type === EventType.RUN_FINISHED);
      expect(runFinishedEvent).toBeDefined();
      expect((runFinishedEvent as { runId?: string }).runId).toBeDefined();
      expect(typeof (runFinishedEvent as { runId?: string }).runId).toBe('string');
      expect((runFinishedEvent as { traceId?: string }).traceId).toBeUndefined();

      socket.disconnect();
      server.close();
    });
  });

  describe('Feedback Update (Idempotency)', () => {
    test('updating feedback uses the same score ID', async () => {
      const port = 9107;

      const feedbackPlugin = new FeedbackPlugin(createMockLangfuseClient());
      const server = new UseAIServer({
        port,
        agents: { test: createTracedAgent() },
        defaultAgent: 'test',
        plugins: [feedbackPlugin],
      });
      cleanup.trackServer(server);

      const socket = await cleanup.createTestClient(port);
      const traceId = await runOnce(socket);

      // First feedback: thumbs up
      socket.emit('message', {
        type: 'message_feedback',
        data: {
          messageId: 'msg-update-test',
          traceId,
          feedback: 'upvote',
        },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      // Update to thumbs down
      socket.emit('message', {
        type: 'message_feedback',
        data: {
          messageId: 'msg-update-test',
          traceId,
          feedback: 'downvote',
        },
      });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(mockScore).toHaveBeenCalledTimes(2);

      // Both calls should use the same score ID
      const calls = mockScore.mock.calls as unknown as Array<[{ id: string; value: number }]>;
      expect(calls[0][0].id).toBe('msg-update-test-user-feedback');
      expect(calls[1][0].id).toBe('msg-update-test-user-feedback');

      // Values should be different
      expect(calls[0][0].value).toBe(1); // upvote
      expect(calls[1][0].value).toBe(0); // downvote

      socket.disconnect();
      server.close();
    });
  });
});
