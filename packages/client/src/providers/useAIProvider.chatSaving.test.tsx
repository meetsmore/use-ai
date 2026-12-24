import React from 'react';
import { describe, test, expect } from 'bun:test';
import { render, act, fireEvent } from '@testing-library/react';
import {
  installSocketMock,
  RemoteLikeRepository,
  ui,
  ai,
  Probe,
  tick,
  runAgents,
  texts,
  connect,
  mount,
  answer,
  waitFor,
  useQuietProvider,
  UseAIProvider,
} from '../../test/chat-repository-test-utils';

installSocketMock();

describe('UseAIProvider — saving chats to a slow or failing repository', () => {
  useQuietProvider();

  test('keeps the answer on screen and reports the failure when saving it fails, and saves it on retry', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const chatId = ui.history.currentId!;

    repository.failSaves = true;
    await act(async () => {
      await ui.sendMessage('question');
      await tick();
    });
    await answer('the answer');

    expect(texts()).toEqual(['question', 'the answer']);
    expect(ai.chat.saveStatus).toBe('error');
    expect(ai.chat.saveError).toBeInstanceOf(Error);
    expect(repository.chats.has(chatId)).toBe(false);

    repository.failSaves = false;
    await act(async () => {
      ai.chat.retrySave();
      await tick();
    });

    expect(ai.chat.saveStatus).toBe('saved');
    expect(ai.chat.saveError).toBeNull();
    expect(texts()).toEqual(['question', 'the answer']);
    expect(repository.stored(chatId).messages.map(message => message.content)).toEqual(['question', 'the answer']);
  });

  test('shows a notice with a retry button in the built-in chat when a save fails', async () => {
    const repository = new RemoteLikeRepository('repo');
    const screen = render(
      <UseAIProvider serverUrl="http://localhost:8081" chatRepository={repository}>
        <Probe />
      </UseAIProvider>
    );
    await connect();
    const chatId = ui.history.currentId!;
    await act(async () => {
      ui.ui.setOpen(true);
    });
    expect(screen.queryByTestId('chat-save-error')).toBeNull();

    repository.failSaves = true;
    await act(async () => {
      await ui.sendMessage('question');
      await tick();
    });
    await answer('the answer');
    expect(screen.getByTestId('chat-save-error').textContent).toContain('This chat could not be saved.');

    repository.failSaves = false;
    await act(async () => {
      fireEvent.click(screen.getByTestId('chat-save-error-retry'));
      await tick();
    });

    expect(screen.queryByTestId('chat-save-error')).toBeNull();
    expect(repository.stored(chatId).messages.map(message => message.content)).toEqual(['question', 'the answer']);
  });

  test('sends the run without waiting for the repository to save the message', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const chatId = ui.history.currentId!;

    repository.delayMs = 200;
    await act(async () => {
      await ui.sendMessage('question');
    });

    expect(runAgents().length).toBe(1);
    expect(texts()).toEqual(['question']);
    expect(ai.chat.saveStatus).toBe('saving');
    expect(repository.chats.has(chatId)).toBe(false);

    await waitFor(() => ai.chat.saveStatus === 'saved', 'the save');
    expect(repository.stored(chatId).messages.map(message => message.content)).toEqual(['question']);
  });

  test('keeps the answer, the feedback and the metadata when they are saved right after each other', async () => {
    const repository = new RemoteLikeRepository('repo');
    await mount(repository);
    const chatId = ui.history.currentId!;

    // Slow enough that each save is still running when the next change is made.
    repository.delayMs = 30;
    await act(async () => {
      await ui.sendMessage('question');
    });
    await answer('the answer');
    const answerMessage = ui.messages[1];
    await act(async () => {
      ui.feedback!.submit(answerMessage.id, 'trace', 'upvote');
      void ai.chat.updateMetadata({ step: 'reviewed' });
    });
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');

    expect(ui.messages[1].feedback).toBe('upvote');
    // What a reload would read.
    const stored = repository.stored(chatId);
    expect(stored.messages.map(message => [message.content, message.feedback])).toEqual([
      ['question', undefined],
      ['the answer', 'upvote'],
    ]);
    expect(stored.metadata).toEqual({ step: 'reviewed' });
    expect(stored.title).toBe('question');
  });

  test('clears the chat in memory first, so a save that is still running does not bring the messages back', async () => {
    const repository = new RemoteLikeRepository('repo');
    repository.seed('old', ['hi', 'hello']);
    await mount(repository);
    expect(texts()).toEqual(['hi', 'hello']);

    repository.delayMs = 30;
    await act(async () => {
      await ui.sendMessage('more');
      await ai.chat.clear();
    });
    expect(texts()).toEqual([]);
    await waitFor(() => ai.chat.saveStatus === 'saved', 'the saves');

    expect(repository.stored('old').messages).toEqual([]);
    expect((await ai.chat.get())!.messages).toEqual([]);
  });
});
