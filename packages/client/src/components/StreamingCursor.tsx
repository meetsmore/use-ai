import React, { useEffect, useRef } from 'react';
import { useTheme } from '../theme';
import { CURSOR_CLASS } from './rehypeStreamingCursor';

function StreamingCursor() {
  const theme = useTheme();
  const ref = useRef<HTMLSpanElement>(null);

  // Animated from here rather than with a <style> of keyframes, whose text would
  // become part of the answer's `textContent`.
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const animation = ref.current?.animate?.(
      [{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0, offset: 0.5 }, { opacity: 0 }],
      { duration: 1000, iterations: Infinity },
    );
    return () => animation?.cancel();
  }, []);

  return (
    <span
      ref={ref}
      data-testid="streaming-cursor"
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: '2px',
        height: '1em',
        marginLeft: '1px',
        verticalAlign: '-0.15em',
        background: theme.primaryColor,
      }}
    />
  );
}

/** The `span` of an answer. Markdown itself produces none, so only the cursor is special. */
export function MarkdownSpan({ className, children }: { className?: string; children?: React.ReactNode }) {
  if (className === CURSOR_CLASS) return <StreamingCursor />;
  return <span className={className}>{children}</span>;
}
