import React from 'react';
import { describe, test, expect, mock } from 'bun:test';
import { act, render } from '@testing-library/react';
import { UseAIChatPanel } from './UseAIChatPanel';
import type { FileAttachment, FileUploadConfig } from '../fileUpload/types';
import type { ChatComposerSlotProps } from './chatSlots/types';

type PanelProps = React.ComponentProps<typeof UseAIChatPanel>;

const fileUploadConfig: FileUploadConfig = { acceptedTypes: ['application/pdf'] };

/**
 * A composer that hands the panel's props to the test. The test environment's textarea does not
 * report typing to React, so the panel is driven through the slot's own props.
 */
let composer: ChatComposerSlotProps;
function TestComposer(props: ChatComposerSlotProps) {
  composer = props;
  return null;
}

function renderPanel(initial: Partial<PanelProps> = {}) {
  const calls: string[] = [];
  const onSendMessage = mock((message: string, _attachments?: FileAttachment[]) => { calls.push(`send ${message}`); });
  const onAbort = mock(() => { calls.push('abort'); });
  let props: PanelProps = {
    onSendMessage,
    onAbort,
    messages: [],
    loading: true,
    connected: true,
    currentChatId: 'chat-a',
    fileUploadConfig,
    components: { Composer: TestComposer },
    ...initial,
  };
  const view = render(<UseAIChatPanel {...props} />);
  return {
    calls,
    onSendMessage,
    onAbort,
    type: (text: string) => act(async () => { composer.onInputChange(text); }),
    send: () => act(async () => { composer.onSend(); }),
    update: (changes: Partial<PanelProps>) => act(async () => {
      props = { ...props, ...changes };
      view.rerender(<UseAIChatPanel {...props} />);
    }),
  };
}

describe('UseAIChatPanel — sending during a run', () => {
  test('stops the run, and sends once it has ended', async () => {
    const panel = renderPanel();
    await panel.type('next');
    expect(composer.canSend).toBe(true);

    await panel.send();
    expect(panel.calls).toEqual(['abort']);
    // Kept until it is sent, and not sent twice.
    expect(composer.input).toBe('next');
    expect(composer.canSend).toBe(false);
    await panel.send();
    expect(panel.calls).toEqual(['abort']);

    await panel.update({ loading: false });
    expect(panel.calls).toEqual(['abort', 'send next']);
    expect(composer.input).toBe('');

    // The run that message starts does not send anything by itself when it ends.
    await panel.update({ loading: true });
    await panel.update({ loading: false });
    expect(panel.calls).toEqual(['abort', 'send next']);
  });

  test('takes files during a run and sends them with the message', async () => {
    const panel = renderPanel();
    await act(async () => { composer.onAddFiles([new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })]); });
    expect(composer.attachments.map(({ file }) => file.name)).toEqual(['report.pdf']);
    expect(composer.canSend).toBe(true);

    await panel.send();
    await panel.update({ loading: false });

    expect(panel.onSendMessage.mock.calls[0][1]?.map(({ file }) => file.name)).toEqual(['report.pdf']);
    expect(composer.attachments).toEqual([]);
  });

  test('typing during a run sends nothing when the run ends', async () => {
    const panel = renderPanel();
    await panel.type('draft');
    await panel.update({ loading: false });

    expect(panel.calls).toEqual([]);
    expect(composer.input).toBe('draft');
    expect(composer.canSend).toBe(true);
  });

  test('keeps the text when the connection is lost before the run has ended', async () => {
    const panel = renderPanel();
    await panel.type('next');
    await panel.send();
    await panel.update({ connected: false, loading: false });
    await panel.update({ connected: true });

    expect(panel.calls).toEqual(['abort']);
    expect(composer.input).toBe('next');
    expect(composer.canSend).toBe(true);
  });

  test('does not send into another chat the user opened meanwhile', async () => {
    const panel = renderPanel();
    await panel.type('next');
    await panel.send();
    await panel.update({ currentChatId: 'chat-b', loadingInCurrentChat: false });
    await panel.update({ loading: false });

    expect(panel.calls).toEqual(['abort']);
    expect(composer.input).toBe('next');
  });

  test('sends what the user confirmed: edits are ignored until then', async () => {
    const panel = renderPanel();
    await panel.type('next');
    await panel.send();
    await panel.type('next, half a sen');
    await act(async () => { composer.onAddFiles([new File(['%PDF-1.4'], 'late.pdf', { type: 'application/pdf' })]); });
    expect(composer.input).toBe('next');
    expect(composer.attachments).toEqual([]);

    await panel.update({ loading: false });
    expect(panel.calls).toEqual(['abort', 'send next']);
  });

  test('the stop button calls off the send', async () => {
    const panel = renderPanel();
    await panel.type('next');
    await panel.send();
    await act(async () => { composer.onAbort!(); });
    await panel.update({ loading: false });

    expect(panel.calls).toEqual(['abort', 'abort']);
    expect(composer.input).toBe('next');
    expect(composer.canSend).toBe(true);
  });

  test('sends nothing while the attachments of the previous message are processed', async () => {
    const panel = renderPanel({ fileProcessing: { status: 'processing' } });
    await panel.type('next');
    expect(composer.canSend).toBe(false);
    await panel.send();
    expect(panel.calls).toEqual([]);

    await panel.update({ fileProcessing: null });
    expect(composer.canSend).toBe(true);
  });

  test('leaves a run of another chat alone', async () => {
    const panel = renderPanel({ loadingInCurrentChat: false });
    await panel.type('next');
    expect(composer.canSend).toBe(false);
    await panel.send();

    expect(panel.calls).toEqual([]);
    expect(composer.input).toBe('next');
  });

  test('sends nothing during a run that cannot be stopped', async () => {
    const panel = renderPanel({ onAbort: undefined });
    await panel.type('next');
    expect(composer.canSend).toBe(false);
    await panel.send();

    expect(panel.calls).toEqual([]);
  });

  test('sends nothing while a tool waits for approval', async () => {
    const panel = renderPanel({ pendingApprovals: [{ toolCallId: 'tool-1', toolCallName: 'pay', toolCallArgs: {} }] });
    await panel.type('next');
    expect(composer.canSend).toBe(false);
    await panel.send();
    // The composer is hidden, so a dropped file would be attached out of sight.
    await act(async () => { composer.onAddFiles([new File(['%PDF-1.4'], 'hidden.pdf', { type: 'application/pdf' })]); });

    expect(panel.calls).toEqual([]);
    expect(composer.attachments).toEqual([]);
  });
});
