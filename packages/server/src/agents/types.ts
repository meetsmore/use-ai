import type { ModelMessage } from 'ai';
import type { ToolDefinition, AGUIEvent, ToolApprovalRequestEvent, UseAIClientMessage } from '../types';

/**
 * The user's answer to a tool approval request.
 * `modifiedArgs` is set only on an approval that carried edited arguments.
 */
export interface ToolApprovalResult {
  approved: boolean;
  reason?: string;
  modifiedArgs?: Record<string, unknown>;
}

/**
 * One client connection, whatever protocol carries it. The server accepts every
 * connection through this interface, so protocol details stay in its implementations.
 */
export interface ClientConnection {
  /** Identifies the connection for the lifetime of the session. */
  readonly id: string;
  /** Address the connection came from, used for rate limiting. */
  readonly ipAddress: string;
  /** Whether the connection is still open. */
  readonly connected: boolean;
  /** Sends a named payload to the client. `event` carries an AG-UI event. */
  emit(name: string, data?: unknown): void;
  /** Registers the handler for messages from the client. */
  onMessage(handler: (message: UseAIClientMessage) => void): void;
  /** Registers the handler for the connection closing, for any reason. */
  onClose(handler: () => void): void;
}

/**
 * Context for a single client session.
 * Contains all state needed for multi-turn conversations and tool coordination.
 */
export interface ClientSession {
  /** Unique identifier for this client connection (`client-<uuid v4>`, unique across processes) */
  clientId: string;
  /** IP address of the client (used for rate limiting) */
  ipAddress: string;
  /** Connection to the client. Emit named payloads on it to reach the client. */
  socket: ClientConnection;
  /** Unique identifier for the conversation thread */
  threadId: string;
  /** ID of the currently executing run (if any) */
  currentRunId?: string;
  /** Tools available to the AI agent for this session */
  tools: ToolDefinition[];
  /** Current application state (AG-UI format) */
  state: unknown;
  /** Map of pending tool calls awaiting results from the client. Key: toolCallId, Value: resolver function */
  pendingToolCalls: Map<string, (content: string) => void>;
  /** Cached MCP tools for this session, keyed by endpoint URL */
  mcpToolsCache?: Map<string, ToolDefinition[]>;
  /** Hash of auth headers used for cache key */
  mcpHeadersHash?: string;
  /** Timestamp when MCP tools cache was populated (for TTL-based invalidation) */
  mcpToolsCacheTimestamp?: number;
  /** Map of pending tool approvals awaiting user decision. Key: toolCallId, Value: resolver function */
  pendingToolApprovals: Map<string, (result: ToolApprovalResult) => void>;
}

/**
 * Input for running an agent.
 * Provides all context needed to execute a run.
 */
export interface AgentInput {
  /** The client session context */
  session: ClientSession;
  /** The unique identifier for this run */
  runId: string;
  /** Conversation history in AI SDK ModelMessage format */
  messages: ModelMessage[];
  /** Available tools that the agent can call */
  tools: ToolDefinition[];
  /** Current application state (if any) */
  state: unknown;
  /** Optional system prompt to guide the agent */
  systemPrompt?: string;
  /**
   * The RunAgentInput the client sent (AG-UI protocol), after plugins ran.
   * Do not put it on RUN_STARTED as `input`: its forwardedProps carry auth tokens and MCP headers.
   */
  originalInput: import('../types').RunAgentInput;
  /**
   * MCP headers sent with this run. Kept per run, not on the session, so that
   * overlapping runs on one connection cannot overwrite or clear each other's headers.
   */
  mcpHeaders?: import('@meetsmore-oss/use-ai-core').McpHeadersMap;
  /**
   * Optional budget for LLM calls. The server sets it when `rateLimitMaxLlmCalls` is above 0.
   * An agent calls `consume()` once before each LLM call. If `consume()` returns
   * `allowed: false`, the agent must not call the LLM and must end the run with RUN_ERROR.
   */
  llmCallLimit?: LlmCallLimit;
  /**
   * Abort signal of this run. Aborted by `abort_run` or when the client disconnects.
   * Runs can overlap on one session, so each run has its own signal.
   */
  abortSignal: AbortSignal;
}

/**
 * Budget for LLM calls, shared across runs for the same rate-limit key.
 * One run can call the LLM many times (one call for each step), so this
 * bounds LLM calls and not only runs.
 */
export interface LlmCallLimit {
  /** Records one LLM call. Returns `allowed: false` when the budget is used up. */
  consume(): { allowed: boolean; retryAfterMs?: number };
}

/**
 * All event types that can be emitted by agents.
 * Includes AG-UI events and use-ai extension events.
 */
export type AGUIEventExtended = AGUIEvent | ToolApprovalRequestEvent;

/**
 * Interface for emitting AG-UI protocol events.
 * All agents must use this to communicate results to clients.
 */
export interface EventEmitter {
  /** Emit an event to the client (AG-UI or use-ai extension) */
  emit<T extends AGUIEventExtended = AGUIEventExtended>(event: T): void;
}

/**
 * Result from an agent execution.
 * Indicates whether the run completed successfully and any final state.
 */
export interface AgentResult {
  /** Whether the run completed successfully */
  success: boolean;
  /** Error message if the run failed */
  error?: string;
  /** Final conversation history after the run */
  conversationHistory: ModelMessage[];
}

/**
 * Abstract interface for AI agents.
 *
 * Agents are pluggable backends that execute AI logic and emit AG-UI events.
 * Examples: AISDKAgent (via AI SDK with various providers like Anthropic, OpenAI, etc.)
 *
 * All agents must:
 * - Accept AgentInput with messages, tools, and state
 * - Emit AG-UI protocol events (TEXT_MESSAGE_*, TOOL_CALL_*, RUN_*, etc.)
 * - Handle tool call coordination (emit TOOL_CALL_START, wait for result, continue)
 * - Return AgentResult indicating success/failure
 *
 * @example
 * ```typescript
 * class MyCustomAgent implements Agent {
 *   async run(input: AgentInput, events: EventEmitter): Promise<AgentResult> {
 *     // 1. Emit RUN_STARTED
 *     events.emit({ type: EventType.RUN_STARTED, ... });
 *
 *     // 2. Process with your backend (API call, etc.)
 *     const result = await myBackend.process(input);
 *
 *     // 3. Emit TEXT_MESSAGE_* events for responses
 *     events.emit({ type: EventType.TEXT_MESSAGE_START, ... });
 *
 *     // 4. For tool calls, emit TOOL_CALL_START and wait for results
 *     events.emit({ type: EventType.TOOL_CALL_START, ... });
 *     const toolResult = await input.session.waitForToolResult(toolCallId);
 *
 *     // 5. Emit RUN_FINISHED
 *     events.emit({ type: EventType.RUN_FINISHED, ... });
 *
 *     return { success: true, conversationHistory: [...] };
 *   }
 * }
 * ```
 */
export interface Agent {
  /**
   * Executes an agent run with the given input.
   * Must emit AG-UI events and coordinate tool execution.
   *
   * @param input - The run context (session, messages, tools, state)
   * @param events - Event emitter for sending AG-UI events to client
   * @returns Promise resolving to the run result
   */
  run(input: AgentInput, events: EventEmitter): Promise<AgentResult>;

  /**
   * Returns the unique identifier for this agent type.
   * Used for logging and debugging.
   *
   * @example
   * ```typescript
   * getName(): string {
   *   return 'claude';
   * }
   * ```
   */
  getName(): string;

  /**
   * Returns an optional annotation/description for this agent.
   * Displayed in the use-ai agent selector UI to help users understand
   * the agent's capabilities or purpose.
   *
   * @example
   * ```typescript
   * getAnnotation(): string | undefined {
   *   return 'Fast responses for simple tasks';
   * }
   * ```
   */
  getAnnotation?(): string | undefined;

  /**
   * Flushes any pending telemetry data (e.g., Langfuse spans).
   * Called during server shutdown to ensure all telemetry is persisted.
   */
  flushTelemetry?(): Promise<void>;
}
