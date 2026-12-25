import React from 'react';
import { describe, test, expect, beforeEach } from 'bun:test';
import { render, act, fireEvent } from '@testing-library/react';
import type { ChatRepository } from './chatRepository/types';
import {
  installSocketMock,
  socketHandlers,
  socket,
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
  seededRepository,
  useQuietProvider,
  aborts,
  contents,
  startAnswer,
  endAnswer,
  UseAIProvider,
  isMessageNotAdded,
} from '../../test/chat-repository-test-utils';

installSocketMock();

describe('UseAIProvider — a run, from its message to its end', () => {
  useQuietProvider();

  type RunAgent = Record<string, unknown>;
  /** The text of a message's content, saved or as it went to the model. */
  const plain = (content: unknown): unknown => (Array.isArray(content)
    ? (content as Array<{ type: string; text?: string }>).filter(part => part.type === 'text').map(part => part.text).join('')
    : content);
  const runContents = (run: RunAgent) => (run.messages as Array<{ content: unknown }>).map(message => message.content);
  const runTexts = (run: RunAgent) => runContents(run).map(plain);
  /** The message a run was sent for. The client adds the run's answer to the same array later. */
  const lastUserText = (run: RunAgent) => plain(
    (run.messages as Array<{ role: string; content: unknown }>).filter(message => message.role === 'user').at(-1)?.content
  );
  const shown = () => texts().map(plain);
  /** What the model gets as history: the displayed chat without its notices. */
  const history = () => ui.messages.filter(message => message.displayMode !== 'info').map(message => plain(message.content));
  const disconnect = () => act(async () => {
    socket.connected = false;
    socketHandlers.get('disconnect')!('transport close');
    await tick();
  });
  const photo = () => [{ id: 'a1', file: new File(['x'], 'photo.png', { type: 'image/png' }) }];
  const PHOTO_URL = 'data:image/png;base64,AAAA';

  // A send waits on these: the attachment while it is prepared (the message is not in the
  // chat yet), the forwarded props after the message was added.
  let fileGate: Promise<void> = Promise.resolve();
  let propsGate: Promise<void> = Promise.resolve();
  let propsCalls: Array<{ chatId: string; metadata: unknown }> = [];
  beforeEach(() => {
    fileGate = Promise.resolve();
    propsGate = Promise.resolve();
    propsCalls = [];
  });

  function Held({ repository }: { repository: ChatRepository }) {
    return (
      <UseAIProvider
        serverUrl="http://localhost:8081"
        renderChat={false}
        chatRepository={repository}
        fileUploadConfig={{ backend: { prepareForSend: async () => { await fileGate; return PHOTO_URL; } } }}
        forwardedPropsProvider={async ({ chatId, chat }) => {
          propsCalls.push({ chatId, metadata: chat?.metadata });
          await propsGate;
          return {};
        }}
      >
        <Probe />
      </UseAIProvider>
    );
  }

  async function mountHeld(repository: ChatRepository) {
    const view = render(<Held repository={repository} />);
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    return view;
  }

  /** Makes the next send wait in `phase`. Returns what lets it go on. */
  function hold(phase: 'attachment' | 'props'): () => void {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    if (phase === 'attachment') fileGate = gate; else propsGate = gate;
    return () => {
      fileGate = Promise.resolve();
      propsGate = Promise.resolve();
      release();
    };
  }

  // Where the send of "held" is when it is interrupted:
  // - attachment: its attachment is being prepared. The message is not in the chat.
  // - props: the message is in the chat, the run has not gone to the server.
  // - server: the server is answering.
  const phases = ['attachment', 'props', 'server'] as const;
  const interruptions = ['disconnect', 'reconnect', 'repository', 'delete', 'stop', 'send'] as const;
  /** Whether "held" ends up as a run on the server, and whether its send says "not added". */
  const outcome = (phase: typeof phases[number], interruption: typeof interruptions[number]) => ({
    runs: phase === 'server' || interruption === 'send' ? 1 : 0,
    notAdded: phase === 'attachment' && interruption !== 'send',
  });

  for (const phase of phases) {
    for (const interruption of interruptions) {
      test(`a send interrupted while "${phase}" by "${interruption}" leaves one consistent chat`, async () => {
        const first = seededRepository();
        const second = new RemoteLikeRepository('second');
        second.seed('second-chat', ['second question', 'second answer']);
        const release = phase === 'server' ? () => {} : hold(phase);
        const view = await mountHeld(first);

        let held: Promise<unknown> = Promise.resolve(null);
        await act(async () => {
          held = ui.sendMessage('held', phase === 'attachment' ? photo() : undefined).then(() => null, error => error);
          await tick();
        });
        const serverRun = phase === 'server' ? await startAnswer('partial') : null;

        let other: Promise<unknown> = Promise.resolve(null);
        if (interruption === 'disconnect') {
          expect(ui.loading).toBe(true);
          await disconnect();
          // The run is over with the connection, before its send goes on.
          expect(ui.loading).toBe(false);
        } else if (interruption === 'reconnect') {
          await disconnect();
          await connect();
        } else if (interruption === 'repository') {
          await act(async () => {
            view.rerender(<Held repository={second} />);
            await tick();
          });
        } else if (interruption === 'delete') {
          await act(async () => {
            void ai.chat.delete('latest').catch(() => {});
            await tick();
          });
        } else if (interruption === 'stop') {
          await act(async () => {
            ui.stopRun();
            await tick();
          });
          // The run is over at once: before its send goes on, and before the server answers.
          expect(ui.loading).toBe(false);
          if (serverRun) expect(aborts()).toEqual([serverRun.runId]);
          // What it had answered is in the chat, with a notice. The notice also when the
          // run had not gone out, so the message is not left alone.
          if (phase !== 'attachment') {
            expect(shown().slice(-2)).toEqual([phase === 'server' ? 'partial' : 'held', 'Generation stopped. You can continue the conversation.']);
          }
        } else {
          await act(async () => {
            other = ui.sendMessage('other').then(() => null, error => error);
            await tick();
          });
        }

        let failure: unknown = null;
        await act(async () => {
          release();
          // The server lost the run with the connection. Otherwise it ends it: stopped when
          // the client asked for that, else finished.
          if (serverRun && interruption !== 'disconnect' && interruption !== 'reconnect') endAnswer(serverRun);
          failure = await held;
          await tick(20);
        });
        if (interruption === 'send') {
          if (phase !== 'server') {
            await waitFor(() => runAgents().length === 1, 'the held send');
            await answer('held answer');
          }
          await waitFor(() => runAgents().length === 2, 'the other send');
          await answer('other answer');
          expect(await other).toBeNull();
        }
        if (interruption === 'disconnect') await connect();
        await waitFor(() => ai.chat.status === 'ready' && !ui.loading, 'the chat to be idle');

        const want = outcome(phase, interruption);
        expect(isMessageNotAdded(failure)).toBe(want.notAdded);
        // A send the user stopped before it went out says so, and is not shown as a failure.
        if (interruption === 'stop') expect((failure as Error | null)?.name).toBe(phase === 'server' ? undefined : 'AbortError');
        expect(runAgents().filter(run => lastUserText(run) === 'held').length).toBe(want.runs);
        expect(shown().filter(text => text === 'held').length).toBeLessThanOrEqual(1);
        if (want.notAdded) expect(shown()).not.toContain('held');
        // A lost connection leaves no error in the chat for a message that is not in it.
        if (phase === 'attachment' && interruption === 'disconnect') {
          expect(shown()).toEqual(['latest question', 'latest answer']);
        }
        // A message that is in the chat is not left without an answer or an error under it.
        if (shown().includes('held')) expect(shown().at(-1)).not.toBe('held');

        // The next send is one run, in the displayed chat, with that chat's messages as history.
        const before = history();
        const runsBefore = runAgents().length;
        await act(async () => {
          await ui.sendMessage('follow-up');
          await tick();
        });
        expect(runAgents().length).toBe(runsBefore + 1);
        const followUp = runAgents()[runsBefore];
        expect(followUp.threadId).toBe(ui.history.currentId);
        expect(runTexts(followUp)).toEqual([...before, 'follow-up']);
        await answer('follow-up answer');
        expect(shown().slice(-2)).toEqual(['follow-up', 'follow-up answer']);
        expect(ui.loading).toBe(false);

        await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
        const storedHeld = [...first.chats.values(), ...second.chats.values()]
          .flatMap(chat => chat.messages)
          .filter(message => plain(message.content) === 'held').length;
        expect(storedHeld).toBeLessThanOrEqual(1);
        if (want.notAdded) expect(storedHeld).toBe(0);
      });
    }
  }

  // However a run ends, it ends: the next message is not held back.
  const waysToEnd = ['finishing', 'a server error', 'the user stopping it', 'a failed attachment'] as const;
  for (const ending of waysToEnd) {
    test(`after a run that ended by "${ending}", the next send goes out`, async () => {
      const repository = seededRepository();
      if (ending === 'a failed attachment') {
        fileGate = Promise.reject(new Error('upload failed'));
        fileGate.catch(() => {});
      }
      await mountHeld(repository);

      let failure: unknown = null;
      await act(async () => {
        failure = await ui.sendMessage('first', ending === 'a failed attachment' ? photo() : undefined).then(() => null, error => error);
        await tick();
      });
      if (ending === 'a failed attachment') {
        // The run ended before its message was added, and nothing went to the server.
        expect(isMessageNotAdded(failure)).toBe(true);
        expect(runAgents()).toHaveLength(0);
      } else {
        expect(failure).toBeNull();
        const run = await startAnswer('partial');
        expect(ui.loading).toBe(true);
        await act(async () => {
          if (ending === 'a server error') {
            emit({ type: 'RUN_ERROR', message: 'UNKNOWN_ERROR' });
          } else {
            if (ending === 'the user stopping it') ui.stopRun();
            endAnswer(run);
          }
          await tick();
        });
        if (ending === 'the user stopping it') expect(aborts()).toEqual([run.runId]);
      }
      expect(ui.loading).toBe(false);

      fileGate = Promise.resolve();
      const runsBefore = runAgents().length;
      await act(async () => {
        await ui.sendMessage('next');
        await tick();
      });
      expect(runAgents().length).toBe(runsBefore + 1);
      expect(lastUserText(runAgents()[runsBefore])).toBe('next');
      await answer('next answer');
      expect(shown().slice(-2)).toEqual(['next', 'next answer']);
      expect(ui.loading).toBe(false);
    });
  }

  test('a send that was held back does not go out as a second run after a later send to the same chat', async () => {
    const repository = seededRepository();
    const release = hold('props');
    await mountHeld(repository);

    let held: Promise<unknown> = Promise.resolve(null);
    await act(async () => {
      held = ui.sendMessage('A').then(() => null, error => error);
      await tick();
    });
    await disconnect();
    await connect();
    // B is another run of the same chat. Its props are not held.
    const releaseA = release;
    propsGate = Promise.resolve();
    await act(async () => {
      await ui.sendMessage('B');
      await tick();
    });
    expect(runAgents().length).toBe(1);
    expect(ui.loading).toBe(true);

    let failure: unknown = null;
    await act(async () => {
      releaseA();
      failure = await held;
      await tick();
    });

    // A neither sends a run nor ends B's.
    expect((failure as Error).message).toBe('The connection was lost');
    expect(runAgents().length).toBe(1);
    expect(ui.loading).toBe(true);
    await answer('B answer');
    expect(shown()).toEqual([
      'latest question',
      'latest answer',
      'A',
      'The connection was lost. Please send your message again.',
      'B',
      'B answer',
    ]);
    expect(ui.loading).toBe(false);
  });

  test('an attachment embedded in a message still goes to the model with the chat\'s later messages', async () => {
    const repository = seededRepository();
    await mountHeld(repository);
    await act(async () => {
      await ui.sendMessage('what is this?', photo());
      await tick();
    });
    const sentWithPhoto = runContents(runAgents()[0]).at(-1);
    expect(JSON.stringify(sentWithPhoto)).toContain(PHOTO_URL);
    await answer('a photo');

    await act(async () => {
      await ui.sendMessage('and the corner?');
      await tick();
    });
    const second = runAgents()[1];
    expect(runTexts(second)).toEqual(['latest question', 'latest answer', 'what is this?', 'a photo', 'and the corner?']);
    expect(runContents(second)[2]).toEqual(sentWithPhoto);
    await answer('the corner');

    // The repository holds the attachment by name only, so a chat that is read from it
    // again (here: after another chat was viewed) goes to the model without the attachment.
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    expect(JSON.stringify(repository.stored('latest'))).not.toContain(PHOTO_URL);
    await act(async () => {
      await ai.chat.load('older');
      await ai.chat.load('latest');
      await ui.sendMessage('once more');
      await tick();
    });
    const third = runAgents()[2];
    expect(runTexts(third).slice(2)).toEqual(['what is this?', 'a photo', 'and the corner?', 'the corner', 'once more']);
    expect(JSON.stringify(runContents(third))).not.toContain(PHOTO_URL);
  });

  test('sendMessage({ newChat: true }) without attachments runs in the new chat, with its metadata', async () => {
    const repository = seededRepository();
    await mountHeld(repository);

    await act(async () => {
      await ai.chat.sendMessage('start here', { newChat: true, metadata: { feature: 'ocr' }, openChat: false });
      await tick();
    });

    const created = ui.history.currentId!;
    expect(created).not.toBe('latest');
    expect(runAgents().length).toBe(1);
    expect(runAgents()[0].threadId).toBe(created);
    expect(runTexts(runAgents()[0])).toEqual(['start here']);
    expect(propsCalls).toEqual([{ chatId: created, metadata: { feature: 'ocr' } }]);
    await answer('started');
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
    expect(contents(repository.stored(created))).toEqual(['start here', 'started']);
    expect(repository.stored(created).metadata).toEqual({ feature: 'ocr' });
    expect(contents(repository.stored('latest'))).toEqual(['latest question', 'latest answer']);
  });

  test('a message sent after the chat was cleared goes out without the cleared messages', async () => {
    const repository = seededRepository();
    await mountHeld(repository);
    await act(async () => {
      await ui.sendMessage('first');
      await tick();
    });
    await answer('first answer');

    await act(async () => {
      await ai.chat.clear();
      await ui.sendMessage('fresh');
      await tick();
    });

    expect(runTexts(runAgents()[1])).toEqual(['fresh']);
  });

  /** A run as the model gets it: each message's role, whether it calls tools, and its text. */
  const roles = (run: RunAgent) => (run.messages as Array<{ role: string; content: unknown; toolCalls?: unknown[] }>)
    .map(message => `${message.role}${message.toolCalls ? '+toolCalls' : ''}:${plain(message.content)}`);
  /** Plays the server for a run that starts, calls a tool that the server runs, and finishes that step. */
  const toolStep = (run: RunAgent) => {
    emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
    emit({ type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'deleteItem' });
    emit({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{"id":7}' });
    emit({ type: 'TOOL_CALL_END', toolCallId: 'tc1' });
    emit({ type: 'TOOL_CALL_RESULT', toolCallId: 'tc1', messageId: 'tr1', content: '{"deleted":7}' });
    emit({ type: 'STEP_FINISHED', stepName: 'step-1' });
  };
  const TOOL_STEP = ['user:delete 7', 'assistant+toolCalls:', 'tool:{"deleted":7}'];

  // A tool that ran has changed the page. However the run ends after that, the model sees
  // the call and its result on the chat's next run.
  const endings: Array<{ name: string; end: (run: RunAgent) => void | Promise<void>; after: string[] }> = [
    {
      name: 'answers',
      end: (run) => {
        emit({ type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' });
        emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'done' });
        emit({ type: 'TEXT_MESSAGE_END', messageId: 'm' });
        emit({ type: 'RUN_FINISHED', threadId: run.threadId, runId: run.runId });
      },
      after: ['assistant:done'],
    },
    {
      name: 'fails',
      end: () => emit({ type: 'RUN_ERROR', message: 'API_OVERLOADED' }),
      after: ['assistant:The AI service is currently experiencing high demand. Please try again in a moment.'],
    },
    {
      name: 'finishes without saying anything',
      end: run => emit({ type: 'RUN_FINISHED', threadId: run.threadId, runId: run.runId }),
      after: [],
    },
    {
      name: 'is stopped',
      end: () => ui.stopRun(),
      after: [],
    },
    {
      // Two saves end this run (the text, then the notice): the steps go in once.
      name: 'is stopped while it answers',
      end: () => {
        emit({ type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' });
        emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'half' });
        ui.stopRun();
      },
      after: ['assistant:half'],
    },
    {
      name: 'loses its connection',
      end: async () => {
        socket.connected = false;
        socketHandlers.get('disconnect')!('transport close');
        await tick();
        socket.connected = true;
        socketHandlers.get('connect')!();
      },
      after: ['assistant:The connection was lost. Please send your message again.'],
    },
  ];
  for (const ending of endings) {
    test(`a tool call that ran is in the next run's history when the run ${ending.name}`, async () => {
      const repository = seededRepository();
      await mountHeld(repository);
      await act(async () => {
        await ui.sendMessage('delete 7');
        await tick();
      });
      const run = runAgents()[0];
      await act(async () => {
        toolStep(run);
        await ending.end(run);
        await tick();
      });
      expect(ui.loading).toBe(false);

      await act(async () => {
        await ui.sendMessage('next');
        await tick();
      });
      expect(roles(runAgents()[1]).slice(2)).toEqual([...TOOL_STEP, ...ending.after, 'user:next']);
      // And the same after the chat is read from the repository again.
      await answer('ok');
      await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');
      const stored = repository.stored('latest').messages.filter(message => message.displayMode !== 'info');
      expect(stored.map(message => `${message.role}${message.toolCalls ? '+toolCalls' : ''}:${plain(message.content)}`).slice(2))
        .toEqual([...TOOL_STEP, ...ending.after, 'user:next', 'assistant:ok']);
    });
  }

  test('the delete button of the built-in chat opens one new chat, and a message sent meanwhile stays on screen', async () => {
    const repository = seededRepository();
    globalThis.confirm = () => true;
    const view = render(
      <UseAIProvider serverUrl="http://localhost:8081" chatRepository={repository}>
        <Probe />
      </UseAIProvider>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');
    await act(async () => {
      ui.ui.setOpen(true);
    });
    repository.delayMs = 30;

    await act(async () => {
      fireEvent.click(view.getByTestId('delete-chat-button'));
      // Sent while the chat is being deleted: it goes to the chat that replaces it.
      await ui.sendMessage('to the new chat');
      await tick(100);
    });

    const created = [...repository.chats.keys()].filter(id => id !== 'older');
    expect(created).toEqual([ui.history.currentId!]);
    expect(shown()).toEqual(['to the new chat']);
    expect(runAgents()[0].threadId).toBe(ui.history.currentId);
  });

  test('an event that is not of the run in flight neither ends it nor is saved in its chat', async () => {
    const repository = seededRepository();
    let release: () => void = () => {};
    const props = new Promise<void>((resolve) => { release = resolve; });
    render(
      <UseAIProvider
        serverUrl="http://localhost:8081"
        renderChat={false}
        chatRepository={repository}
        forwardedPropsProvider={async () => { await props; return {}; }}
      >
        <Probe />
      </UseAIProvider>
    );
    await connect();
    await waitFor(() => ai.chat.status === 'ready', 'the first chat');

    let sending: Promise<void> = Promise.resolve();
    await act(async () => {
      sending = ui.sendMessage('more');
      await tick();
      // The run is not sent yet: nothing the server says can be about it.
      emit({ type: 'RUN_ERROR', message: 'UNKNOWN_ERROR' });
      await tick();
    });
    expect(ui.loading).toBe(true);
    expect(texts()).toEqual(['latest question', 'latest answer', 'more']);

    await act(async () => {
      release();
      await sending;
      await tick();
    });
    expect(runAgents()).toHaveLength(1);
    const run = runAgents()[0];
    await act(async () => {
      // The end of another run does not end this one.
      emit({ type: 'RUN_FINISHED', threadId: run.threadId, runId: 'another-run' });
      await tick();
    });
    expect(ui.loading).toBe(true);

    await answer('done');
    expect(ui.loading).toBe(false);
    expect(texts()).toEqual(['latest question', 'latest answer', 'more', 'done']);
  });
});
