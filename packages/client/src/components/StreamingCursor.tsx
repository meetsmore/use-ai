import React, { useEffect, useRef } from 'react';
import { useTheme } from '../theme';

/** The parts of a hast node that placing the cursor needs. */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  /** Where the node is in the markdown. Missing on nodes that remark adds itself. */
  position?: { end: { offset?: number } };
}

const CURSOR_CLASS = 'use-ai-streaming-cursor';

/** Elements the cursor goes after rather than into, so it takes no underline or fill from them. */
const INLINE_ELEMENTS = new Set(['a', 'code', 'del', 'em', 'img', 'strong', 'sup']);

/** Puts the cursor after the last visible text or image under `parent`, or in a code block that is still empty. Returns whether it did. */
function placeCursor(parent: HastNode, cursor: HastNode): boolean {
  const children = parent.children ?? [];
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    // Not part of the text being written: see `partBeingWritten`.
    if (child.properties?.dataFootnotes || child.properties?.dataFootnoteBackref) continue;
    const isInline = child.type !== 'element' || (INLINE_ELEMENTS.has(child.tagName!) && parent.tagName !== 'pre');
    if (!isInline) {
      if (placeCursor(child, cursor)) return true;
      if (parent.tagName === 'pre' && child.tagName === 'code') {
        // The box of a code block shows before its first code does.
        child.children = [cursor, ...(child.children ?? [])];
        return true;
      }
    } else if (child.type === 'element' || child.value?.trim()) {
      children.splice(i + 1, 0, cursor);
      return true;
    }
  }
  return false;
}

function endOf(node: HastNode): number {
  return node.position?.end.offset ?? -1;
}

/**
 * Footnotes are drawn at the bottom of the answer wherever the markdown defines
 * them, so the last thing on screen is not always the last one written. Returns the
 * footnote that is being written, or the whole answer, whose footnotes
 * `placeCursor` skips.
 */
function partBeingWritten(tree: HastNode): HastNode {
  const blocks = tree.children ?? [];
  const footnotes = blocks
    .find((block) => block.properties?.dataFootnotes)
    ?.children?.find((child) => child.tagName === 'ol')
    ?.children?.filter((child) => child.tagName === 'li') ?? [];
  const bodyEnd = Math.max(...blocks.map(endOf));
  return footnotes.find((footnote) => endOf(footnote) > bodyEnd
    && footnotes.every((other) => endOf(other) <= endOf(footnote))) ?? tree;
}

/**
 * Splits the line break that ends every code block into its own text node. The
 * cursor then fits in front of it, on the last line of code, and the code's own text
 * node is the same with and without the cursor. That keeps a selection in it alive
 * when the run ends.
 */
function splitFinalLineBreaks(node: HastNode): void {
  for (const child of node.children ?? []) {
    if (node.tagName === 'pre' && child.tagName === 'code') {
      const text = child.children?.[0];
      if (text?.value?.endsWith('\n') && text.value.length > 1) {
        child.children = [{ ...text, value: text.value.slice(0, -1) }, { type: 'text', value: '\n' }];
      }
    } else {
      splitFinalLineBreaks(child);
    }
  }
}

/**
 * rehype plugin that puts a cursor at the end of an answer while it streams.
 *
 * It works on the parsed tree because the cursor has to be inside the last
 * paragraph, list item or cell: next to the rendered markdown it would drop to a
 * line of its own.
 */
export function rehypeStreamingCursor({ streaming }: { streaming: boolean }) {
  return (tree: HastNode) => {
    splitFinalLineBreaks(tree);
    if (!streaming) return;
    placeCursor(partBeingWritten(tree), { type: 'element', tagName: 'span', properties: { className: [CURSOR_CLASS] }, children: [] });
  };
}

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
