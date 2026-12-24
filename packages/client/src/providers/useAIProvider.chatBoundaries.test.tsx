import React from 'react';
import { describe, test, expect, beforeEach, spyOn } from 'bun:test';
import { render, act, fireEvent } from '@testing-library/react';
import type { ChatRepository } from './chatRepository/types';
import {
  installSocketMock,
  sent,
  RemoteLikeRepository,
  ui,
  ai,
  Probe,
  tick,
  emit,
  runAgents,
  texts,
  connect,
  answer,
  waitFor,
  useQuietProvider,
  isMessageNotAdded,
  seededRepository,
  UseAIProvider,
} from '../../test/chat-repository-test-utils';

installSocketMock();

const { useAI } = await import('../useAI');
const { defineTool } = await import('../defineTool');

// What ends with a repository or with a run, seen through the provider: the tools a run
// calls, the approvals it asks for, the functions of `chat`, what the built-in chat keeps
// itself. And what a send waits for.
describe('UseAIProvider — what ends with a repository or a run, outside the store', () => {
  useQuietProvider();

  let toolSignal: AbortSignal | null = null;
  let releaseSlowTool: () => void = () => {};
  let lateApproval: { approved: boolean; reason?: string } | null = null;
  beforeEach(() => {
    lateApproval = null;
    toolSignal = null;
    releaseSlowTool = () => {};
  });

  const slow = defineTool('Works for a while', async (ctx) => {
    toolSignal = ctx.signal;
    await new Promise<void>((resolve) => { releaseSlowTool = resolve; });
    return { ok: true };
  });
  // Not awaited: a tool that awaits it waits for its own run to end (see docs/chat-lifecycle.md).
  const sendMore = defineTool('Sends another message', () => {
    void ai.chat.sendMessage('from the tool', { openChat: false });
    return { ok: true };
  });

  // Goes on after its run ended, and asks the user then.
  const askLate = defineTool('Asks the user late', async (ctx) => {
    await new Promise<void>((resolve) => { releaseSlowTool = resolve; });
    lateApproval = await ctx.requestApproval({ message: 'Go on?' });
    return { ok: true };
  });

  function Tools() {
    useAI({ tools: { slow, sendMore, askLate }, invisible: true });
    return null;
  }

  function App({ repository, renderChat = false }: { repository: ChatRepository; renderChat?: boolean }) {
    return (
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={renderChat} chatRepository={repository}>
        <Tools />
        <Probe />
      </UseAIProvider>
    );
  }

  async function mountApp(repository: ChatRepository, renderChat = false) {
    const view = render(<App repository={repository} renderChat={renderChat} />);
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    return view;
  }

  /** Both have a chat with the same id, as two users of one backend can. */
  function twoRepositories() {
    const first = new RemoteLikeRepository('first');
    first.seed('shared', ['first question', 'first answer']);
    const second = new RemoteLikeRepository('second');
    second.seed('shared', ['second question', 'second answer']);
    return { first, second };
  }

  /** Sends a message and plays the server starting its run. */
  async function startRun(text = 'hi') {
    await act(async () => {
      await ui.sendMessage(text);
      await tick();
    });
    const run = runAgents().at(-1)!;
    await act(async () => {
      emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
      await tick();
    });
    return run;
  }

  const callTool = (toolCallId: string, name: string) => {
    emit({ type: 'TOOL_CALL_START', toolCallId, toolCallName: name });
    emit({ type: 'TOOL_CALL_ARGS', toolCallId, delta: '{}' });
    emit({ type: 'TOOL_CALL_END', toolCallId });
  };
  const toolResults = () => sent.filter(message => message.type === 'tool_result').map(message => message.data.toolCallId);
  const lastUserText = (run: Record<string, unknown>) => (run.messages as Array<{ role: string; content: unknown }>)
    .filter(message => message.role === 'user').at(-1)?.content;

  // ── What a send waits for ─────────────────────────────────────────────────

  test('a message a tool sends without awaiting it goes out after the tool\'s run, and the call is warned about', async () => {
    const warnings: unknown[] = [];
    const warn = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warnings.push(args[0]); });
    try {
      await mountApp(seededRepository());
      const run = await startRun();

      await act(async () => {
        callTool('tc1', 'sendMore');
        await tick(50);
      });
      expect(toolResults()).toEqual(['tc1']);
      expect(runAgents()).toHaveLength(1);
      expect(warnings.filter(warning => String(warning).includes('sendMessage() was called while a client tool is executing'))).toHaveLength(1);

      await act(async () => {
        emit({ type: 'RUN_FINISHED', threadId: run.threadId, runId: run.runId });
        await tick(150);
      });
      await waitFor(() => runAgents().length === 2, 'the message of the tool');
      expect(lastUserText(runAgents()[1])).toBe('from the tool');
      await answer('done');
      expect(ui.loading).toBe(false);
      expect(texts().slice(-2)).toEqual(['from the tool', 'done']);
    } finally {
      warn.mockRestore();
    }
  });

  for (const next of ['load', 'create'] as const) {
    test(`while a chat never opens a message is rejected, and one sent after the user asked for another chat goes to that chat (${next})`, async () => {
      const repository = seededRepository();
      repository.seed('stuck', ['stuck question'], new Date(500));
      await mountApp(repository);
      const realLoad = repository.loadChat.bind(repository);
      repository.loadChat = id => (id === 'stuck' ? new Promise(() => {}) : realLoad(id));

      let failure: unknown = null;
      await act(async () => {
        void ai.chat.load('stuck').catch(() => {});
        await ui.sendMessage('hello').catch((reason: unknown) => { failure = reason; });
        await tick(30);
      });
      expect(isMessageNotAdded(failure)).toBe(true);
      expect(runAgents()).toHaveLength(0);

      let createdId = '';
      await act(async () => {
        if (next === 'load') await ai.chat.load('older');
        else createdId = await ai.chat.create();
        await ui.sendMessage('hello again');
        await tick(30);
      });
      expect(runAgents()).toHaveLength(1);
      expect(runAgents()[0].threadId).toBe(next === 'load' ? 'older' : createdId);
      expect(texts().at(-1)).toBe('hello again');
    });
  }

  test('a chat asked for while the first chat never opens is opened, and a message goes to it', async () => {
    const repository = seededRepository();
    let stuck = true;
    const realList = repository.listChats.bind(repository);
    repository.listChats = options => (stuck ? new Promise(() => {}) : realList(options));
    render(<App repository={repository} />);
    await connect();
    expect(ai.chat.status).toBe('initializing');

    await act(async () => {
      await ai.chat.load('older');
      await tick();
    });
    expect(ai.chat.status).toBe('ready');
    expect(texts()).toEqual(['older question', 'older answer']);
    await act(async () => {
      await ai.chat.create();
      await ui.sendMessage('hello');
      await tick();
    });
    expect(runAgents()).toHaveLength(1);
    expect(texts()).toEqual(['hello']);
    stuck = false;
  });

  // ── What belongs to a run ─────────────────────────────────────────────────

  test('a tool that is working when its run loses its chat is told to stop, and its result is not sent', async () => {
    const repository = seededRepository();
    await mountApp(repository);
    await startRun();
    await act(async () => {
      callTool('tc1', 'slow');
      await tick();
    });
    expect(toolSignal!.aborted).toBe(false);

    await act(async () => {
      await ai.chat.delete('latest');
      await tick();
    });
    expect(toolSignal!.aborted).toBe(true);
    await act(async () => {
      releaseSlowTool();
      await tick(30);
    });
    expect(toolResults()).toEqual([]);
  });

  // ── What belongs to a repository ──────────────────────────────────────────

  test('the functions of chat handed out under the previous repository do nothing in the new one', async () => {
    const { first, second } = twoRepositories();
    const view = await mountApp(first);
    // As a callback keeps them: a transformer, a tool, an effect that has not run again.
    const before = ai.chat;
    const sendBefore = ui.sendMessage;

    await act(async () => {
      view.rerender(<App repository={second} />);
      await tick(30);
    });
    await waitFor(() => ai.chat.status === 'ready', 'the second repository');

    const outcome = async (calling: () => Promise<unknown>) => {
      let result: unknown;
      await act(async () => {
        result = await calling().then(value => ({ value }), error => ({ error: (error as Error).message }));
        await tick(20);
      });
      return result;
    };
    const closed = { error: 'The chat was closed' };
    expect(await outcome(() => before.updateMetadata({ leaked: true }))).toEqual(closed);
    expect(await outcome(() => before.delete('shared'))).toEqual(closed);
    expect(await outcome(() => before.load('shared'))).toEqual(closed);
    expect(await outcome(() => before.create())).toEqual(closed);
    expect(await outcome(() => before.list())).toEqual(closed);
    expect(await outcome(() => before.get())).toEqual(closed);
    expect(await outcome(() => before.clear())).toEqual(closed);
    let failure: unknown = null;
    await act(async () => {
      failure = await before.sendMessage('to the wrong user').then(() => null, error => error);
      await tick(20);
    });
    expect(isMessageNotAdded(failure)).toBe(true);
    await act(async () => {
      failure = await sendBefore('to the wrong user').then(() => null, error => error);
      await tick(20);
    });
    expect(isMessageNotAdded(failure)).toBe(true);

    // Nothing of it reached the new repository, on screen or stored.
    expect(runAgents()).toHaveLength(0);
    expect(texts()).toEqual(['second question', 'second answer']);
    const stored = second.stored('shared');
    expect(stored.metadata).toBeUndefined();
    expect(stored.messages.map(message => message.content)).toEqual(['second question', 'second answer']);
    expect(first.chats.has('shared')).toBe(true);

    // The functions of this render work.
    expect(await outcome(() => ai.chat.updateMetadata({ mine: true }))).toEqual({ value: undefined });
    expect(second.stored('shared').metadata).toEqual({ mine: true });
  });

  test('the built-in chat keeps nothing of the previous repository: its list of chats and what was typed', async () => {
    const { first, second } = twoRepositories();
    const view = await mountApp(first, true);
    await act(async () => {
      ui.ui.setOpen(true);
      await tick();
    });
    await act(async () => {
      fireEvent.click(view.getByTestId('chat-history-dropdown-button'));
      await tick(30);
    });
    expect(view.queryAllByTestId('chat-history-item').map(item => item.textContent)).toEqual([expect.stringContaining('first question')]);
    const input = view.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'a secret draft' } });
    expect((view.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('a secret draft');

    await act(async () => {
      view.rerender(<App repository={second} renderChat />);
      await tick(30);
    });
    await waitFor(() => ai.chat.status === 'ready', 'the second repository');
    expect(view.queryAllByTestId('chat-history-item')).toEqual([]);
    expect((view.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('');
    expect(view.container.ownerDocument.body.textContent).not.toContain('first question');
  });

  test('a run ends when the server finishes it with the id of its trace', async () => {
    const repository = seededRepository();
    await mountApp(repository);
    const run = await startRun('question');
    await act(async () => {
      emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
      emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'the answer' });
      emit({ type: 'TEXT_MESSAGE_END', messageId: 'm1' });
      // A server that traces: the trace has its own id, and the run keeps the id it was sent with.
      emit({ type: 'RUN_FINISHED', threadId: run.threadId, runId: run.runId, traceId: 'trace-1' });
      await tick();
    });
    expect(ui.loading).toBe(false);
    expect(texts().slice(-2)).toEqual(['question', 'the answer']);
    expect(ui.messages.at(-1)?.traceId).toBe('trace-1');
  });

  test('a tool that goes on after its run ended cannot ask the user anything', async () => {
    const repository = seededRepository();
    const view = await mountApp(repository, true);
    await startRun();
    await act(async () => {
      callTool('tc1', 'askLate');
      await tick();
    });

    await act(async () => {
      await ai.chat.delete('latest');
      await tick();
    });
    await act(async () => {
      releaseSlowTool();
      await tick(30);
    });
    expect(lateApproval).toEqual({ approved: false, reason: 'The run ended before the user answered' });
    expect(ui.tools.pending.tools).toEqual([]);
    expect(view.queryByTestId('tool-approval-dialog')).toBeNull();
    expect(toolResults()).toEqual([]);
  });
});
