import React from 'react';
import { describe, test, expect } from 'bun:test';
import { render } from '@testing-library/react';
import { DefaultComposer } from './DefaultComposer';
import type { ChatComposerSlotProps } from './types';

function renderComposer(props: Partial<ChatComposerSlotProps>) {
  const all = {
    input: '',
    connected: true,
    loading: true,
    placeholder: '',
    canSend: false,
    canAbort: true,
    attachments: [],
    fileUploadEnabled: true,
    fileError: null,
    pendingApprovals: [],
    onInputChange: () => {},
    onSend: () => {},
    onAbort: () => {},
    onOpenFilePicker: () => {},
    onRemoveAttachment: () => {},
    onAddFiles: () => {},
    submitMode: 'enter',
    attachmentProcessing: new Map(),
    disclaimerVisible: false,
    slashCommands: { isOpen: false, onKeyDown: () => false, list: null },
    children: null,
    ...props,
  } as ChatComposerSlotProps;
  return render(<DefaultComposer {...all} />);
}

describe('DefaultComposer during a run', () => {
  test('takes text and files', () => {
    const { getByTestId } = renderComposer({});

    expect(getByTestId('chat-input')).not.toBeDisabled();
    expect(getByTestId('file-picker-button')).not.toBeDisabled();
  });

  test("'enter' mode: the stop button stays in place of the send button", () => {
    const { getByTestId, queryByTestId } = renderComposer({ input: 'next', canSend: true });

    expect(getByTestId('chat-stop-button')).toBeInTheDocument();
    expect(queryByTestId('chat-send-button')).toBeNull();
  });

  test("'mod-enter' mode: the send button joins once there is something to send", () => {
    const empty = renderComposer({ submitMode: 'mod-enter' });
    expect(empty.getByTestId('chat-stop-button')).toBeInTheDocument();
    expect(empty.queryByTestId('chat-send-button')).toBeNull();
    empty.unmount();

    const typed = renderComposer({ submitMode: 'mod-enter', input: 'next', canSend: true });
    expect(typed.getByTestId('chat-stop-button')).toBeInTheDocument();
    expect(typed.getByTestId('chat-send-button')).not.toBeDisabled();
  });
});
