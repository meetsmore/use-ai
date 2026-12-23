import React, { useState } from 'react';
import { useStrings, useTheme } from '../../theme';
import { getDisplayTextFromContent, getTextFromContent } from '../../utils/messageContent';
import {
  getReasoningPartsFromStreamingParts,
  getTextFromStreamingParts,
} from '../../utils/streamingParts';
import { MarkdownContent } from '../MarkdownContent';
import { FilePlaceholder } from '../FileChip';
import { Reasoning } from '../Reasoning';
import { CopyButton } from '../CopyButton';
import { AnswerPlaceholder } from './AnswerPlaceholder';
import { FeedbackButton } from './FeedbackButton';
import { fileChipInfo, hasFileContent } from './messageFiles';
import type { PersistedContentPart } from '../../providers/chatRepository/types';
import type { ChatMessageSlotProps } from './types';

function ErrorIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="8" x2="12" y2="12" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  );
}

/**
 * One message. The user's is a filled box on the right with its time below.
 * An answer is plain text across the full width, with a row below it for copy,
 * feedback and time.
 */
export function DefaultMessage({
  message,
  streaming,
  streamingParts,
  feedbackEnabled,
  onFeedback,
  saveAsCommand,
}: ChatMessageSlotProps) {
  const theme = useTheme();
  const strings = useStrings();
  const [hovered, setHovered] = useState(false);

  // Info notices (e.g. "generation stopped" after an abort) are display-only
  // system messages. Render one muted line: no reasoning dropdown, markdown,
  // feedback, or hover affordances.
  if (message.displayMode === 'info') {
    return (
      <div
        data-testid="chat-message-info"
        className="chat-message chat-message-info"
        style={{
          color: theme.secondaryTextColor,
          fontSize: '12px',
          lineHeight: '1.5',
          wordWrap: 'break-word',
        }}
      >
        {getDisplayTextFromContent(message.content)}
      </div>
    );
  }

  // The provisional bubble is deliberately kept out of `chat-message-assistant`
  // and `chat-message-content`: the E2E suites wait on those test ids to mean
  // "the answer is done", and a bubble that appears with the first token would
  // satisfy that wait mid-stream. Only the attributes change when the answer is
  // persisted, so the elements themselves, and any selection inside them, are
  // untouched.
  const messageTestId = streaming ? 'chat-message-assistant-streaming' : `chat-message-${message.role}`;
  const contentTestId = streaming ? 'chat-message-content-streaming' : 'chat-message-content';
  // One bubble per turn, so the run's ordered parts are flattened the same way
  // mergeAssistantMessagesForDisplay flattens the persisted turn. Both sides
  // must yield the same string for the handoff to leave the element alone.
  const text = streaming ? getTextFromStreamingParts(streamingParts) : getTextFromContent(message.content);
  // One element for both sides of the handoff: two conditionals would sit at
  // different positions in the fragment below, so React would unmount one and
  // mount the other, collapsing a dropdown the user had opened mid-stream.
  const reasoningParts = streaming
    ? getReasoningPartsFromStreamingParts(streamingParts)
    : message.reasoningParts ?? [];
  // A block can be stored with no text (the provider returned only an encrypted
  // value, which is kept to replay the turn), so there may be nothing to show.
  const hasReasoningText = reasoningParts.some(part => part.text.trim());

  const isUser = message.role === 'user';
  const isError = message.displayMode === 'error';
  const hasFiles = isUser && hasFileContent(message.content);
  // Files sent without any text show on their own, not above an empty box.
  const hasBody = !hasFiles || !!getDisplayTextFromContent(message.content);

  const timestamp = (
    <div
      data-testid="message-timestamp"
      style={{
        fontSize: '12px',
        color: theme.secondaryTextColor,
        marginTop: isUser ? '4px' : 0,
        marginLeft: 'auto',
      }}
    >
      {message.createdAt.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit'
      })}
    </div>
  );

  return (
    <div
      data-testid={messageTestId}
      className={`chat-message chat-message-${message.role}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: isUser ? 'flex-end' : 'stretch',
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
    {hasFiles && (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', maxWidth: '80%', marginBottom: hasBody ? '4px' : 0 }}>
        {(message.content as PersistedContentPart[]).flatMap((part, idx) => {
          const info = fileChipInfo(part);
          return info
            ? [<FilePlaceholder key={idx} name={info.name} size={info.size} />]
            : [];
        })}
      </div>
    )}
    {hasBody && (
    <div
      style={{
        position: 'relative',
        maxWidth: isUser ? '80%' : '100%',
        ...(isError && { display: 'flex', gap: '6px', color: theme.errorTextColor }),
      }}
    >
      {isError && <span style={{ display: 'flex', flexShrink: 0, marginTop: '3px' }}><ErrorIcon /></span>}
      {/* Save as command button - appears on hover for user messages */}
      {hovered && saveAsCommand && !saveAsCommand.isEditing && (
        <button
          data-testid="save-command-button"
          onClick={(e) => {
            e.stopPropagation();
            saveAsCommand.start();
          }}
          title="Save as slash command"
          style={{
            position: 'absolute',
            top: '-8px',
            right: '-8px',
            width: '24px',
            height: '24px',
            borderRadius: '4px',
            border: `1px solid ${theme.borderColor}`,
            background: theme.backgroundColor,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: theme.primaryColor,
            zIndex: 10,
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
            <polyline points="17 21 17 13 7 13 7 21" />
            <polyline points="7 3 7 8 15 8" />
          </svg>
        </button>
      )}
      <div
        data-testid={contentTestId}
        className={`chat-message-content${message.role === 'assistant' ? ' markdown-content' : ''}`}
        style={{
          ...(isUser && { padding: '10px 12px', background: theme.assistantMessageBackground }),
          // Lets wide code and tables scroll inside the answer next to the error icon.
          ...(isError && { flex: 1, minWidth: 0 }),
          color: isError ? theme.errorTextColor : theme.textColor,
          fontSize: '14px',
          lineHeight: '1.5',
          wordWrap: 'break-word',
        }}
      >
      {message.role === 'assistant' ? (
        <>
          {hasReasoningText && (
            <Reasoning
              reasoningParts={reasoningParts}
              isStreaming={streaming}
              theme={theme}
              strings={strings}
            />
          )}
          {streaming && !text ? (
            <AnswerPlaceholder />
          ) : (
            <MarkdownContent content={text} />
          )}
        </>
      ) : (
        // User/tool messages: display-only text so transformed_file
        // (e.g. OCR body) isn't dumped into the chat.
        getDisplayTextFromContent(message.content)
      )}
      </div>
      {/* Inline save command UI - glued to the user's message */}
      {saveAsCommand?.editor}
    </div>
    )}
    {!streaming && (isUser ? timestamp : (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '2px',
          // An error has nothing to copy, so its row needs no divider.
          ...(isError
            ? { marginTop: '4px' }
            : { marginTop: '12px', paddingTop: '8px', borderTop: `1px solid ${theme.borderColor}` }),
        }}
      >
        {message.role === 'assistant' && !isError && text.trim() && (
          <CopyButton
            getText={() => text}
            label={strings.message.copy}
            copiedLabel={strings.message.copied}
            testId="message-copy-button"
          />
        )}
        {/* Feedback buttons - only for assistant messages with traceId */}
        {message.role === 'assistant' && message.traceId && feedbackEnabled && onFeedback && (
          <div data-testid="feedback-buttons" style={{ display: 'flex', gap: '2px' }}>
            <FeedbackButton
              type="upvote"
              isSelected={message.feedback === 'upvote'}
              onClick={() => {
                const newFeedback = message.feedback === 'upvote' ? null : 'upvote';
                onFeedback(message.id, message.traceId!, newFeedback);
              }}
              selectedColor={theme.primaryColor}
              unselectedColor={theme.secondaryTextColor}
            />
            <FeedbackButton
              type="downvote"
              isSelected={message.feedback === 'downvote'}
              onClick={() => {
                const newFeedback = message.feedback === 'downvote' ? null : 'downvote';
                onFeedback(message.id, message.traceId!, newFeedback);
              }}
              selectedColor={theme.errorTextColor}
              unselectedColor={theme.secondaryTextColor}
            />
          </div>
        )}
        {timestamp}
      </div>
    ))}
    </div>
  );
}
