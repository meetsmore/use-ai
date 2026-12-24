import React from 'react';
import { describe, test, expect } from 'bun:test';
import { act, render } from '@testing-library/react';
import { z } from 'zod';
import type { Chat, ChatRepository } from './chatRepository/types';
import {
  installSocketMock,
  sent,
  socket,
  socketHandlers,
  ui,
  ai,
  Probe,
  tick,
  emit,
  runAgents,
  texts,
  connect,
  waitFor,
  aborts,
  RemoteLikeRepository,
  seededRepository,
  useQuietProvider,
  contents,
  endAnswer,
  UseAIProvider,
} from '../../test/chat-repository-test-utils';

installSocketMock();

const { useAI } = await import('../useAI');
const { defineTool } = await import('../defineTool');

describe('UseAIProvider — what always holds, in a random sequence of operations', () => {
  useQuietProvider();

  /** A small seeded generator, so a failing sequence can be run again. */
  function random(seed: number) {
    let state = seed;
    return () => {
      state = (state + 0x6D2B79F5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** The text of a message, whatever form its content has. */
  const plain = (content: unknown): string => (typeof content === 'string' ? content : JSON.stringify(content));

  type Operation = 'send' | 'failing send' | 'create' | 'load' | 'delete' | 'failing delete' | 'clear' | 'metadata'
    | 'repository' | 'disconnect' | 'abort' | 'kept function';
  const operations: Operation[] = [
    'send', 'send', 'send', 'failing send', 'create', 'load', 'load', 'delete', 'failing delete', 'clear', 'metadata',
    'repository', 'repository', 'disconnect', 'abort', 'kept function', 'kept function',
  ];

  /** Which repository was in use, and for which run, each time the page's tool ran. */
  let toolRuns: Array<{ runId: string; inUse: number }> = [];
  let inUse = 0;
  const record = defineTool('Records a call', z.object({ runId: z.string() }), (input) => {
    toolRuns.push({ runId: input.runId, inUse: rendered });
    return { ok: true };
  });
  function Tools() {
    useAI({ tools: { record }, invisible: true });
    return null;
  }
  /**
   * The repository of the render that `ui` and `ai` are from. A change of repository asked
   * for inside an act() scope is rendered when the scope ends: an operation made before that
   * still belongs to the previous repository.
   */
  let rendered = 0;
  function Rendered({ index }: { index: number }) {
    rendered = index;
    return null;
  }
  function App({ repository, index }: { repository: ChatRepository; index: number }) {
    return (
      <UseAIProvider serverUrl="http://localhost:8081" renderChat={false} chatRepository={repository}>
        <Tools />
        <Probe />
        <Rendered index={index} />
      </UseAIProvider>
    );
  }

  /**
   * `immediate`: the repository answers without a timer, as LocalStorageChatRepository does,
   * so two calls made together finish in the same tick.
   */
  async function sequence(seed: number, steps: number, immediate: boolean) {
    const next = random(seed);
    const pick = <T,>(items: T[]): T => items[Math.floor(next() * items.length)];
    const log: string[] = [];
    // Two repositories with chats of the same ids, as two users of one backend can have.
    const other = new RemoteLikeRepository('other');
    other.seed('older', ['other older question', 'other older answer'], new Date(1000));
    other.seed('latest', ['other latest question', 'other latest answer'], new Date(2000));
    const repositories = [seededRepository(), other];
    let failDelete = false;
    for (const each of repositories) {
      each.seed('third', [`${each === other ? 'other ' : ''}third question`, 'third answer'], new Date(500));
      each.deleteChat = async (id) => {
        const fail = failDelete;
        failDelete = false;
        await tick(each.delayMs);
        if (fail) throw new Error('delete failed');
        each.chats.delete(id);
      };
    }
    toolRuns = [];
    inUse = 0;
    let repository = repositories[inUse];
    const view = render(<App repository={repository} index={inUse} />);
    await connect();
    await waitFor(() => ai.chat.status !== 'initializing', 'the first chat');
    for (const each of repositories) {
      each.delayMs = immediate ? 0 : 8;
      if (immediate) {
        each.loadChat = async (id) => {
          const chat = each.chats.get(id);
          return chat ? structuredClone(chat) : null;
        };
      }
    }

    let sentCount = 0;
    const accepted: string[] = [];
    /** The repository that was in use when each message was sent. */
    const sentUnder = new Map<string, number>();
    const served = new Set<unknown>();
    /** `ai.chat` as a callback keeps it from an earlier render, with the repository of that render. */
    let kept = { chat: ai.chat, from: rendered };
    /** Runs that were told to call the page's tool after they were stopped. */
    const calledAfterStop = new Set<unknown>();
    /** Ids the test has seen: a chat that is not there anymore is a target too. */
    const knownIds = ['latest', 'older', 'third'];

    const start = (operation: Operation): Promise<unknown> => {
      const target = pick([...knownIds, ui.history.currentId ?? 'latest']);
      switch (operation) {
        case 'send': {
          const text = `message ${++sentCount}`;
          log.push(`send ${text}`);
          sentUnder.set(text, rendered);
          return ui.sendMessage(text).then(() => accepted.push(text), () => {});
        }
        case 'failing send': {
          // The saves fail until the user asks to save again (see settle).
          repositories[rendered].failSaves = true;
          const text = `message ${++sentCount}`;
          log.push(`failing send ${text}`);
          sentUnder.set(text, rendered);
          return ui.sendMessage(text).then(() => accepted.push(text), () => {});
        }
        case 'repository': {
          inUse = 1 - inUse;
          repository = repositories[inUse];
          log.push(`repository ${inUse}`);
          view.rerender(<App repository={repository} index={inUse} />);
          return Promise.resolve();
        }
        case 'disconnect': {
          log.push('disconnect');
          // The server loses the runs it had with the connection.
          for (const run of runAgents()) served.add(run.runId);
          socket.connected = false;
          socketHandlers.get('disconnect')!('transport close');
          return tick(4).then(() => {
            socket.connected = true;
            socketHandlers.get('connect')!();
          });
        }
        case 'kept function': {
          // Whatever it does, it does it in the repository it is from.
          log.push(`kept function of ${kept.from}`);
          return kept.chat.updateMetadata({ keptFrom: kept.from }).catch(() => {});
        }
        case 'abort': {
          log.push('abort');
          ui.stopRun();
          return Promise.resolve();
        }
        case 'create':
          log.push('create');
          return ai.chat.create().then(id => knownIds.push(id));
        case 'load':
          log.push(`load ${target}`);
          return ai.chat.load(target).catch(() => {});
        case 'failing delete':
          failDelete = true;
          log.push(`failing delete ${target}`);
          return ai.chat.delete(target).catch(() => {});
        case 'delete':
          log.push(`delete ${target}`);
          return ai.chat.delete(target).catch(() => {});
        case 'clear':
          log.push('clear');
          return ai.chat.clear();
        case 'metadata':
          log.push('metadata');
          return ai.chat.updateMetadata({ step: log.length }).catch(() => {});
      }
    };

    /** Plays the server for every run that has gone out, until nothing is in progress. */
    const settle = async (pending: Array<Promise<unknown>>) => {
      let done = false;
      void Promise.all(pending).then(() => { done = true; });
      for (let waited = 0; ; waited += 5) {
        if (waited > 3000) throw new Error(`Seed ${seed} did not settle after: ${log.join(' | ')}`);
        const run = runAgents().find(sentRun => !served.has(sentRun.runId));
        if (run) {
          served.add(run.runId);
          const question = plain((run.messages as Array<{ content: unknown }>).at(-1)!.content);
          const toolCallId = `tool-${run.runId}`;
          const callsTool = next() < 0.4;
          if (callsTool) {
            // Also for a run that was stopped: the server may not have seen that yet.
            const stopped = aborts().includes(run.runId);
            if (stopped) calledAfterStop.add(run.runId);
            await act(async () => {
              emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
              emit({ type: 'TOOL_CALL_START', toolCallId, toolCallName: 'record' });
              emit({ type: 'TOOL_CALL_ARGS', toolCallId, delta: JSON.stringify({ runId: run.runId }) });
              emit({ type: 'TOOL_CALL_END', toolCallId });
              const answered = () => sent.some(message => message.type === 'tool_result' && message.data.toolCallId === toolCallId);
              for (let waited = 0; !stopped && !answered() && waited < 60; waited += 3) await tick(3);
              emit({ type: 'STEP_FINISHED', stepName: 'step-1' });
            });
          }
          await act(async () => {
            if (!callsTool) emit({ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId });
            emit({ type: 'TEXT_MESSAGE_START', messageId: `${run.runId}-m`, role: 'assistant' });
            emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: `${run.runId}-m`, delta: `answer to ${question}` });
            await tick(3);
            endAnswer(run);
            await tick(3);
          });
          continue;
        }
        if (done && !ui.loading && ai.chat.status === 'ready' && ai.chat.saveStatus === 'saved') return;
        if (done && !ui.loading && ai.chat.saveStatus === 'error') {
          repository.failSaves = false;
          await act(async () => { ai.chat.retrySave(); await tick(5); });
          continue;
        }
        await act(async () => { await tick(5); });
      }
    };

    for (let step = 0; step < steps; step++) {
      const first = pick(operations);
      let second = pick(operations);
      // Clearing the chat of a run in flight is not covered: its answer is then added to the cleared chat.
      const sends = (operation: Operation) => operation === 'send' || operation === 'failing send';
      while ((sends(first) || sends(second)) && [first, second].includes('clear')) second = pick(operations);
      const pending: Array<Promise<unknown>> = [];
      if (next() < 0.5) kept = { chat: ai.chat, from: rendered };
      await act(async () => {
        pending.push(start(first));
        await tick(3);
        pending.push(start(second));
        await tick(3);
      });
      await settle(pending);
      for (const each of repositories) each.failSaves = false;
      const after = `seed ${seed}${immediate ? ' (immediate)' : ''}, after: ${log.join(' | ')}`;

      // Screen: a chat is displayed, it is in memory, and the screen shows its messages.
      const displayedId = ui.history.currentId;
      expect({ after, displayedId: displayedId !== null }).toEqual({ after, displayedId: true });
      const inMemory = await ai.chat.get();
      expect({ after, id: inMemory?.id }).toEqual({ after, id: displayedId! });
      expect({ after, screen: texts() }).toEqual({ after, screen: contents(inMemory!) });

      // Repository copy: with every save finished, it is the chat in memory.
      // New chat: a chat without a message that was never saved is not in the repository.
      const stored = repository.chats.get(displayedId!);
      expect({ after, repository: stored ? contents(stored) : [] }).toEqual({ after, repository: texts() });
      // A new chat that has no message yet has its metadata in memory only.
      if (stored) expect({ after, metadata: stored.metadata ?? {} }).toEqual({ after, metadata: inMemory!.metadata ?? {} });

      // Nothing of one repository is in the other: a message, an answer, a tool call.
      const owner = (content: string): number | undefined => {
        const text = content.startsWith('answer to ') ? content.slice('answer to '.length) : content;
        return sentUnder.get(text);
      };
      repositories.forEach((each, index) => {
        for (const chat of each.chats.values()) {
          const keptFrom = chat.metadata?.keptFrom;
          if (keptFrom !== undefined) expect({ after, chat: chat.id, keptFrom }).toEqual({ after, chat: chat.id, keptFrom: index });
          for (const content of contents(chat).map(plain)) {
            const sentIn = owner(content);
            if (sentIn !== undefined) expect({ after, content, storedIn: index }).toEqual({ after, content, storedIn: sentIn });
          }
        }
      });
      for (const content of texts().map(plain)) {
        const sentIn = owner(content);
        if (sentIn !== undefined) expect({ after, content, shownIn: inUse }).toEqual({ after, content, shownIn: sentIn });
      }
      // The client adds what the run produces to the same array: the run's message is the last user message.
      const runOwner = new Map(runAgents().map(run => [
        run.runId,
        sentUnder.get(plain((run.messages as Array<{ role: string; content: unknown }>).filter(message => message.role === 'user').at(-1)!.content)),
      ]));
      for (const toolRun of toolRuns) {
        expect({ after, toolRun, owner: runOwner.get(toolRun.runId) }).toEqual({ after, toolRun, owner: toolRun.inUse });
        expect({ after, toolRun, calledAfterStop: calledAfterStop.has(toolRun.runId) }).toEqual({ after, toolRun, calledAfterStop: false });
      }
      // No approval or tool is left from a run that is over.
      expect({ after, approvals: ui.tools.pending.tools.length, executing: ui.tools.executing }).toEqual({ after, approvals: 0, executing: null });
      expect({ after, listed: (await ai.chat.list()).map(chat => chat.id).sort() })
        .toEqual({ after, listed: [...repository.chats.keys()].sort() });

      // Run: a message is in one chat at most, and an answer is right after its question.
      const everything = repositories.flatMap(each => [...each.chats.values()]).flatMap(chat => contents(chat).map(plain));
      for (const text of accepted) {
        expect({ after, text, copies: everything.filter(content => content === text).length <= 1 }).toEqual({ after, text, copies: true });
      }
      // A tool step of the run may be between the two.
      const questionBefore = (chat: Chat, index: number) => plain(
        chat.messages.slice(0, index).filter(message => message.role === 'user').at(-1)?.content
      );
      for (const chat of repositories.flatMap(each => [...each.chats.values()])) {
        chat.messages.forEach((message, index) => {
          const content = plain(message.content);
          if (!content.startsWith('answer to ')) return;
          expect({ after, chat: chat.id, answer: content, question: questionBefore(chat, index) })
            .toEqual({ after, chat: chat.id, answer: content, question: content.slice('answer to '.length) });
        });
      }

      // One run at a time: none is left in flight, and none was sent twice.
      expect({ after, loading: ui.loading }).toEqual({ after, loading: false });
      const sentTexts = runAgents().map(run => plain((run.messages as Array<{ content: unknown }>).at(-1)!.content));
      expect({ after, sentTwice: sentTexts.length !== new Set(sentTexts).size }).toEqual({ after, sentTwice: false });
    }
  }

  for (let seed = 1; seed <= 30; seed++) {
    test(`sequence ${seed}`, async () => {
      await sequence(seed, 8, false);
    });
    test(`sequence ${seed}, with a repository that answers at once`, async () => {
      await sequence(seed, 8, true);
    });
  }
});
