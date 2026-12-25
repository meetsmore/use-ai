import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import type { AgentInfo } from '../types';
import { logger } from '../utils/logger';

export interface UseAgentSelectionOptions {
  /** The agents the server of the current connection offers (`ConnectionState.agents`). */
  serverAgents: AgentInfo[];
  /** That server's default agent, or `null` before it said. */
  defaultAgent: string | null;
  /**
   * Optional list of agent IDs to show in the UI.
   * When provided, only agents with these IDs will be shown (if they exist on the server).
   * If the list is empty or no agents match, falls back to the default agent.
   */
  visibleAgentIds?: AgentInfo['id'][];
}

export interface UseAgentSelectionReturn {
  /** List of available agents from the server */
  availableAgents: AgentInfo[];
  /** The default agent ID from the server */
  defaultAgent: string | null;
  /** The currently selected agent ID (null means use server default) */
  selectedAgent: string | null;
  /** Sets the agent to use for requests (null to use server default) */
  setAgent: (agentId: string | null) => void;
  /**
   * The selected agent as it is now, for a run that is sent before the next render (a
   * `setAgent()` followed by a send). The same function on every render.
   */
  getSelectedAgent: () => string | null;
}

/**
 * Filters server agents based on the provided visibleAgentIds (list of IDs).
 * - If visibleAgentIds is undefined, returns all server agents.
 * - If visibleAgentIds is empty array or no matches found, logs warning and falls back to default agent.
 * - Otherwise, returns matched agents in config order.
 */
function filterAgents(
  serverAgents: AgentInfo[],
  defaultAgentId: string | null,
  visibleAgentIds?: string[]
): AgentInfo[] {
  // Helper to get default agent fallback
  const getDefaultAgentFallback = (): AgentInfo[] => {
    const defaultAgentInfo = serverAgents.find(a => a.id === defaultAgentId);
    return defaultAgentInfo ? [defaultAgentInfo] : serverAgents;
  };

  // visibleAgentIds is undefined - return all server agents
  if (visibleAgentIds === undefined) {
    return serverAgents;
  }

  // Empty array - warn and fallback to default agent
  if (visibleAgentIds.length === 0) {
    console.warn('[AgentSelection] visibleAgentIds is empty array, falling back to default agent');
    return getDefaultAgentFallback();
  }

  // Create a map of server agents for quick lookup
  const serverAgentMap = new Map(serverAgents.map(a => [a.id, a]));

  // Filter based on config IDs, preserving config order
  const matchedAgents = visibleAgentIds
    .filter(id => serverAgentMap.has(id))
    .map(id => serverAgentMap.get(id)!);

  // No matches found - warn and fallback to default agent
  if (matchedAgents.length === 0) {
    console.warn('[AgentSelection] No agents in visibleAgentIds match server agents, falling back to default agent');
    return getDefaultAgentFallback();
  }

  return matchedAgents;
}

/**
 * Hook for managing agent selection state.
 *
 * Features:
 * - Tracks the user's selection
 * - Filters the server's agents based on visibleAgentIds (list of IDs)
 *
 * The selection belongs to the page: it is kept here only, and goes to the server with each
 * run (`getSelectedAgent`). It stays when the connection is replaced.
 *
 * @example
 * ```typescript
 * const {
 *   availableAgents,
 *   defaultAgent,
 *   selectedAgent,
 *   setAgent,
 * } = useAgentSelection({ serverAgents: connection.agents, defaultAgent: connection.defaultAgent });
 *
 * // Select a specific agent
 * setAgent('claude-3-5-sonnet');
 *
 * // Reset to server default
 * setAgent(null);
 * ```
 *
 * @example
 * ```typescript
 * // With visibleAgentIds to filter agents by ID
 * const {
 *   availableAgents, // Only includes agents with these IDs
 * } = useAgentSelection({
 *   serverAgents: connection.agents,
 *   defaultAgent: connection.defaultAgent,
 *   visibleAgentIds: ['claude-sonnet', 'claude-opus']
 * });
 * ```
 */
export function useAgentSelection({
  serverAgents,
  defaultAgent,
  visibleAgentIds,
}: UseAgentSelectionOptions): UseAgentSelectionReturn {
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);

  // Filter agents based on config
  const availableAgents = useMemo(
    () => filterAgents(serverAgents, defaultAgent, visibleAgentIds),
    [serverAgents, defaultAgent, visibleAgentIds]
  );

  // The selection as it is now, for a run that is sent before the next render.
  const selectedAgentRef = useRef<string | null>(null);
  /**
   * Sets the agent to use for requests.
   * Pass null to reset to server default.
   */
  const setAgent = useCallback((agentId: string | null) => {
    selectedAgentRef.current = agentId;
    setSelectedAgent(agentId);
    logger.debug('[AgentSelection] Agent set to:', agentId ?? 'server default');
  }, []);
  const getSelectedAgent = useCallback(() => selectedAgentRef.current, []);

  // Auto-select the appropriate agent when visibleAgentIds is provided
  // Priority: 1) defaultAgent if it's in availableAgents, 2) first available agent
  useEffect(() => {
    if (selectedAgent === null && availableAgents.length > 0 && !availableAgents.some(a => a.id === defaultAgent)) {
      // Default agent is not available, select the first configured agent
      const firstAgentId = availableAgents[0].id;
      setAgent(firstAgentId);
    }
  }, [availableAgents, selectedAgent, defaultAgent, setAgent]);

  return {
    availableAgents,
    defaultAgent,
    selectedAgent,
    setAgent,
    getSelectedAgent,
  };
}
