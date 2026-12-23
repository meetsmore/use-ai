import { createContext, useContext } from 'react';
import type React from 'react';

/** Props for a component that renders one fenced code block in an answer. */
export interface ChatCodeBlockRendererProps {
  /**
   * The block's source, without the fences and the trailing newline.
   * Updated as the answer streams; the code may be incomplete.
   */
  code: string;
  /**
   * The language on the opening fence, e.g. `"viz"` for a block opened with
   * ```` ```viz ````.
   */
  language: string;
}

/** The text of a table in an answer, without markdown formatting. */
export interface ChatTableData {
  headers: string[];
  /** The rows under the header. */
  rows: string[][];
}

/** A file format offered in the download menu of a table. */
export interface ChatTableExporter {
  /** The menu item, e.g. `"Excel (.xlsx)"`. */
  label: string;
  /**
   * Builds the file. Cell text comes from the model as is: write it as text, not
   * as a formula, if the format has formulas.
   */
  toBlob: (table: ChatTableData) => Blob | Promise<Blob>;
}

/**
 * How things inside an answer are drawn, as opposed to `chatComponents`, which
 * replaces whole regions of the chat UI.
 */
export interface UseAIChatRenderers {
  /**
   * Renders fenced code blocks by their language instead of as plain code. A
   * registered language replaces the whole block, including its label and copy
   * button; any other language keeps the built-in rendering.
   *
   * Renderers receive incomplete code during streaming. If rendering throws,
   * the block falls back to plain code and retries when its code, language,
   * or registered component changes.
   *
   * Define the components at module level. A component created during render
   * is a new type each time, so React remounts the block on every streamed
   * token and anything inside it (a chart, a selection) is thrown away.
   *
   * @example
   * ```tsx
   * const codeBlocks = { viz: VizBlock };
   * <UseAIProvider chatRenderers={{ codeBlocks }} />
   * ```
   */
  codeBlocks?: Record<string, React.ComponentType<ChatCodeBlockRendererProps>>;

  /**
   * More formats for the download menu of tables, by file extension without the
   * dot. CSV is built in; a `csv` entry replaces it.
   *
   * @example
   * ```tsx
   * const tableExporters = { xlsx: { label: 'Excel (.xlsx)', toBlob: buildXlsx } };
   * <UseAIProvider chatRenderers={{ tableExporters }} />
   * ```
   */
  tableExporters?: Record<string, ChatTableExporter>;
}

const EMPTY_RENDERERS: UseAIChatRenderers = {};

/**
 * Carries `chatRenderers` from `UseAIProvider` to wherever an answer is drawn.
 * It is a context rather than a prop so the renderers also apply when a custom
 * `Message` slot renders `DefaultMessage` or `MarkdownContent` itself.
 */
export const ChatRenderersContext = createContext<UseAIChatRenderers>(EMPTY_RENDERERS);

export function useChatRenderers(): UseAIChatRenderers {
  return useContext(ChatRenderersContext);
}
