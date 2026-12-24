import React from 'react';
import { describe, test, expect, beforeEach } from 'bun:test';
import { render, act } from '@testing-library/react';
import {
  installSocketMock,
  socketHandlers,
  sent,
  socket,
  ui,
  ai,
  Probe,
  tick,
  emit,
  connect,
  aborts,
  useQuietProvider,
  UseAIProvider,
} from '../../test/chat-repository-test-utils';

installSocketMock();

const { useAI } = await import('../useAI');
const { defineTool } = await import('../defineTool');

let deleteRuns = 0;
const deleteItem = defineTool(
  'Delete the item',
  () => {
    deleteRuns++;
    return { ok: true };
  },
  { annotations: { destructiveHint: true } },
);

const runtimeAnswers: Array<{ approved: boolean; reason?: string }> = [];
const askFirst = defineTool('Asks the user before acting', async (ctx) => {
  runtimeAnswers.push(await ctx.requestApproval({ message: 'Go ahead?' }));
  return { ok: true };
});

function Tools() {
  useAI({ tools: { deleteItem, askFirst }, invisible: true });
  return null;
}

const approvalResponses = () => sent.filter(message => message.type === 'tool_approval_response').map(message => message.data);

/** Renders the provider, connects, and sends a message. Returns the run's ids. */
async function startRun() {
  render(
    <UseAIProvider serverUrl="http://localhost:8081" renderChat={false}>
      <Tools />
      <Probe />
    </UseAIProvider>
  );
  await connect();
  await act(async () => {
    await ui.sendMessage('hi');
    await tick();
  });
  const runAgent = sent.find(message => message.type === 'run_agent')!;
  const run = { threadId: runAgent.data.threadId as string, runId: runAgent.data.runId as string };
  await act(async () => {
    emit({ type: 'RUN_STARTED', ...run });
    await tick();
  });
  return run;
}

/** Plays the server asking for approval of a destructiveHint tool call. */
async function requestDeleteApproval() {
  await act(async () => {
    emit({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'deleteItem' });
    emit({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{}' });
    emit({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
    emit({ type: 'TOOL_APPROVAL_REQUEST', toolCallId: 'tc1', toolCallName: 'deleteItem', toolCallArgs: {} });
    await tick();
  });
}

describe('UseAIProvider — approvals outside the run\'s chat', () => {
  useQuietProvider();

  beforeEach(() => {
    deleteRuns = 0;
    runtimeAnswers.length = 0;
  });

  test('rejects a pending approval when the user switches to a new chat, and the run can finish', async () => {
    const run = await startRun();
    await requestDeleteApproval();
    expect(ui.tools.pending.tools).toHaveLength(1);

    await act(async () => {
      await ui.history.create();
      await tick();
    });

    expect(ui.tools.pending.tools).toHaveLength(0);
    expect(approvalResponses()).toEqual([
      { toolCallId: 'tc1', approved: false, reason: 'The user switched to another chat' },
    ]);
    expect(deleteRuns).toBe(0);

    // The server takes the rejection and finishes the run, which frees the composer.
    await act(async () => {
      emit({ type: 'RUN_FINISHED', ...run });
      await tick();
    });
    expect(ui.loading).toBe(false);
  });

  test('sendMessage({ newChat: true }) during a run waits for the run before it opens the new chat, so the approval stays', async () => {
    const run = await startRun();
    await requestDeleteApproval();
    expect(ui.tools.pending.tools).toHaveLength(1);

    // The page sends, not the user: nobody switched away from the run's chat.
    let sending: Promise<void> = Promise.resolve();
    await act(async () => {
      sending = ai.chat.sendMessage('next', { newChat: true, openChat: false });
      await tick(150);
    });

    expect(ai.chat.currentId).toBe(run.threadId);
    expect(ui.tools.pending.tools).toHaveLength(1);
    expect(approvalResponses()).toEqual([]);
    expect(sent.filter(message => message.type === 'run_agent')).toHaveLength(1);

    // Once the run has ended, the new chat is opened and the message goes to it.
    await act(async () => {
      emit({ type: 'RUN_FINISHED', ...run });
      await sending;
      await tick();
    });
    const runAgents = sent.filter(message => message.type === 'run_agent');
    expect(runAgents).toHaveLength(2);
    expect(runAgents[1].data.threadId).not.toBe(run.threadId);
    expect(ai.chat.currentId).toBe(runAgents[1].data.threadId as string);
    expect(runAgents[1].data.messages as unknown[]).toHaveLength(1);
  });

  test('rejects an approval that arrives after the user switched away', async () => {
    await startRun();

    await act(async () => {
      await ui.history.create();
      await tick();
    });
    expect(approvalResponses()).toEqual([]);

    await requestDeleteApproval();

    expect(ui.tools.pending.tools).toHaveLength(0);
    expect(approvalResponses()).toEqual([
      { toolCallId: 'tc1', approved: false, reason: 'The user switched to another chat' },
    ]);
    expect(deleteRuns).toBe(0);
  });

  test('drops the approval unanswered and stops the run when the run\'s chat is deleted', async () => {
    const run = await startRun();
    await requestDeleteApproval();
    expect(ui.tools.pending.tools).toHaveLength(1);
    const deletedChatId = ui.history.currentId!;

    await act(async () => {
      await ui.history.delete(deletedChatId);
      await tick();
    });

    expect(ui.tools.pending.tools).toHaveLength(0);
    // The run is stopped on the server, which rejects what the run waits for there.
    expect(approvalResponses()).toEqual([]);
    expect(aborts()).toEqual([run.runId]);
    expect(deleteRuns).toBe(0);
    // A new chat was opened in place of the deleted one.
    expect(ui.history.currentId).not.toBeNull();
    expect(ui.history.currentId).not.toBe(deletedChatId);
  });

  test('keeps the approval when the run\'s chat is loaded again while shown', async () => {
    const run = await startRun();
    await requestDeleteApproval();

    await act(async () => {
      await ui.history.load(run.threadId);
      await tick();
    });

    expect(ui.tools.pending.tools).toHaveLength(1);
    expect(approvalResponses()).toEqual([]);

    await act(async () => {
      await ui.tools.pending.approveAll();
      await tick();
    });
    expect(deleteRuns).toBe(1);
  });

  test('answers a tool waiting in ctx.requestApproval with not approved', async () => {
    await startRun();
    await act(async () => {
      emit({ type: 'TOOL_CALL_START', toolCallId: 'tc2', toolCallName: 'askFirst' });
      emit({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc2', delta: '{}' });
      emit({ type: 'TOOL_CALL_END', toolCallId: 'tc2' });
      await tick();
    });
    expect(ui.tools.pending.tools).toHaveLength(1);

    await act(async () => {
      await ui.history.create();
      await tick();
    });

    expect(ui.tools.pending.tools).toHaveLength(0);
    expect(runtimeAnswers).toEqual([{ approved: false, reason: 'The user switched to another chat' }]);
  });

  test('drops a pending approval on disconnect, so approving later runs nothing', async () => {
    await startRun();
    await requestDeleteApproval();

    await act(async () => {
      socket.connected = false;
      socketHandlers.get('disconnect')!('transport close');
      await tick();
    });

    expect(ui.tools.pending.tools).toHaveLength(0);
    expect(ui.loading).toBe(false);

    await act(async () => {
      await ui.tools.pending.approveAll();
      await tick();
    });
    expect(deleteRuns).toBe(0);
    expect(approvalResponses()).toEqual([]);
  });
});
