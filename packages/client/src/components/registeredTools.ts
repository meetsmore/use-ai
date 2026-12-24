import { createContext, useContext } from 'react';
import type { ToolsDefinition } from '../defineTool';

const NO_TOOLS: ToolsDefinition = {};

/**
 * Carries the client tools from `UseAIProvider` to the tool call rows, keyed by
 * the name the AI calls them by (with the `useAI` id prefix). A context for the
 * same reason as `ChatRenderersContext`: the rows also work when a custom
 * `Message` slot renders `DefaultMessage` itself.
 */
export const RegisteredToolsContext = createContext<ToolsDefinition>(NO_TOOLS);

export function useRegisteredTools(): ToolsDefinition {
  return useContext(RegisteredToolsContext);
}
