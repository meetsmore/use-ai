import React from 'react';
import { describe, test, expect, spyOn, beforeEach, afterEach } from 'bun:test';
import { act, fireEvent, render } from '@testing-library/react';
import { UseAIChatPanel } from './UseAIChatPanel';
import { markMessageNotAdded, runStoppedError } from '../utils/sendErrors';
import type { FileAttachment, FileUploadConfig } from '../fileUpload/types';
import type { ChatComposerSlotProps } from './chatSlots/types';

const fileUploadConfig: FileUploadConfig = { acceptedTypes: ['application/pdf'] };
const pdf = () => new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

type Send = (message: string, attachments?: FileAttachment[]) => void | Promise<void>;

/**
 * A composer that shows what the panel gives it and lets the test call what a user would
 * trigger. The test environment's textarea does not report typing to React, so the panel's
 * state is driven through the Composer slot's own props.
 */
let composer: ChatComposerSlotProps;
function TestComposer(props: ChatComposerSlotProps) {
  composer = props;
  return (
    <div>
      <output data-testid="composer-input">{props.input}</output>
      <output data-testid="composer-files">{props.attachments.map(attachment => attachment.file.name).join(',')}</output>
    </div>
  );
}

function renderPanel(onSendMessage: Send, props: Partial<React.ComponentProps<typeof UseAIChatPanel>> = {}) {
  const view = render(
    <UseAIChatPanel
      onSendMessage={onSendMessage}
      messages={[]}
      loading={false}
      connected
      fileUploadConfig={fileUploadConfig}
      components={{ Composer: TestComposer }}
      {...props}
    />
  );
  const input = () => view.getByTestId('composer-input').textContent;
  const files = () => view.getByTestId('composer-files').textContent;
  const type = async (text: string) => {
    await act(async () => { composer.onInputChange(text); });
  };
  const send = async (text: string) => {
    await type(text);
    await act(async () => {
      composer.onSend();
      await tick();
    });
  };
  return { ...view, input, files, type, send };
}

describe('UseAIChatPanel — a send that fails', () => {
  let errorSpy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
  });

  test('clears the input and shows no notice when the send succeeds', async () => {
    const sent: string[] = [];
    const panel = renderPanel(async (message) => { sent.push(message); });

    await panel.send('hello');

    expect(sent).toEqual(['hello']);
    expect(panel.input()).toBe('');
    expect(panel.queryByTestId('chat-send-error')).toBeNull();
  });

  test('puts the text back and shows a notice when the message was not added to the chat', async () => {
    const panel = renderPanel(async () => { throw markMessageNotAdded(new Error('chat not loaded')); });

    await panel.send('do not lose me');

    expect(panel.input()).toBe('do not lose me');
    expect(panel.getByTestId('chat-send-error').textContent).toContain('The message could not be sent.');
  });

  test('puts the text back without a notice when the user stopped the send before the message was added', async () => {
    const panel = renderPanel(async () => { throw markMessageNotAdded(runStoppedError()); });

    await panel.send('still mine');

    expect(panel.input()).toBe('still mine');
    expect(panel.queryByTestId('chat-send-error')).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test('disables the input and sends nothing while no chat takes a message', async () => {
    const sent: string[] = [];
    const panel = renderPanel(async (message) => { sent.push(message); }, { chatAcceptsMessages: false });
    // What the default composer disables its input on. The connection is still reported as it is.
    expect(composer.chatAcceptsMessages).toBe(false);
    expect(composer.connected).toBe(true);

    await panel.send('kept');
    expect(sent).toEqual([]);
    expect(composer.canSend).toBe(false);
    expect(panel.input()).toBe('kept');

    panel.rerender(
      <UseAIChatPanel
        onSendMessage={async (message) => { sent.push(message); }}
        messages={[]}
        loading={false}
        connected
        components={{ Composer: TestComposer }}
        chatAcceptsMessages
      />
    );
    expect(composer.chatAcceptsMessages).toBe(true);
    await act(async () => {
      composer.onSend();
      await tick();
    });
    expect(sent).toEqual(['kept']);
  });

  test('puts the attachments back too', async () => {
    const received: number[] = [];
    const panel = renderPanel(async (_message, attachments) => {
      received.push(attachments?.length ?? 0);
      throw markMessageNotAdded(new Error('upload failed'));
    });
    await act(async () => {
      composer.onAddFiles([pdf()]);
      await tick();
    });
    expect(panel.files()).toBe('report.pdf');

    await panel.send('with a file');

    expect(received).toEqual([1]);
    expect(panel.input()).toBe('with a file');
    expect(panel.files()).toBe('report.pdf');
  });

  test('does not put the text back when the message is already in the chat', async () => {
    const panel = renderPanel(async () => { throw new Error('connection lost'); });

    await panel.send('already shown');

    expect(panel.input()).toBe('');
    expect(panel.getByTestId('chat-send-error')).toBeTruthy();
  });

  test('does not replace what the user typed while the send was failing', async () => {
    let fail = (_error: Error) => {};
    const panel = renderPanel(() => new Promise<void>((_resolve, reject) => { fail = reject; }));

    await panel.send('first');
    await panel.type('second');
    await act(async () => {
      fail(markMessageNotAdded(new Error('chat not loaded')));
      await tick();
    });

    expect(panel.input()).toBe('second');
    expect(panel.getByTestId('chat-send-error')).toBeTruthy();
  });

  test('removes the notice on the next send', async () => {
    let shouldFail = true;
    const panel = renderPanel(async () => {
      if (shouldFail) throw new Error('connection lost');
    });

    await panel.send('first');
    expect(panel.getByTestId('chat-send-error')).toBeTruthy();

    shouldFail = false;
    await panel.send('second');
    expect(panel.queryByTestId('chat-send-error')).toBeNull();
  });

  test('the built-in composer and suggestions are disabled while no chat takes a message, though connected', async () => {
    const sent: string[] = [];
    const props = {
      onSendMessage: async (message: string) => { sent.push(message); },
      messages: [],
      loading: false,
      connected: true,
      suggestions: ['Try me'],
    };
    const view = render(<UseAIChatPanel {...props} chatAcceptsMessages={false} />);
    const input = () => view.getByTestId('chat-input') as HTMLTextAreaElement;
    const suggestion = () => view.getByTestId('chat-suggestion-button') as HTMLButtonElement;

    expect(input().disabled).toBe(true);
    expect(suggestion().disabled).toBe(true);
    // Connected: the placeholder is not the one of a lost connection.
    expect(input().placeholder).not.toBe('Connecting...');

    view.rerender(<UseAIChatPanel {...props} chatAcceptsMessages />);
    expect(input().disabled).toBe(false);
    expect(suggestion().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(suggestion());
      await tick();
    });
    expect(sent).toEqual(['Try me']);
  });

  test('shows that the chat could not be loaded, with a button that loads it again', async () => {
    let retries = 0;
    const panel = renderPanel(async () => {}, { chatStatus: 'error', onRetryChatLoad: () => { retries++; } });

    expect(panel.getByTestId('chat-load-error').textContent).toContain('The chat could not be loaded.');
    fireEvent.click(panel.getByTestId('chat-load-error-retry'));
    expect(retries).toBe(1);

    panel.rerender(
      <UseAIChatPanel onSendMessage={async () => {}} messages={[]} loading={false} connected chatStatus="ready" />
    );
    expect(panel.queryByTestId('chat-load-error')).toBeNull();
  });
});
