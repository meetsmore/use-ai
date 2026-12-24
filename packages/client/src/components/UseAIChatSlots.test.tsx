import React from 'react';
import { describe, test, expect, mock } from 'bun:test';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { UseAIChatPanel } from './UseAIChatPanel';
import type {
  ChatComposerSlotProps,
  ChatDisclaimerSlotProps,
  ChatEmptyStateSlotProps,
  ChatHeaderSlotProps,
  ChatMessageSlotProps,
  ChatPendingIndicatorSlotProps,
  ChatToolApprovalSlotProps,
  UseAIChatComponentOverrides,
} from './chatSlots';
import type { PersistedMessage } from '../providers/chatRepository/types';
import { getTextFromStreamingParts } from '../utils/streamingParts';
import { defineTool } from '../defineTool';
import type { ChatStreamingPart } from '../hooks/useServerEvents';
import { RegisteredToolsContext } from './registeredTools';

const message: PersistedMessage = {
  id: 'message-1',
  role: 'assistant',
  content: 'Built-in message',
  createdAt: new Date(0),
};

function renderPanel(
  components?: UseAIChatComponentOverrides,
  overrides: Partial<React.ComponentProps<typeof UseAIChatPanel>> = {}
) {
  return render(
    <UseAIChatPanel
      onSendMessage={mock(() => {})}
      messages={[message]}
      loading
      connected
      streamingParts={[{ kind: 'text', text: 'Streaming' }]}
      pendingApprovals={[{
        toolCallId: 'tool-1',
        toolCallName: 'fillForm',
        toolCallArgs: { field: 'name' },
      }]}
      onApproveToolCall={mock(() => {})}
      onRejectToolCall={mock(() => {})}
      components={components}
      {...overrides}
    />
  );
}

describe('UseAIChat component slots', () => {
  test('keeps the built-in UI when no overrides are provided', () => {
    const { getByText, getByTestId } = renderPanel();

    expect(getByText('Built-in message')).toBeInTheDocument();
    expect(getByText('Streaming')).toBeInTheDocument();
    expect(getByTestId('chat-message-assistant')).toBeInTheDocument();
    expect(getByTestId('chat-message-assistant-streaming')).toBeInTheDocument();
  });

  test('replaces all populated chat regions and exposes their state', () => {
    const onApproveToolCall = mock(() => {});
    const onRejectToolCall = mock((_reason?: string) => {});
    const Header = ({ currentChatId }: ChatHeaderSlotProps) => (
      <div data-testid="custom-header">{currentChatId}</div>
    );
    const Message = ({ message: slotMessage, streaming, streamingParts }: ChatMessageSlotProps) => (
      <div data-testid="custom-message" data-streaming={String(streaming)}>
        {streaming ? getTextFromStreamingParts(streamingParts) : (slotMessage.content as string)}
      </div>
    );
    const ToolApproval = ({ approvals, onApprove, onReject }: ChatToolApprovalSlotProps) => (
      <div data-testid="custom-approval">
        {approvals[0].toolCallName}
        <button data-testid="custom-approve" onClick={onApprove}>Approve</button>
        <button data-testid="custom-reject" onClick={() => onReject('Not now')}>Reject</button>
      </div>
    );
    // A full replacement intentionally omits children. ToolApproval must still
    // render because approval controls are required to resume the pending run.
    const Composer = ({ pendingApprovals }: ChatComposerSlotProps) => (
      <div data-testid="custom-composer" data-pending={pendingApprovals.length} />
    );
    const Disclaimer = ({ text }: ChatDisclaimerSlotProps) => (
      <div data-testid="custom-disclaimer">Notice: {text}</div>
    );

    const { getAllByTestId, getByTestId, queryByTestId } = renderPanel(
      { Header, Message, ToolApproval, Composer, Disclaimer },
      {
        currentChatId: 'chat-custom',
        onApproveToolCall,
        onRejectToolCall,
        enabledFeatures: { inputDisclaimer: true },
      }
    );

    expect(getByTestId('custom-header')).toHaveTextContent('chat-custom');
    // Both the persisted message and the streaming answer go through Message.
    const messages = getAllByTestId('custom-message');
    expect(messages).toHaveLength(2);
    expect(messages[0]).toHaveTextContent('Built-in message');
    expect(messages[1]).toHaveTextContent('Streaming');
    expect(getByTestId('custom-approval')).toHaveTextContent('fillForm');
    expect(getByTestId('custom-composer')).toHaveAttribute('data-pending', '1');
    expect(getByTestId('custom-disclaimer')).toHaveTextContent('AI can make mistakes');
    expect(queryByTestId('chat-message-assistant')).toBeNull();
    expect(queryByTestId('chat-message-assistant-streaming')).toBeNull();

    fireEvent.click(getByTestId('custom-approve'));
    fireEvent.click(getByTestId('custom-reject'));
    expect(onApproveToolCall).toHaveBeenCalledTimes(1);
    expect(onRejectToolCall).toHaveBeenCalledWith('Not now');
  });

  test('gives the ToolApproval slot the approval metadata and an approve-with-edited-args callback', () => {
    const onApproveToolCallWithArgs = mock(async (_modifiedArgs: Record<string, Record<string, unknown>>) => {});
    const ToolApproval = ({ approvals, onApproveWithArgs }: ChatToolApprovalSlotProps) => (
      <div data-testid="custom-approval" data-message={approvals[0].message}>
        {String(approvals[0].metadata?.chartType)}
        <button
          data-testid="custom-approve-edited"
          onClick={() => onApproveWithArgs?.({ [approvals[0].toolCallId]: { field: 'email' } })}
        >
          Approve edited
        </button>
      </div>
    );

    const { getByTestId } = renderPanel({ ToolApproval }, {
      pendingApprovals: [{
        toolCallId: 'tool-1',
        toolCallName: 'fillForm',
        toolCallArgs: { field: 'name' },
        message: 'Create this chart?',
        metadata: { chartType: 'line' },
      }],
      onApproveToolCallWithArgs,
    });

    expect(getByTestId('custom-approval')).toHaveTextContent('line');
    expect(getByTestId('custom-approval')).toHaveAttribute('data-message', 'Create this chart?');
    fireEvent.click(getByTestId('custom-approve-edited'));
    expect(onApproveToolCallWithArgs).toHaveBeenCalledWith({ 'tool-1': { field: 'email' } });
  });

  test('lets the ToolApproval slot report a refused edited approval', async () => {
    const onApproveToolCallWithArgs = mock(async () => {
      throw new Error('This approval does not accept edited arguments');
    });
    const ToolApproval = ({ approvals, onApproveWithArgs }: ChatToolApprovalSlotProps) => {
      const [error, setError] = React.useState('');
      return (
        <div>
          <button
            data-testid="custom-approve-edited"
            onClick={() => {
              void onApproveWithArgs?.({
                [approvals[0].toolCallId]: { field: 'email' },
              }).catch((cause: unknown) => {
                setError(cause instanceof Error ? cause.message : String(cause));
              });
            }}
          >
            Approve edited
          </button>
          <div data-testid="approval-error">{error}</div>
        </div>
      );
    };

    const { getByTestId } = renderPanel({ ToolApproval }, { onApproveToolCallWithArgs });

    fireEvent.click(getByTestId('custom-approve-edited'));
    await waitFor(() => {
      expect(getByTestId('approval-error')).toHaveTextContent(
        'This approval does not accept edited arguments'
      );
    });
  });

  test('routes the streaming answer through the Message slot', () => {
    const Message = ({ message: slotMessage, streaming, streamingParts, isLast }: ChatMessageSlotProps) => (
      <div
        data-testid={`slot-${slotMessage.id}`}
        data-streaming={String(streaming)}
        data-parts={streamingParts.map((part) => part.kind).join(',')}
        data-last={String(isLast)}
      >
        {streaming ? getTextFromStreamingParts(streamingParts) : (slotMessage.content as string)}
      </div>
    );

    const { getByTestId } = renderPanel(
      { Message },
      {
        streamingMessageId: 'message-2',
        streamingParts: [
          { kind: 'reasoning', text: 'Weighing options' },
          { kind: 'tool_call', toolCallId: 'tc1', name: 'search', args: '{}' },
          { kind: 'text', text: 'Streaming' },
        ],
      }
    );

    const persisted = getByTestId('slot-message-1');
    expect(persisted).toHaveAttribute('data-streaming', 'false');
    expect(persisted).toHaveAttribute('data-parts', '');
    expect(persisted).toHaveAttribute('data-last', 'false');

    // The provisional entry carries the id the answer will be persisted under,
    // so the slot keeps the same instance when the run finishes.
    const streamingBubble = getByTestId('slot-message-2');
    expect(streamingBubble).toHaveTextContent('Streaming');
    expect(streamingBubble).toHaveAttribute('data-streaming', 'true');
    // The ordered parts let a slot keep the run's steps apart while it streams.
    expect(streamingBubble).toHaveAttribute('data-parts', 'reasoning,tool_call,text');
    expect(streamingBubble).toHaveAttribute('data-last', 'true');
  });

  const PendingIndicator = ({ executingTool }: ChatPendingIndicatorSlotProps) => (
    <div data-testid="custom-pending">{executingTool?.displayText}</div>
  );
  const executingTool = { toolCallId: 'tool-1', name: 'fillForm', displayText: 'Filling the form' };

  test('renders PendingIndicator before the answer starts arriving', () => {
    const { getByTestId } = renderPanel(
      { PendingIndicator },
      { streamingParts: [], executingTool }
    );

    expect(getByTestId('custom-pending')).toHaveTextContent('Filling the form');
  });

  const toolCallParts: ChatStreamingPart[] = [
    { kind: 'tool_call', toolCallId: 'tool-1', name: 'fillForm', args: '{}', status: 'running' },
  ];

  test('drops PendingIndicator once a tool call has a row to show', () => {
    const { getByTestId, queryByTestId } = renderPanel(
      { PendingIndicator },
      { streamingParts: toolCallParts, executingTool }
    );

    expect(getByTestId('chat-message-assistant-streaming')).toContainElement(getByTestId('tool-call-row'));
    expect(queryByTestId('custom-pending')).toBeNull();
  });

  // Handing that window to the provisional bubble would draw an empty bubble.
  test('keeps PendingIndicator while a tool without a row runs before the answer starts', () => {
    const fillForm = defineTool('Fill the form', () => {}, { callLabel: false });
    const { getByTestId, queryByTestId } = render(
      <RegisteredToolsContext.Provider value={{ fillForm }}>
        <UseAIChatPanel
          onSendMessage={() => {}}
          messages={[]}
          loading
          connected
          streamingParts={toolCallParts}
          executingTool={executingTool}
          components={{ PendingIndicator }}
        />
      </RegisteredToolsContext.Provider>
    );

    expect(getByTestId('custom-pending')).toHaveTextContent('Filling the form');
    expect(queryByTestId('chat-message-assistant-streaming')).toBeNull();
  });

  test('drops PendingIndicator once the answer starts arriving', () => {
    const { queryByTestId } = renderPanel({ PendingIndicator }, { executingTool });

    expect(queryByTestId('custom-pending')).toBeNull();
  });

  test('lets EmptyState send a suggestion', () => {
    const onSendMessage = mock(() => {});
    const EmptyState = ({ suggestions, onSelectSuggestion }: ChatEmptyStateSlotProps) => (
      <button data-testid="custom-empty" onClick={() => onSelectSuggestion(suggestions[0])}>
        {suggestions[0]}
      </button>
    );

    const { getByTestId } = renderPanel(
      { EmptyState },
      {
        messages: [],
        loading: false,
        suggestions: ['Explain this page'],
        pendingApprovals: [],
        onSendMessage,
      }
    );

    fireEvent.click(getByTestId('custom-empty'));
    expect(onSendMessage).toHaveBeenCalledWith('Explain this page');
  });

  test('lets a custom Composer control input and submission', () => {
    const onSendMessage = mock(() => {});
    const Composer = ({ input, onInputChange, onSend, canSend }: ChatComposerSlotProps) => (
      <div>
        <span data-testid="custom-input-value">{input}</span>
        <button data-testid="custom-set-input" onClick={() => onInputChange('Hello')}>Set</button>
        <button data-testid="custom-send" disabled={!canSend} onClick={onSend}>Send</button>
      </div>
    );

    const { getByTestId } = renderPanel(
      { Composer },
      {
        messages: [],
        loading: false,
        pendingApprovals: [],
        onSendMessage,
      }
    );

    fireEvent.click(getByTestId('custom-set-input'));
    expect(getByTestId('custom-input-value')).toHaveTextContent('Hello');
    expect(getByTestId('custom-send')).not.toBeDisabled();
    fireEvent.click(getByTestId('custom-send'));

    expect(onSendMessage).toHaveBeenCalledWith('Hello', undefined);
  });

  test('sends files a custom Composer took in itself', async () => {
    const onSendMessage = mock(() => {});
    // A composer taking files in through its own UI: the file never goes
    // through the panel's picker or drop zone.
    const Composer = ({ canSend, onSend, attachments, onAddFiles }: ChatComposerSlotProps) => (
      <div>
        <button
          data-testid="custom-attach"
          onClick={() => onAddFiles([new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })])}
        >
          Attach
        </button>
        <span data-testid="custom-attachments">
          {attachments.map((attachment) => attachment.file.name).join(',')}
        </span>
        <button data-testid="custom-send" disabled={!canSend} onClick={onSend}>Send</button>
      </div>
    );

    const { getByTestId } = renderPanel(
      { Composer },
      {
        messages: [],
        loading: false,
        pendingApprovals: [],
        onSendMessage,
        fileUploadConfig: { acceptedTypes: ['application/pdf'] },
      }
    );

    fireEvent.click(getByTestId('custom-attach'));
    await waitFor(() => expect(getByTestId('custom-attachments')).toHaveTextContent('report.pdf'));

    fireEvent.click(getByTestId('custom-send'));

    const [, attachments] = onSendMessage.mock.calls[0] as unknown as [string, unknown[]];
    expect(attachments).toHaveLength(1);
  });
});
