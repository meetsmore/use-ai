import React from 'react';
import type { ChatToolCallPart, ChatToolCallStatus } from '../hooks/useServerEvents';
import { useStrings, useTheme } from '../theme';
import { getToolCallText } from '../utils/toolCallRows';
import { useRegisteredTools } from './registeredTools';
import { Spinner } from './Spinner';

function StatusIcon({ status }: { status: ChatToolCallStatus }) {
  const theme = useTheme();
  const icon = (color: string, shape: React.ReactNode) => (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      {shape}
    </svg>
  );

  switch (status) {
    case 'done':
      return icon(theme.primaryColor, <path d="M20 6 9 17l-5-5" />);
    case 'error':
      return icon(theme.errorTextColor, <path d="M18 6 6 18M6 6l12 12" />);
    case 'rejected':
      return icon('currentColor', <path d="M5 12h14" />);
    case 'aborted':
      return icon('currentColor', <rect x="6" y="6" width="12" height="12" fill="currentColor" />);
    default:
      return <Spinner size={12} strokeWidth={3} />;
  }
}

/** One tool call in an answer: an icon for its status and one line of muted text. */
export function ToolCallRow({ part }: { part: ChatToolCallPart }) {
  const theme = useTheme();
  const strings = useStrings();
  const text = getToolCallText(part, useRegisteredTools(), strings);

  return (
    <div
      data-testid="tool-call-row"
      data-status={part.status}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        margin: '6px 0',
        fontSize: '12px',
        lineHeight: '1.5',
        color: theme.secondaryTextColor,
      }}
    >
      <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>
        <StatusIcon status={part.status} />
      </span>
      <span title={text} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {text}
      </span>
    </div>
  );
}
