import type { Element, Root } from 'hast';

export const CURSOR_CLASS = 'use-ai-streaming-cursor';

// Keep the cursor outside inline formatting such as links and emphasis.
const INLINE_ELEMENTS = new Set(['a', 'code', 'del', 'em', 'img', 'strong', 'sup']);

function blockCode(node: Root | Element) {
  if (node.type !== 'element' || node.tagName !== 'pre') return;
  const code = node.children[0];
  if (code?.type === 'element' && code.tagName === 'code') return code;
}

// Keep the code text node stable when the cursor disappears so selections survive.
function splitFinalLineBreaks(node: Root | Element): void {
  const code = blockCode(node);
  if (code) {
    const text = code.children[0];
    if (text?.type === 'text' && text.value.endsWith('\n') && text.value.length > 1) {
      text.value = text.value.slice(0, -1);
      code.children.push({ type: 'text', value: '\n' });
    }
    return;
  }
  for (const child of node.children) {
    if (child.type === 'element') splitFinalLineBreaks(child);
  }
}

function placeCursor(node: Root | Element, cursor: Element): boolean {
  const code = blockCode(node);
  if (code) {
    const last = code.children.at(-1);
    const beforeNewline = last?.type === 'text' && last.value === '\n';
    code.children.splice(beforeNewline ? -1 : code.children.length, 0, cursor);
    return true;
  }

  const { children } = node;
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (child.type === 'element' && child.properties?.dataFootnotes) continue;

    const isText = child.type === 'text' && child.value.trim().length > 0;
    const isInline = child.type === 'element' && INLINE_ELEMENTS.has(child.tagName);
    if (isText || isInline) {
      children.splice(i + 1, 0, cursor);
      return true;
    }
    if (child.type === 'element' && placeCursor(child, cursor)) return true;
  }
  return false;
}

export function rehypeStreamingCursor({ streaming }: { streaming: boolean }) {
  return (tree: Root) => {
    splitFinalLineBreaks(tree);
    if (streaming) {
      placeCursor(tree, { type: 'element', tagName: 'span', properties: { className: [CURSOR_CLASS] }, children: [] });
    }
  };
}
