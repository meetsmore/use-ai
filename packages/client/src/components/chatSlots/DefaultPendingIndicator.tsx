import React from 'react';
import { useStrings, useTheme } from '../../theme';
import { AnswerPlaceholder } from './AnswerPlaceholder';
import type { ChatPendingIndicatorSlotProps } from './types';

/**
 * Shown between a run starting and its answer producing a first token, and
 * while a send-time file transformation runs.
 */
export function DefaultPendingIndicator({ fileProcessing }: ChatPendingIndicatorSlotProps) {
  const theme = useTheme();
  const strings = useStrings();

  if (fileProcessing?.status !== 'processing') return <AnswerPlaceholder />;

  return (
    <div style={{ fontSize: '14px', lineHeight: '1.5', color: theme.secondaryTextColor }}>
      <span>{strings.input.processingFile}</span>
      {fileProcessing.progress != null ? (
        <>
          <span style={{ marginLeft: '4px' }}>
            {Math.round(fileProcessing.progress)}%
          </span>
          <div style={{
            marginTop: '6px',
            height: '4px',
            background: theme.borderColor,
            overflow: 'hidden',
          }}>
            <div style={{
              height: '100%',
              width: `${fileProcessing.progress}%`,
              background: theme.primaryColor,
              transition: 'width 0.3s ease',
            }} />
          </div>
        </>
      ) : (
        <span className="dots" style={{ marginLeft: '4px' }}>...</span>
      )}
    </div>
  );
}
