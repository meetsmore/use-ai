import React from 'react';
import { useStrings, useTheme } from '../../theme';
import type { ChatEmptyStateSlotProps } from './types';

/** The heading and suggestion rows shown before a chat has any messages. */
export function DefaultEmptyState({
  suggestions,
  connected,
  loading,
  onSelectSuggestion,
}: ChatEmptyStateSlotProps) {
  const theme = useTheme();
  const strings = useStrings();
  const interactive = connected && !loading;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        padding: '8px 0',
        gap: '20px',
      }}
    >
      <div
        data-testid="chat-empty-heading"
        style={{ color: theme.textColor, fontSize: '18px', fontWeight: 500, lineHeight: 1.5 }}
      >
        {strings.emptyChat.startConversation}
      </div>

      {suggestions.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {suggestions.map((suggestion, index) => (
            <button
              key={index}
              type="button"
              data-testid="chat-suggestion-button"
              onClick={() => onSelectSuggestion(suggestion)}
              disabled={!interactive}
              style={{
                width: '100%',
                minHeight: '44px',
                boxSizing: 'border-box',
                padding: '10px 12px',
                background: theme.backgroundColor,
                border: `1px solid ${theme.borderColor}`,
                borderRadius: '4px',
                fontFamily: 'inherit',
                fontSize: '14px',
                lineHeight: '22px',
                color: theme.textColor,
                cursor: interactive ? 'pointer' : 'not-allowed',
                textAlign: 'left',
                overflowWrap: 'anywhere',
                transition: 'background 0.2s',
                opacity: interactive ? 1 : 0.5,
              }}
              onMouseEnter={(e: React.MouseEvent<HTMLButtonElement>) => {
                if (interactive) {
                  e.currentTarget.style.background = theme.hoverBackground;
                }
              }}
              onMouseLeave={(e: React.MouseEvent<HTMLButtonElement>) => {
                e.currentTarget.style.background = theme.backgroundColor;
              }}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
