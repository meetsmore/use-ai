import React, { useEffect, useRef, useState } from 'react';
import { useTheme } from '../theme';

/** How long the button shows that the copy worked. */
const COPIED_MS = 2000;

export interface CopyButtonProps {
  /** Returns the text to copy. Called on click, so it is current while an answer streams. */
  getText: () => string;
  /** Tooltip and accessible name. */
  label: string;
  /** Replaces `label` for a moment after the text was copied. */
  copiedLabel: string;
  testId: string;
}

/** An icon button that copies text and shows a check mark once it is on the clipboard. */
export function CopyButton({ getText, label, copiedLabel, testId }: CopyButtonProps) {
  const theme = useTheme();
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(resetTimer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(getText());
    } catch (error) {
      // The clipboard is missing on an insecure origin and can be denied by the
      // browser. The button then never claims that it copied.
      console.warn('[useAI] Could not copy to the clipboard:', error);
      return;
    }
    setCopied(true);
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  const currentLabel = copied ? copiedLabel : label;
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={() => void copy()}
      title={currentLabel}
      aria-label={currentLabel}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '26px',
        height: '26px',
        padding: 0,
        border: 'none',
        borderRadius: '6px',
        background: 'transparent',
        color: theme.secondaryTextColor,
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {copied ? (
          <polyline points="20 6 9 17 4 12" />
        ) : (
          <>
            <rect x="9" y="9" width="12" height="12" rx="2" />
            <path d="M5 15V5a2 2 0 0 1 2-2h10" />
          </>
        )}
      </svg>
    </button>
  );
}
