import React from 'react';
import { MarkdownTable, MarkdownTableCell, MarkdownTableHeaderCell } from './MarkdownTable';
import type { ChatTableData } from './chatRenderers';
import ReactMarkdown, { uriTransformer } from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useStrings, useTheme } from '../theme';
import { useChatRenderers, type ChatCodeBlockRendererProps } from './chatRenderers';
import { CopyButton } from './CopyButton';

export interface MarkdownContentProps {
  content: string;
}

const REMARK_PLUGINS = [remarkGfm];

/** The parts of a hast node that a fenced code block or a table needs. */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown; alt?: unknown; dataFootnoteRef?: unknown };
  children?: HastNode[];
}

function textOf(node: HastNode): string {
  // Raw HTML is shown as the text it is written as.
  if (node.type === 'text' || node.type === 'raw') return node.value ?? '';
  // The number of a footnote would read as part of the value: `16,500[^1]` as 16,5001.
  if (node.properties?.dataFootnoteRef) return '';
  if (node.tagName === 'img') return typeof node.properties?.alt === 'string' ? node.properties.alt : '';
  return (node.children ?? []).map(textOf).join('');
}

/** Reads a `<pre><code>` block. `language` is null when the fence names none. */
function readCodeBlock(pre: HastNode | undefined): { language: string | null; code: string } | null {
  const code = pre?.children?.find((child) => child.type === 'element' && child.tagName === 'code');
  if (!code) return null;
  const classNames = code.properties?.className;
  const languageClass = (Array.isArray(classNames) ? classNames : []).find(
    (name): name is string => typeof name === 'string' && name.startsWith('language-'),
  );
  return {
    language: languageClass ? languageClass.slice('language-'.length) : null,
    // The fenced block's text always ends with the newline before the closing
    // fence (or before the end of an unclosed one).
    code: textOf(code).replace(/\n$/, ''),
  };
}

const CODE_FONT_FAMILY = 'ui-monospace, SFMono-Regular, "SF Mono", Consolas, monospace';

/** The built-in code block: the fence's language and a copy button above the code. */
function DefaultCodeBlock({ language, code, children }: {
  language: string | null;
  code: string;
  children?: React.ReactNode;
}) {
  const theme = useTheme();
  const strings = useStrings();
  return (
    <div style={{ margin: '0.5em 0' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          marginBottom: '4px',
          fontSize: '0.85em',
          fontFamily: CODE_FONT_FAMILY,
          color: theme.secondaryTextColor,
          // Keeps the label out of a selection that spans the block.
          userSelect: 'none',
          // Safari only knows the prefixed name, and React does not add it.
          WebkitUserSelect: 'none',
        }}
      >
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {language}
        </span>
        <CopyButton
          getText={() => code}
          label={strings.codeBlock.copy}
          copiedLabel={strings.codeBlock.copied}
          testId="code-block-copy-button"
        />
      </div>
      <pre
        style={{
          margin: 0,
          padding: '0.75em',
          background: theme.codeBlockBackground,
          border: `1px solid ${theme.borderColor}`,
          overflow: 'auto',
          fontSize: '0.85em',
          fontFamily: CODE_FONT_FAMILY,
        }}
      >
        {children}
      </pre>
    </div>
  );
}

interface CodeBlockErrorBoundaryProps extends ChatCodeBlockRendererProps {
  Renderer: React.ComponentType<ChatCodeBlockRendererProps>;
  fallback: React.ReactNode;
}

type CodeBlockErrorBoundaryState = Pick<CodeBlockErrorBoundaryProps, 'code' | 'language' | 'Renderer'> & {
  hasError: boolean;
};

/** Isolates renderer errors and retries on new input without remounting healthy blocks. */
class CodeBlockErrorBoundary extends React.Component<CodeBlockErrorBoundaryProps, CodeBlockErrorBoundaryState> {
  state: CodeBlockErrorBoundaryState = {
    code: this.props.code,
    language: this.props.language,
    Renderer: this.props.Renderer,
    hasError: false,
  };

  static getDerivedStateFromProps(
    props: CodeBlockErrorBoundaryProps,
    state: CodeBlockErrorBoundaryState,
  ): CodeBlockErrorBoundaryState | null {
    if (props.code !== state.code || props.language !== state.language || props.Renderer !== state.Renderer) {
      return { code: props.code, language: props.language, Renderer: props.Renderer, hasError: false };
    }
    return null;
  }

  static getDerivedStateFromError(): Partial<CodeBlockErrorBoundaryState> {
    return { hasError: true };
  }

  render() {
    const { Renderer, code, language, fallback } = this.props;
    return this.state.hasError ? fallback : <Renderer code={code} language={language} />;
  }
}

/**
 * A fenced code block. A language registered in `chatRenderers.codeBlocks`
 * replaces the whole block; anything else gets the built-in one.
 *
 * Declared once at module level like the rest of `MARKDOWN_COMPONENTS`: it
 * reads the renderers from context instead of closing over them, so the map
 * never changes identity (see below).
 */
function CodeBlock({ node, children }: { node?: HastNode; children?: React.ReactNode }) {
  const { codeBlocks } = useChatRenderers();
  const { language, code } = readCodeBlock(node) ?? { language: null, code: '' };
  const fallback = <DefaultCodeBlock language={language} code={code}>{children}</DefaultCodeBlock>;
  const Renderer = language !== null && codeBlocks && Object.hasOwn(codeBlocks, language)
    ? codeBlocks[language]
    : undefined;
  if (language !== null && Renderer) {
    return <CodeBlockErrorBoundary code={code} language={language} Renderer={Renderer} fallback={fallback} />;
  }
  return fallback;
}

function childrenNamed(node: HastNode | undefined, tagName: string): HastNode[] {
  return (node?.children ?? []).filter((child) => child.tagName === tagName);
}

/** Reads the cell text of a `<table>`, as its copy and download need it. */
function readTable(table: HastNode | undefined): ChatTableData {
  const [headers = [], ...rows] = [...childrenNamed(table, 'thead'), ...childrenNamed(table, 'tbody')]
    .flatMap((section) => childrenNamed(section, 'tr'))
    .map((row) => [...childrenNamed(row, 'th'), ...childrenNamed(row, 'td')].map((cell) => textOf(cell).trim()));
  return { headers, rows };
}

function Table({ node, children }: { node?: HastNode; children?: React.ReactNode }) {
  return <MarkdownTable table={readTable(node)}>{children}</MarkdownTable>;
}

/**
 * This map must stay a module-level constant.
 *
 * react-markdown re-creates its element tree on every render, and React
 * reconciles that tree by component identity. If the `components` map were
 * built inside the render function, every entry would be a brand new function
 * on each render, so React would unmount and remount the whole subtree instead
 * of updating it. During streaming that happens on every token: the browser
 * throws away and rebuilds the entire answer many times per second, which
 * destroys any text selection the user is making and makes the scroll position
 * jump. Keeping it stable lets React update text nodes in place, so a
 * selection survives the stream.
 */
const MARKDOWN_COMPONENTS: Components = {
  // Override default element rendering for better chat styling
  p: ({ children }) => <p style={{ margin: '0 0 0.5em 0' }}>{children}</p>,
  // Ensure last paragraph has no margin
  h1: ({ children }) => <h1 style={{ margin: '0 0 0.5em 0', fontSize: '1.25em', fontWeight: 600 }}>{children}</h1>,
  h2: ({ children }) => <h2 style={{ margin: '0 0 0.5em 0', fontSize: '1.15em', fontWeight: 600 }}>{children}</h2>,
  h3: ({ children }) => <h3 style={{ margin: '0 0 0.5em 0', fontSize: '1.05em', fontWeight: 600 }}>{children}</h3>,
  ul: ({ children }) => <ul style={{ margin: '0 0 0.5em 0', paddingLeft: '1.5em' }}>{children}</ul>,
  ol: ({ children }) => <ol style={{ margin: '0 0 0.5em 0', paddingLeft: '1.5em' }}>{children}</ol>,
  li: ({ children }) => <li style={{ marginBottom: '0.25em' }}>{children}</li>,
  // `inline` is false inside a `<pre>`, also for a fence that names no language.
  code: ({ inline, className, children, ...props }) => {
    if (inline) {
      return (
        <code
          style={{
            backgroundColor: 'rgba(0, 0, 0, 0.1)',
            padding: '0.1em 0.3em',
            borderRadius: '3px',
            fontSize: '0.9em',
            fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Consolas, monospace',
          }}
          {...props}
        >
          {children}
        </code>
      );
    }
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
  pre: CodeBlock as Components['pre'],
  blockquote: ({ children }) => (
    <blockquote
      style={{
        margin: '0.5em 0',
        paddingLeft: '1em',
        borderLeft: '3px solid rgba(0, 0, 0, 0.2)',
        color: 'inherit',
        opacity: 0.9,
      }}
    >
      {children}
    </blockquote>
  ),
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        color: 'inherit',
        textDecoration: 'underline',
        textUnderlineOffset: '2px',
      }}
    >
      {children}
    </a>
  ),
  hr: () => (
    <hr
      style={{
        margin: '0.75em 0',
        border: 'none',
        borderTop: '1px solid rgba(0, 0, 0, 0.2)',
      }}
    />
  ),
  table: Table as Components['table'],
  th: MarkdownTableHeaderCell,
  td: MarkdownTableCell,
  // Render images as links to prevent automatic HTTP requests.
  // <img> tags fire GET requests on render, which could be exploited
  // via prompt injection to exfiltrate sensitive data through URLs.
  img: ({ src, alt }) => (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        color: 'inherit',
        textDecoration: 'underline',
        textUnderlineOffset: '2px',
      }}
    >
      {alt || 'Image'}
    </a>
  ),
};

/**
 * Renders markdown content with appropriate styling for the chat panel.
 *
 * Memoized on `content`: the chat panel re-renders on every streaming token,
 * and without this every message in the history would be re-parsed each time.
 */
export const MarkdownContent = React.memo(function MarkdownContent({ content }: MarkdownContentProps) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      components={MARKDOWN_COMPONENTS}
      // Links are sanitized by default, images are not. Without this,
      // `![x](javascript:alert(1))` becomes a clickable `javascript:` link
      // because the `img` override above renders images as `<a href={src}>`.
      transformImageUri={uriTransformer}
    >
      {content}
    </ReactMarkdown>
  );
});
