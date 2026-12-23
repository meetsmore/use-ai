import React, { useEffect, useRef } from 'react';
import { useStrings, useTheme } from '../../theme';

const LINE_WIDTHS = ['88%', '64%'];

/**
 * Two pulsing lines that stand in for an answer that has no text yet.
 *
 * The `dots` class has no style of its own: it marks "still waiting for the
 * answer", which the E2E suites look for.
 */
export function AnswerPlaceholder() {
  const theme = useTheme();
  const strings = useStrings();
  const ref = useRef<HTMLDivElement>(null);

  // Animated from here rather than with a <style> of keyframes, whose text would
  // become part of the message's `textContent`.
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const animation = ref.current?.animate?.(
      [{ opacity: 1 }, { opacity: 0.4 }, { opacity: 1 }],
      { duration: 1400, iterations: Infinity },
    );
    return () => animation?.cancel();
  }, []);

  return (
    <div
      ref={ref}
      className="dots"
      role="status"
      aria-label={strings.input.thinking}
      style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '4px 0' }}
    >
      {LINE_WIDTHS.map(width => (
        <div key={width} style={{ width, height: '12px', background: theme.borderColor }} />
      ))}
    </div>
  );
}
