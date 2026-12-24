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
  /** Address of the peer that opened the connection (the proxy's address behind a proxy). Used for logs and traces. */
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
 * A client tool call that waits for the page's result. It belongs to the run that made the
 * call: the run's signal removes it, and the page's new tools and state go to that run.
 */
export interface PendingToolCall {
  /** Ends the wait with the client's result (a JSON string). */
  resolve(content: string): void;
  /** The run that waits. */
  run: Pick<AgentInput, 'tools' | 'state'>;
}

/**
 * Context for a single client connection.
 * It holds what lives as long as the connection. What belongs to one run (thread, run id,
 * tools, state) is in that run's `AgentInput`: runs can overlap on one connection.
 */
export interface ClientSession {
  /** Unique identifier for this client connection (`client-<uuid v4>`, unique across processes) */
  clientId: string;
  /** Address of the peer that opened the connection (the proxy's address behind a proxy). Used for logs and traces. */
  ipAddress: string;
  /** Connection to the client. Emit named payloads on it to reach the client. */
  socket: ClientConnection;
  /** Client tool calls awaiting results from the client, of every run in flight. Key: toolCallId */
  pendingToolCalls: Map<string, PendingToolCall>;
  /** Cached MCP tools for this session, keyed by endpoint URL */
  mcpToolsCache?: Map<string, ToolDefinition[]>;
  /** Hash of auth headers used for cache key */
  mcpHeadersHash?: string;
  /** Timestamp when MCP tools cache was populated (for TTL-based invalidation) */
  mcpToolsCacheTimestamp?: number;
  /** Map of pending tool approvals awaiting user decision. Key: toolCallId, Value: resolver function */
  pendingToolApprovals: Map<string, (result: ToolApprovalResult) => void>;
  /**
   * `traceId` of every RUN_STARTED and RUN_FINISHED event sent on this connection (the
   * Langfuse trace ID; a run that is not traced has none). `FeedbackPlugin` accepts feedback
   * only for these, so only a client whose run passed the server's auth hooks can write
   * feedback. Set by `UseAIServer`.
   */
  runTraceIds?: Set<string>;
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
  /** The conversation thread this run belongs to */
  threadId: string;
  /** Conversation history in AI SDK ModelMessage format */
  messages: ModelMessage[];
  /**
   * Tools the agent can call now. The server replaces the array when a tool result of this
   * run brings the page's new tools (e.g. after navigation), so read it at each step.
   */
  tools: ToolDefinition[];
  /** Application state now (if any). Replaced like `tools`, so read it at each step. */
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
   * Abort signal of this run. Aborted by `abort_run`, when the client disconnects, and when the run ends.
   * Runs can overlap on one session, so each run has its own signal.
   */
  abortSignal: AbortSignal;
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
 *     const toolResult = await createClientToolExecutor(input)(args, { toolCallId, abortSignal: input.abortSignal });
 *
 *     // 5. Emit RUN_FINISHED: `runId` is the run's id (`input.runId`). When the run is
 *     //    traced, put its trace id in `traceId` of RUN_STARTED and RUN_FINISHED (feedback
 *     //    on the answer is sent with it)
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
