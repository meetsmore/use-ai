import React from 'react';
import { describe, test, expect, mock } from 'bun:test';
import { render } from '@testing-library/react';
import { UseAIChatPanel } from '../UseAIChatPanel';
import { ThemeContext, defaultTheme } from '../../theme';
import { DefaultComposer } from './DefaultComposer';
import type { ChatComposerSlotProps } from './types';

function panel(props: Partial<React.ComponentProps<typeof UseAIChatPanel>> = {}) {
  return (
    <UseAIChatPanel onSendMessage={mock(() => {})} messages={[]} loading={false} connected {...props} />
  );
}

const composerProps: ChatComposerSlotProps = {
  input: '',
  connected: true,
  loading: false,
  placeholder: '',
  status: null,
  canSend: false,
  canAbort: false,
  attachments: [],
  fileUploadEnabled: false,
  fileError: null,
  pendingApprovals: [],
  onInputChange: () => {},
  onSend: () => {},
  onOpenFilePicker: () => {},
  onRemoveAttachment: () => {},
  onAddFiles: () => {},
  submitMode: 'enter',
  attachmentProcessing: new Map(),
  disclaimerVisible: false,
  slashCommands: { isOpen: false, onKeyDown: () => false, list: null },
  children: null,
};

describe('DefaultComposer status line', () => {
  test('is absent while nothing is in progress', () => {
    const { queryByTestId, getByTestId } = render(panel());

    expect(queryByTestId('chat-status')).toBeNull();
    expect(getByTestId('chat-input')).toHaveAttribute('placeholder', 'Type a message...');
  });

  test('shows the thinking text, and the input keeps its own placeholder', () => {
    const { getByTestId } = render(panel({ loading: true }));

    expect(getByTestId('chat-status')).toHaveTextContent('Thinking...');
    expect(getByTestId('chat-input')).toHaveAttribute('placeholder', 'Type a message...');
  });

  test('shows the title of the running tool', () => {
    const { getByTestId } = render(
      panel({ loading: true, executingTool: { toolCallId: 'tool-1', name: 'search', displayText: 'Searching' } })
    );

    expect(getByTestId('chat-status')).toHaveTextContent('Searching...');
  });

  test('says that another chat is busy when the run is not from this chat', () => {
    const { getByTestId } = render(panel({ loading: true, loadingInCurrentChat: false }));

    expect(getByTestId('chat-status')).toHaveTextContent('A reply is in progress in another chat...');
  });

  test('is absent while disconnected, where the placeholder says so', () => {
    const { queryByTestId, getByTestId } = render(panel({ loading: true, connected: false }));

    expect(queryByTestId('chat-status')).toBeNull();
    expect(getByTestId('chat-input')).toHaveAttribute('placeholder', 'Connecting...');
  });

  test('a replaced Composer gets the status, and still finds it in the placeholder', () => {
    const Composer = ({ status, placeholder }: ChatComposerSlotProps) => (
      <div data-testid="custom-composer" data-status={String(status)} data-placeholder={placeholder} />
    );
    const { getByTestId, rerender } = render(panel({ loading: true, components: { Composer } }));

    expect(getByTestId('custom-composer')).toHaveAttribute('data-status', 'Thinking...');
    expect(getByTestId('custom-composer')).toHaveAttribute('data-placeholder', 'Thinking...');

    rerender(panel({ components: { Composer } }));
    expect(getByTestId('custom-composer')).toHaveAttribute('data-status', 'null');
    expect(getByTestId('custom-composer')).toHaveAttribute('data-placeholder', 'Type a message...');
  });
});

describe('DefaultComposer buttons', () => {
  const theme = { ...defaultTheme, primaryColor: 'rgb(4, 5, 6)', stopButtonBackground: 'rgb(1, 2, 3)' };
  const inTheme = (props: Partial<ChatComposerSlotProps>) => (
    <ThemeContext.Provider value={theme}>
      <DefaultComposer {...composerProps} {...props} />
    </ThemeContext.Provider>
  );

  test('the send button is a flat square in the primary color', () => {
    const { getByTestId, queryByTestId } = render(inTheme({ canSend: true }));

    const send = getByTestId('chat-send-button');
    expect(send).not.toBeDisabled();
    expect(send.style.background).toBe('rgb(4, 5, 6)');
    expect(send.style.width).toBe('28px');
    expect(send.style.borderRadius).toBe('4px');
    expect(queryByTestId('chat-stop-button')).toBeNull();
  });

  test('during a run the stop button takes its place', () => {
    const { getByTestId, queryByTestId } = render(inTheme({ loading: true, canAbort: true, onAbort: () => {} }));

    const stop = getByTestId('chat-stop-button');
    expect(stop.style.background).toBe('rgb(1, 2, 3)');
    expect(stop.style.width).toBe('28px');
    expect(stop.style.borderRadius).toBe('4px');
    expect(queryByTestId('chat-send-button')).toBeNull();
  });
});

describe('DefaultComposer file error', () => {
    test('marks a refused file, with the text on the error background', () => {
    const theme = { ...defaultTheme, dangerColor: 'rgb(3, 3, 3)', errorBackground: 'rgb(4, 4, 4)' };
    const { getByTestId } = render(
      <ThemeContext.Provider value={theme}>
        <DefaultComposer {...composerProps} fileError="Not accepted" />
      </ThemeContext.Provider>
    );

    expect(getByTestId('chat-input').parentElement!.style.border).toContain('rgb(3, 3, 3)');
    // errorTextColor is chosen to be read on errorBackground, not on the panel.
    expect(getByTestId('file-error').style.background).toBe('rgb(4, 4, 4)');
  });
});

describe('DefaultComposer placeholder', () => {
  test('a text passed by an app that wraps the composer stays during a run', () => {
    const { getByTestId } = render(
      <DefaultComposer {...composerProps} loading status="Thinking..." placeholder="Ask about this order" />
    );

    expect(getByTestId('chat-input')).toHaveAttribute('placeholder', 'Ask about this order');
    expect(getByTestId('chat-status')).toHaveTextContent('Thinking...');
  });
});

describe('DefaultComposer command autocomplete', () => {
  // The list opens above the input, outside the box it is positioned against.
  test('is not clipped by the box around the input', () => {
    const list = <div data-testid="command-list" style={{ position: 'absolute', bottom: '100%' }} />;
    const { getByTestId } = render(
      <DefaultComposer {...composerProps} slashCommands={{ isOpen: true, onKeyDown: () => false, list }} />
    );

    const box = getByTestId('command-list').parentElement!;
    expect(box.style.position).toBe('relative');
    expect(box.style.overflow).not.toBe('hidden');
  });
});
