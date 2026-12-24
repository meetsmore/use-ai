import { useState, useCallback, useRef, useMemo } from 'react';

export interface UsePromptStateOptions {
  /** System prompt to include in state */
  systemPrompt?: string;
}

export interface UsePromptStateReturn {
  /** Updates the prompt and suggestions for a specific component */
  updatePrompt: (id: string, prompt?: string, suggestions?: string[]) => void;
  /** All suggestions aggregated from registered components */
  aggregatedSuggestions: string[];
  /** Builds the state from the system prompt and the prompts registered now. Read when something is sent. */
  buildStateFromPrompts: () => { context: string } | null;
}

/**
 * Hook for managing prompt state across multiple useAI hooks.
 *
 * Handles:
 * - Storing prompts and suggestions per component
 * - Aggregating suggestions from all components
 *
 * The prompts are kept here only. What goes to the server is built from them when it is
 * sent (`buildStateFromPrompts`), so a prompt that changes tells nobody.
 */
export function usePromptState({
  systemPrompt,
}: UsePromptStateOptions): UsePromptStateReturn {
  const promptsRef = useRef<Map<string, string>>(new Map());
  const suggestionsRef = useRef<Map<string, string[]>>(new Map());
  const [suggestionsVersion, setSuggestionsVersion] = useState(0);

  // Build state from all prompts
  const buildStateFromPrompts = useCallback(() => {
    const promptParts: string[] = [];
    if (systemPrompt) {
      promptParts.push(systemPrompt);
    }
    for (const [, prompt] of promptsRef.current.entries()) {
      if (prompt) {
        promptParts.push(prompt);
      }
    }
    return promptParts.length > 0 ? { context: promptParts.join('\n\n---\n\n') } : null;
  }, [systemPrompt]);

  const updatePrompt = useCallback((id: string, prompt?: string, suggestions?: string[]) => {
    if (prompt) {
      promptsRef.current.set(id, prompt);
    } else {
      promptsRef.current.delete(id);
    }

    const hadSuggestions = suggestionsRef.current.has(id);
    if (suggestions && suggestions.length > 0) {
      suggestionsRef.current.set(id, suggestions);
      if (!hadSuggestions) setSuggestionsVersion(v => v + 1);
    } else {
      suggestionsRef.current.delete(id);
      if (hadSuggestions) setSuggestionsVersion(v => v + 1);
    }
  }, []);

  const aggregatedSuggestions = useMemo(() => {
    const allSuggestions: string[] = [];
    suggestionsRef.current.forEach((suggestions) => {
      allSuggestions.push(...suggestions);
    });
    return allSuggestions;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestionsVersion]);

  return {
    updatePrompt,
    aggregatedSuggestions,
    buildStateFromPrompts,
  };
}
