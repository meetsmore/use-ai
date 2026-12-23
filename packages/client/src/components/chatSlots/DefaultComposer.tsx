import React, { useEffect, useRef, useState } from 'react';
import { FileChip } from '../FileChip';
import { Spinner } from '../Spinner';
import { useStrings, useTheme } from '../../theme';
import { shouldSubmitOnEnter } from '../../utils/keyboard';
import type { ChatComposerSlotProps } from './types';

/** Tallest the textarea grows to before it starts scrolling. */
const MAX_TEXTAREA_HEIGHT = 160;

/** Shared shape of the attach, send and stop buttons. */
const BUTTON_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  width: '28px',
  height: '28px',
  padding: 0,
  border: 'none',
  borderRadius: '4px',
};

/** The message input: status line, attachments, slash-command autocomplete, send/stop. */
export function DefaultComposer({
  input,
  connected,
  loading,
  placeholder,
  status,
  canSend,
  canAbort,
  attachments,
  fileUploadEnabled,
  fileError,
  pendingApprovals,
  onInputChange,
  onSend,
  onAbort,
  onOpenFilePicker,
  onRemoveAttachment,
  onAddFiles,
  submitMode,
  attachmentProcessing,
  disclaimerVisible,
  slashCommands,
}: ChatComposerSlotProps) {
  const theme = useTheme();
  const strings = useStrings();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);
  const inputDisabled = !connected || pendingApprovals.length > 0;
  const showStop = loading && !!onAbort;
  // Enter sends during a run. In 'mod-enter' mode there may be no key for it (a phone), so the
  // send button joins the stop button as soon as there is something to send.
  const showSend = !showStop || (submitMode === 'mod-enter' && canSend);

  // Disabling a focused textarea takes its focus away without a blur event.
  useEffect(() => {
    if (inputDisabled) setFocused(false);
  }, [inputDisabled]);

  // Auto-resize the textarea to its content, up to MAX_TEXTAREA_HEIGHT.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    // Reset to single row to measure actual content height
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
  }, [input]);

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onInputChange(e.target.value);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    if (!fileUploadEnabled || e.clipboardData.files.length === 0) return;
    if (!e.clipboardData.types.includes('text/plain')) {
      e.preventDefault();
    }
    onAddFiles(e.clipboardData.files);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Slash command navigation claims the key first.
    if (slashCommands.onKeyDown(e)) return;

    if (shouldSubmitOnEnter(e, submitMode)) {
      e.preventDefault();
      onSend();
    }
  };

  return (
    <div
      style={{
        padding: disclaimerVisible ? '12px 12px 0' : '12px',
        borderTop: `1px solid ${theme.borderColor}`,
        ...(pendingApprovals.length > 0 ? { display: 'none' } : {}),
      }}
    >
      {/* What the chat is doing right now */}
      {status && (
        <div
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            marginBottom: '6px',
            fontSize: '12px',
            color: theme.secondaryTextColor,
          }}
        >
          <Spinner size={12} color={theme.primaryColor} strokeWidth={3} />
          <span data-testid="chat-status">{status}</span>
        </div>
      )}

      {/* Input container - single border around everything */}
      <div
        style={{
          border: `1px solid ${fileError ? theme.dangerColor : focused ? theme.primaryColor : theme.borderColor}`,
          borderRadius: '4px',
          background: theme.backgroundColor,
          position: 'relative',
        }}
      >
        {/* Command Autocomplete */}
        {slashCommands.list}

        {/* File chips */}
        {attachments.length > 0 && (
          <div
            data-testid="file-attachments"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              padding: '10px 12px',
              borderBottom: `1px solid ${theme.borderColor}`,
            }}
          >
            {attachments.map((attachment) => (
              <FileChip
                key={attachment.id}
                attachment={attachment}
                onRemove={() => onRemoveAttachment(attachment.id)}
                processingState={attachmentProcessing.get(attachment.id)}
              />
            ))}
          </div>
        )}

        {/* Textarea area */}
        <textarea
          ref={textareaRef}
          data-testid="chat-input"
          className="chat-input"
          value={input}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          // The status has its own line, so do not repeat it here. A text the app passes stays.
          placeholder={placeholder === status ? strings.input.placeholder : placeholder}
          disabled={inputDisabled}
          rows={1}
          style={{
            display: 'block',
            width: '100%',
            padding: '10px 12px 0',
            border: 'none',
            fontSize: '14px',
            lineHeight: '1.4',
            resize: 'none',
            maxHeight: `${MAX_TEXTAREA_HEIGHT}px`,
            fontFamily: 'inherit',
            outline: 'none',
            background: 'transparent',
            overflowY: 'auto',
            boxSizing: 'border-box',
          }}
        />

        {/* Bottom toolbar - fixed */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px',
          }}
        >
          {/* Left side - file picker */}
          <div style={{ display: 'flex', alignItems: 'center' }}>
            {fileUploadEnabled && (
              <button
                data-testid="file-picker-button"
                onClick={onOpenFilePicker}
                disabled={inputDisabled}
                style={{
                  ...BUTTON_STYLE,
                  background: 'transparent',
                  cursor: inputDisabled ? 'not-allowed' : 'pointer',
                  color: theme.secondaryTextColor,
                  opacity: inputDisabled ? 0.5 : 1,
                }}
                onMouseEnter={(e: React.MouseEvent<HTMLButtonElement>) => {
                  if (!inputDisabled) e.currentTarget.style.background = theme.hoverBackground;
                }}
                onMouseLeave={(e: React.MouseEvent<HTMLButtonElement>) => {
                  e.currentTarget.style.background = 'transparent';
                }}
                title={strings.fileUpload.attachFiles}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </button>
            )}
          </div>

          {/* Right side - send button, stop button during a run, or both (see showSend) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {showStop && (
              <button
                data-testid="chat-stop-button"
                className="chat-stop-button"
                onClick={onAbort}
                disabled={!canAbort}
                title={canAbort ? 'Stop generating' : 'Cannot stop while a tool is running'}
                aria-label="Stop generating"
                style={{
                  ...BUTTON_STYLE,
                  background: canAbort ? theme.stopButtonBackground : theme.buttonDisabledBackground,
                  color: theme.textColor,
                  cursor: canAbort ? 'pointer' : 'not-allowed',
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="none">
                  <rect x="6" y="6" width="12" height="12" rx="1" />
                </svg>
              </button>
            )}
            {showSend && (
              <button
                data-testid="chat-send-button"
                className="chat-send-button"
                onClick={onSend}
                disabled={!canSend}
                style={{
                  ...BUTTON_STYLE,
                  background: canSend ? theme.primaryColor : theme.buttonDisabledBackground,
                  color: canSend ? 'white' : theme.secondaryTextColor,
                  cursor: canSend ? 'pointer' : 'not-allowed',
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* File error message */}
      {fileError && (
        <div
          data-testid="file-error"
          style={{
            marginTop: '6px',
            padding: '4px 8px',
            background: theme.errorBackground,
            color: theme.errorTextColor,
            borderRadius: '4px',
            fontSize: '12px',
          }}
        >
          {fileError}
        </div>
      )}
    </div>
  );
}
