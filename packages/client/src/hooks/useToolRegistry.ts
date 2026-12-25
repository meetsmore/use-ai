import { useCallback, useRef } from 'react';
import type { ToolsDefinition } from '../defineTool';
import { convertToolsToDefinitions, executeDefinedTool } from '../defineTool';
import type { PageTools } from '../providers/chat/runToolCalls';
import { isErrorResult } from '../utils/toolCalls';
import { logger } from '../utils/logger';

export interface RegisterToolsOptions {
  /** Mark component as invisible (no visual state, skip prompt wait) */
  invisible?: boolean;
}

export interface UseToolRegistryOptions {
  /** Builds the aggregated state from all registered prompts */
  buildState: () => unknown;
}

export interface UseToolRegistryReturn {
  /** Registers tools for a specific component */
  registerTools: (id: string, tools: ToolsDefinition, options?: RegisterToolsOptions) => void;
  /** Unregisters tools for a specific component */
  unregisterTools: (id: string) => void;
  /** Signals that a component has completed its registration in useLayoutEffect */
  signalReady: (id: string) => void;
  /** Registers a waiter function for a component (called when tool exec needs to wait for re-render) */
  registerWaiter: (id: string, waiter: () => Promise<void>) => void;
  /** Unregisters a waiter function */
  unregisterWaiter: (id: string) => void;
  /**
   * The registered tools as a run and the client use them: look one up, call it, wait for
   * the page to render what it changed, and read the definitions and the state that go to
   * the server. Each reads what is registered at that moment. The same object for the life
   * of the hook.
   */
  pageTools: PageTools;
}

/**
 * The tools of the page: what the mounted `useAI()` hooks registered, and the wait for a
 * component to render again after one of its tools ran.
 *
 * This is the part of tool handling that needs React. Which calls are made, their
 * approvals and their results belong to the run (`RunToolCalls`), which gets
 * {@link UseToolRegistryReturn.pageTools} to reach the tools.
 *
 * Registering a tool renders nothing and tells nobody: whoever needs the tools reads them
 * from `pageTools` when it uses them.
 */
export function useToolRegistry({ buildState }: UseToolRegistryOptions): UseToolRegistryReturn {
  // ── Registry State ──────────────────────────────────────────────────────

  const toolRegistryRef = useRef<Map<string, ToolsDefinition>>(new Map());
  const toolOwnershipRef = useRef<Map<string, string>>(new Map());
  const invisibleRef = useRef<Set<string>>(new Set());

  // Ready state tracking for each component
  const readyStateRef = useRef<Map<string, boolean>>(new Map());
  const readyListenersRef = useRef<Set<() => void>>(new Set());

  // ── Waiter State ────────────────────────────────────────────────────────

  const waitersRef = useRef<Map<string, () => Promise<void>>>(new Map());

  // ── Registry Methods ────────────────────────────────────────────────────

  const registerTools = useCallback((
    id: string,
    tools: ToolsDefinition,
    options?: RegisterToolsOptions
  ) => {
    toolRegistryRef.current.set(id, tools);

    // Mark as NOT ready - will be set ready by signalReady in useLayoutEffect
    readyStateRef.current.set(id, false);

    Object.keys(tools).forEach(toolName => {
      toolOwnershipRef.current.set(toolName, id);
    });

    if (options?.invisible) {
      invisibleRef.current.add(id);
    } else {
      invisibleRef.current.delete(id);
    }
  }, []);

  const signalReady = useCallback((id: string) => {
    if (!toolRegistryRef.current.has(id)) {
      return;
    }
    readyStateRef.current.set(id, true);
    readyListenersRef.current.forEach(listener => listener());
  }, []);

  const unregisterTools = useCallback((id: string) => {
    const tools = toolRegistryRef.current.get(id);
    if (tools) {
      Object.keys(tools).forEach(toolName => {
        toolOwnershipRef.current.delete(toolName);
      });
    }

    toolRegistryRef.current.delete(id);
    readyStateRef.current.delete(id);
    invisibleRef.current.delete(id);

    readyListenersRef.current.forEach(listener => listener());
  }, []);

  /** The tools of every component that is registered now, by name. */
  const allTools = useCallback((): ToolsDefinition => {
    const tools: ToolsDefinition = {};
    toolRegistryRef.current.forEach((toolSet) => {
      Object.assign(tools, toolSet);
    });
    return tools;
  }, []);

  /**
   * Waits for tools to stabilize using React lifecycle signaling.
   *
   * Strategy:
   * 1. Wait for the next macrotask to let React process pending state updates
   * 2. Wait for all registered components to signal ready
   * 3. Safety timeout to prevent infinite waiting
   */
  const waitForToolsToStabilize = useCallback(async (): Promise<void> => {
    const maxWaitMs = 500;

    const checkAllReady = (): boolean => {
      if (readyStateRef.current.size === 0) return true;
      for (const ready of readyStateRef.current.values()) {
        if (!ready) return false;
      }
      return true;
    };

    await new Promise(resolve => setTimeout(resolve, 0));

    if (checkAllReady()) {
      return;
    }

    return new Promise<void>((resolve) => {
      let safetyTimeout: ReturnType<typeof setTimeout> | null = null;
      let resolved = false;

      const cleanup = () => {
        if (resolved) return;
        resolved = true;
        if (safetyTimeout) clearTimeout(safetyTimeout);
        readyListenersRef.current.delete(onReadyChange);
      };

      const onReadyChange = () => {
        if (resolved) return;
        if (checkAllReady()) {
          cleanup();
          resolve();
        }
      };

      safetyTimeout = setTimeout(() => {
        cleanup();
        resolve();
      }, maxWaitMs);

      readyListenersRef.current.add(onReadyChange);
      onReadyChange();
    });
  }, []);

  // ── Waiter Methods ──────────────────────────────────────────────────────

  const registerWaiter = useCallback((id: string, waiter: () => Promise<void>) => {
    waitersRef.current.set(id, waiter);
  }, []);

  const unregisterWaiter = useCallback((id: string) => {
    waitersRef.current.delete(id);
  }, []);

  // ── The Tools As a Run Uses Them ────────────────────────────────────────

  const buildStateRef = useRef(buildState);
  buildStateRef.current = buildState;

  const pageTools = useRef<PageTools>({
    get: name => allTools()[name],
    tools: () => convertToolsToDefinitions(allTools()),
    state: () => buildStateRef.current(),
    execute: (name, input, ctx) => {
      logger.debug(`[useToolRegistry] Tool "${name}" owned by component:`, toolOwnershipRef.current.get(name));
      return executeDefinedTool(allTools(), name, input, ctx);
    },
    settle: async (name, result) => {
      const ownerId = toolOwnershipRef.current.get(name);
      const isError = isErrorResult(result);
      const ownerIsInvisible = ownerId ? invisibleRef.current.has(ownerId) : false;

      // Wait for prompt to update (via waiter registered by useAI) unless it's an error or invisible
      if (ownerId && !isError && !ownerIsInvisible) {
        const waiter = waitersRef.current.get(ownerId);
        if (waiter) {
          logger.debug(`[useToolRegistry] Waiting for prompt change from ${ownerId}...`);
          await waiter();
          logger.debug('[useToolRegistry] Prompt change wait complete');
        }
      } else if (isError) {
        logger.debug('[useToolRegistry] Tool returned error, skipping prompt wait');
      } else if (ownerIsInvisible) {
        logger.debug('[useToolRegistry] Component is invisible, skipping prompt wait');
      }

      // Wait for tools to stabilize after execution (navigation/mount-unmount)
      logger.debug('[useToolRegistry] Waiting for tools to stabilize...');
      await waitForToolsToStabilize();
      logger.debug('[useToolRegistry] Tools stabilized');
    },
  }).current;

  return {
    registerTools,
    unregisterTools,
    signalReady,
    registerWaiter,
    unregisterWaiter,
    pageTools,
  };
}
