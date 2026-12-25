import { EventType, type CustomEvent } from '@meetsmore-oss/use-ai-core';
import type {
  ToolDefinition,
  Message,
  RunAgentInput,
  AGUIEvent,
  TextMessageContentEvent,
  ToolCallStartEvent,
  ToolCallArgsEvent,
  ToolCallEndEvent,
  ToolCallResultEvent,
  UseAIClientMessage,
  ToolResultMessage,
  ToolApprovalResponseMessage,
  AgentInfo,
  MultimodalContent,
  UserMessageContent,
  FeedbackValue,
  UseAIForwardedProps,
  ReasoningMessageContentEvent,
  ReasoningEncryptedValueEvent,
  ReasoningPart,
} from './types';
import { SocketIOTransport } from './transport/SocketIOTransport';
import type { UseAITransport } from './transport/types';
import { v4 as uuidv4 } from 'uuid';
import { logger } from './utils/logger';

/**
 * Handler for AG-UI events from the server.
 */
export type AGUIEventHandler = (event: AGUIEvent) => void;

/**
 * Receives a tool call's result as the client records it for the conversation
 * history: the JSON string sent back to the model, e.g. `'{"success":true}'`,
 * or one the client writes itself, `'{"rejected":true,...}'` for a call the
 * user rejected and `'{"aborted":true,...}'` for one a stopped run never
 * answered.
 */
export type ToolResultHandler = (toolCallId: string, content: string) => void;

/**
 * Receives the messages of a step the run has finished, as they enter `runMessages`: an
 * assistant message with tool calls, then the results of those calls.
 */
export type RunStepHandler = (messages: Message[]) => void;

/**
 * Where a run goes: its thread, the history it carries, and its agent.
 * The client keeps no conversation between runs: every run brings its own history.
 */
export interface RunTarget {
  /** Thread (chat) id of the run. */
  threadId: string;
  /** Conversation history before the new user message. */
  messages: Message[];
  /** Agent for the run, chosen by the page. `null` means the server default. */
  agent: string | null;
}

/**
 * What the server says about itself after a connection opens: its agents, or whether it
 * takes feedback on answers. The client keeps neither: it hands each on (`onServerInfo`).
 */
export type ServerInfo =
  | { agents: AgentInfo[]; defaultAgent: string | null }
  | { langfuseEnabled: boolean };

/**
 * What the client reads of the page each time something goes to the server: the client
 * tools and the state the page has at that moment. The client keeps no copy of either.
 */
export interface ClientPage {
  /** The client tools the page has now, as they go to the server. */
  tools(): ToolDefinition[];
  /** The state of the page now (the prompts of its components), or `null`. */
  state(): unknown;
}

/** A page with no tools and no state: for a client that is used without one. */
const NO_PAGE: ClientPage = { tools: () => [], state: () => null };

/**
 * What is being put together of one step of a run: one assistant message, and the results
 * of the tool calls it makes.
 */
interface RunStep {
  /** The assistant message of the step. `null` before RUN_STARTED, and once the run was finalized. */
  message: { id: string; role: 'assistant'; content: string } | null;
  /** The text streamed for the step. Stays readable after the run was finalized. */
  text: string;
  toolCalls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string }; encryptedValue?: string }>;
  /** Tool results of the step, pushed to the run's messages after its assistant message. */
  toolResults: Message[];
  reasoningBlocks: ReasoningPart[];
  /** The text of the reasoning block that is streaming. */
  reasoningText: string;
}

/** A step with nothing in it. `open`: it has an assistant message to put together. */
function newStep(open: boolean): RunStep {
  return {
    message: open ? { id: uuidv4(), role: 'assistant', content: '' } : null,
    text: '',
    toolCalls: [],
    toolResults: [],
    reasoningBlocks: [],
    reasoningText: '',
  };
}

/**
 * One run on the wire: its id, the messages it was sent with and adds, the client tools it
 * was sent, and what is being put together from its events. Made by `sendPrompt`; the
 * client keeps the latest one, and drops it as a whole for the next.
 */
class WireRun {
  /** Whether the run is in flight: sent, and not finished, failed or aborted. */
  inFlight: boolean;
  /** Every client tool sent to the server during the run, by name. See getRunTool(). */
  readonly tools = new Map<string, ToolDefinition>();
  /** The tool calls of the run as their arguments stream in, by id. */
  readonly toolCalls = new Map<string, { name: string; args: string }>();
  step: RunStep = newStep(false);

  constructor(
    /** `null` for the one a client starts with: no run was sent. */
    readonly id: string | null,
    /** The history the run was sent with, then its turn as it streams. */
    readonly messages: Message[],
  ) {
    this.inFlight = id !== null;
  }
}

/**
 * Client for communicating with the UseAI server.
 * The events are those of the AG-UI protocol (https://docs.ag-ui.com/), with one addition the
 * client depends on: the server puts `runId` on every event of a run, and an event without
 * it is dropped. A server that does not do that gets no answer shown.
 *
 * Handles:
 * - Connection management, via a {@link UseAITransport}
 * - Sending RunAgentInput messages to server
 * - Parsing AG-UI event streams from server
 * - Tool execution coordination
 *
 * You probably don't need to use this directly, instead use {@link UseAIProvider}.
 */
export class UseAIClient {
  private transport: UseAITransport;
  private transportUnsubscribes: Array<() => void> = [];
  private eventHandlers: Map<string, AGUIEventHandler> = new Map();

  // The latest run: everything of one run on the wire. Replaced by sendPrompt, so nothing
  // of a run is cleared by hand when the next one starts. The one a client starts with was
  // never sent and is not in flight, so no event is put together in it.
  private run: WireRun = new WireRun(null, []);

  private serverInfoHandlers: Set<(info: ServerInfo) => void> = new Set();

  // Connection state handlers
  private connectionStateHandlers: Set<(connected: boolean) => void> = new Set();

  private toolResultHandlers: Set<ToolResultHandler> = new Set();
  private runStepHandlers: Set<RunStepHandler> = new Set();

  /**
   * Creates a new UseAI client instance.
   *
   * @param target - The URL of the UseAI server, which is reached over Socket.IO, or a
   *   {@link UseAITransport} to reach it over something else.
   * @param page - Where the client tools and the state come from. They are read each time a
   *   run or a tool result is sent. Without it, runs go out with no client tools and no state.
   * @example
   * ```typescript
   * new UseAIClient('wss://your-server.com');
   * new UseAIClient(new WebSocketTransport('wss://your-server.com'), {
   *   tools: () => [{ name: 'addTodo', description: 'Add a todo', parameters: { type: 'object', properties: {} } }],
   *   state: () => ({ context: 'Todo list: []' }),
   * });
   * ```
   */
  constructor(target: string | UseAITransport, private readonly page: ClientPage = NO_PAGE) {
    this.transport = typeof target === 'string' ? new SocketIOTransport(target) : target;
  }

  /**
   * Opens the transport's connection to the server.
   * Connection state changes are notified via onConnectionStateChange().
   * Reconnection is the transport's responsibility and is automatic for both bundled transports.
   */
  connect(): void {
    this.transportUnsubscribes.push(
      this.transport.onConnectionChange((connected, reason) => {
        logger.debug(connected ? '[UseAI] Connected to server' : '[UseAI] Disconnected:', reason ?? '');
        this.connectionStateHandlers.forEach(handler => handler(connected));
      }),
      this.transport.onEvent((event) => {
        try {
          logger.debug('[Client] Received event:', event.type);
          this.handleEvent(event);
        } catch (error) {
          console.error('[UseAI] Error handling event:', error);
        }
      }),
    );

    this.transport.connect();
  }

  /**
   * The agent list and the server config arrive as CUSTOM events. They are about the
   * server, not about a run: they go to the onServerInfo subscribers, and are not forwarded
   * to onEvent subscribers.
   */
  private handleCustomEvent(event: CustomEvent): boolean {
    let info: ServerInfo;
    if (event.name === 'agents') {
      const { agents, defaultAgent } = event.value as { agents: AgentInfo[]; defaultAgent: string };
      info = { agents, defaultAgent };
    } else if (event.name === 'config') {
      const { langfuseEnabled } = event.value as { langfuseEnabled?: boolean };
      info = { langfuseEnabled: langfuseEnabled ?? false };
    } else {
      return false;
    }
    logger.debug('[Client] Received server info:', event.name, event.value);
    this.serverInfoHandlers.forEach(handler => handler(info));
    return true;
  }

  private handleEvent(event: AGUIEvent) {
    if (event.type === EventType.CUSTOM && this.handleCustomEvent(event as CustomEvent)) return;

    // An event is about the run in flight, or about nothing. The server puts the run's id on
    // every event of a run, and only an event that names the run in flight is put together
    // and handed on. An event of another run (one that was aborted, or that ended) reaches
    // nobody, and neither does one that arrives while no run is in flight.
    // An event without a run id belongs to no run, so it reaches nobody either. The
    // RUN_ERROR the server sends when it fails to handle a message such as `tool_result` is
    // one: it does not end the run in flight (it can also come from a message that has
    // nothing to do with a run, such as feedback).
    const runId = (event as { runId?: string }).runId;
    if (!this.run.inFlight || runId !== this.run.id) {
      logger.debug('[Client] Dropping an event that is not of the run in flight:', event.type);
      return;
    }

    // Track assistant message lifecycle for conversation history
    if (event.type === EventType.RUN_STARTED) {
      // Start of a new assistant response: a step with its assistant message, and nothing else.
      this.run.step = newStep(true);
    }

    // Handle text message streaming
    if (event.type === EventType.TEXT_MESSAGE_START) {
      this.run.step.text = '';
    } else if (event.type === EventType.TEXT_MESSAGE_CONTENT) {
      const e = event as TextMessageContentEvent;
      this.run.step.text += e.delta;
    } else if (event.type === EventType.TEXT_MESSAGE_END) {
      // Message complete - store content in assistant message
      if (this.run.step.message) {
        this.run.step.message.content = this.run.step.text;
      }
    }

    // Handle tool call streaming
    else if (event.type === EventType.TOOL_CALL_START) {
      const e = event as ToolCallStartEvent;
      this.run.toolCalls.set(e.toolCallId, {
        name: e.toolCallName,
        args: '',
      });
    } else if (event.type === EventType.TOOL_CALL_ARGS) {
      const e = event as ToolCallArgsEvent;
      const toolCall = this.run.toolCalls.get(e.toolCallId);
      if (toolCall) {
        toolCall.args += e.delta;
      }
    } else if (event.type === EventType.TOOL_CALL_END) {
      // Tool call args complete - add to assistant message
      const e = event as ToolCallEndEvent;
      const toolCall = this.run.toolCalls.get(e.toolCallId);
      if (toolCall) {
        this.run.step.toolCalls.push({
          id: e.toolCallId,
          type: 'function',
          function: {
            name: toolCall.name,
            arguments: toolCall.args,
          },
        });
      }
    }

    // Handle reasoning events (AG-UI protocol)
    else if (event.type === EventType.REASONING_MESSAGE_START) {
      this.run.step.reasoningText = '';
    } else if (event.type === EventType.REASONING_MESSAGE_CONTENT) {
      const e = event as ReasoningMessageContentEvent;
      this.run.step.reasoningText += e.delta;
    } else if (event.type === EventType.REASONING_MESSAGE_END) {
      this.run.step.reasoningBlocks.push({
        text: this.run.step.reasoningText,
      });
      this.run.step.reasoningText = '';
    } else if (event.type === EventType.REASONING_ENCRYPTED_VALUE) {
      const e = event as ReasoningEncryptedValueEvent;
      if (e.subtype === 'message' && this.run.step.reasoningBlocks.length > 0) {
        // Attach encrypted value to the most recent reasoning block (Anthropic/OpenAI)
        const lastBlock = this.run.step.reasoningBlocks[this.run.step.reasoningBlocks.length - 1];
        lastBlock.encryptedValue = e.encryptedValue;
      } else if (e.subtype === 'tool-call' && e.entityId) {
        // Gemini: attach encrypted value (thoughtSignature) to the tool call.
        // entityId is the toolCallId for this subtype.
        const tc = this.run.step.toolCalls.find(tc => tc.id === e.entityId);
        if (tc) {
          tc.encryptedValue = e.encryptedValue;
        }
      }
    }

    // Handle server-side tool results (MCP tools, server tools).
    // The server emits TOOL_CALL_RESULT with the actual execution output so the
    // client can store it in conversation history instead of a placeholder.
    // The server sends it for client-side tools too, but those already have
    // their results tracked via sendToolResponse() (or, when the user rejected
    // the call, sendToolApprovalResponse()), so we skip those to avoid
    // duplicate entries. The tracked result is the one kept: for a rejection
    // the server sends `{ error: true }` where the client records
    // `{ rejected: true }`.
    else if (event.type === EventType.TOOL_CALL_RESULT) {
      const e = event as ToolCallResultEvent;
      const alreadyTracked = this.run.step.toolResults.some(
        r => 'toolCallId' in r && r.toolCallId === e.toolCallId
      );
      if (!alreadyTracked) {
        this.recordToolResult(this.run.step.toolResults, e.toolCallId, e.content, e.messageId);
      }
    }

    // Handle step completion - flush per-step messages if tool calls occurred
    else if (event.type === EventType.STEP_FINISHED) {
      if (this.run.step.toolCalls.length > 0 && this.run.step.message) {
        // Create assistant message with text + toolCalls for this step
        // Attach reasoning parts collected during this step
        const reasoningParts = this.run.step.reasoningBlocks.length > 0 ? [...this.run.step.reasoningBlocks] : undefined;
        const assistantMsg: Message & { reasoningParts?: ReasoningPart[] } = {
          id: this.run.step.message.id,
          role: 'assistant',
          content: this.run.step.message.content || '',
          toolCalls: [...this.run.step.toolCalls],
          ...(reasoningParts ? { reasoningParts } : {}),
        };
        const stepStart = this.runMessages.length;
        this.runMessages.push(assistantMsg);

        // Push tool results for this step
        this.runMessages.push(...this.run.step.toolResults);
        this.emitRunStep(stepStart);

        // The next step starts empty, so an abort before the next TEXT_MESSAGE_START
        // doesn't duplicate this step's text.
        this.run.step = { ...newStep(true), reasoningText: this.run.step.reasoningText };
      }
    }

    // Handle run completion - flush remaining assistant message
    else if (event.type === EventType.RUN_FINISHED) {
      this.finalizeRun({ aborted: false });
    }

    // The run is not in flight once it terminates (either way).
    if (event.type === EventType.RUN_FINISHED || event.type === EventType.RUN_ERROR) {
      this.run.inFlight = false;
    }

    // Notify all registered handlers
    this.eventHandlers.forEach((handler) => handler(event));
  }

  /**
   * Sends a user prompt to the AI, with the client tools and the state the page has now.
   *
   * @param prompt - The user's prompt/question (text part)
   * @param multimodalContent - Optional multimodal content (text, images, files)
   * @param forwardedProps - Optional props to forward to the server (e.g., telemetryMetadata, mcpHeaders).
   *                         Internally merged with other forwardedProps.
   * @param target - Thread, history and agent of the run. Without it, the run is a new thread
   *                 with no history, for the server's default agent.
   */
  async sendPrompt(
    prompt: string,
    multimodalContent?: MultimodalContent[],
    forwardedProps?: UseAIForwardedProps,
    target?: RunTarget
  ) {
    // Build message content - use multimodal if provided, otherwise just the text
    let messageContent: UserMessageContent = prompt;

    if (multimodalContent && multimodalContent.length > 0) {
      // Each MultimodalContent variant is already in the wire shape the server reads
      // (see messageConversion.ts), so the parts go on the wire unchanged.
      messageContent = multimodalContent;
    }

    // Add user message to conversation
    const userMessage: Message = {
      id: uuidv4(),
      role: 'user',
      // @ag-ui/core declares Message.content as `string`; the wire also carries MultimodalContent[].
      content: messageContent as string,
    };

    const threadId = target?.threadId ?? uuidv4();
    const messages = [...(target?.messages ?? []), userMessage];
    const agent = target?.agent;

    // Create RunAgentInput
    const runId = uuidv4();
    this.run = new WireRun(runId, messages);
    const tools = this.page.tools();
    const runInput: RunAgentInput = {
      threadId,
      runId,
      messages,
      tools: tools.map(t => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        annotations: t.annotations,
      })),
      state: this.page.state(),
      context: [],
      forwardedProps: {
        ...(agent ? { agent } : {}),
        ...(forwardedProps || {}),
      },
    };

    this.rememberRunTools(tools);
    this.send({
      type: 'run_agent',
      data: runInput,
    });
  }

  /**
   * Sends the result of a tool execution back to the server, with the client tools and the
   * state the page has now: a tool may have changed either (navigation mounts other
   * components, say).
   *
   * @param toolCallId - The ID of the tool call being responded to
   * @param result - The result returned by the tool execution
   */
  sendToolResponse(toolCallId: string, result: unknown) {
    const tools = this.page.tools();
    const toolResultMessage: ToolResultMessage = {
      type: 'tool_result',
      data: {
        messageId: uuidv4(),
        toolCallId,
        // A tool that returns nothing (`() => { ... }`) is recorded as `null`:
        // JSON.stringify(undefined) is undefined, which the history cannot read back.
        content: JSON.stringify(result ?? null),
        role: 'tool',
        // use-ai extension: include current tools and state for mid-run updates
        // (e.g., when navigation causes new components to mount)
        forwardedProps: {
          tools,
          state: this.page.state(),
        },
      },
    };

    // Collect tool result for the push at STEP_FINISHED (ensures correct
    // API ordering: assistant(toolCalls) → tool results → assistant(text))
    this.recordToolResult(this.run.step.toolResults, toolCallId, toolResultMessage.data.content, toolResultMessage.data.messageId);

    this.rememberRunTools(tools);
    this.send(toolResultMessage);
  }

  /**
   * Aborts the run in flight on the server, if any: the one instruction that ends a run
   * there from the page. Sends `abort_run`, so the server cancels the AI stream and its pending tool and approval
   * waits, and takes nothing more from the run, not even its ending. The user's stop calls
   * `finalizeRun({ aborted: true })` first, to keep what the run produced.
   */
  abortRun(): void {
    const runId = this.currentRunId;
    if (!runId) return;
    this.send({
      type: 'abort_run',
      data: { runId },
    });
    this.run.inFlight = false;
  }

  /**
   * Flushes the final in-progress step into `runMessages` when a run terminates.
   *
   * Only two terminations reach here. Truncation (maxOutputTokens / finish
   * reason 'length') and tool-execution errors never do — the server absorbs
   * them: truncation continues via a fallback step and ends as a normal
   * RUN_FINISHED, and tool errors come back as tool_results that keep the run
   * going. So the dispatch is binary:
   *  - `aborted: false` (RUN_FINISHED): every tool-call step was already flushed
   *    at STEP_FINISHED, so the in-progress step is always text-only.
   *  - `aborted: true` (the user stopped the run): the run may have been cut
   *    mid-tool-call or mid-reasoning, so extra repair is needed.
   *
   * After this returns, `currentMessageContent` and `currentReasoningBlocks`
   * remain readable for the persistence helper, until the next run is sent.
   */
  finalizeRun(opts: { aborted: boolean }): void {
    if (opts.aborted) {
      this.finalizeAbortedRun();
    } else {
      this.finalizeCompletedRun();
    }
  }

  /**
   * Normal completion (RUN_FINISHED). The in-progress step is text-only —
   * tool-call steps were already flushed at STEP_FINISHED — so just push the
   * trailing assistant text with its reasoning.
   */
  private finalizeCompletedRun(): void {
    if (!this.run.step.message) return;

    if (this.run.step.text) {
      const stepReasoning = this.run.step.reasoningBlocks.length > 0
        ? [...this.run.step.reasoningBlocks]
        : undefined;
      this.runMessages.push({
        id: this.run.step.message.id,
        role: 'assistant',
        content: this.run.step.text,
        ...(stepReasoning ? { reasoningParts: stepReasoning } : {}),
      });
    }

    // What stays readable for the persistence helper: the text and its reasoning.
    this.run.step = { ...newStep(false), text: this.run.step.text, reasoningBlocks: this.run.step.reasoningBlocks };
  }

  /**
   * The user stopped the run. Called before `abortRun()`, with what has arrived so far.
   *
   * Drops the in-progress step's reasoning blocks. A block gets its encrypted
   * signature on REASONING_ENCRYPTED_VALUE, which arrives after
   * REASONING_MESSAGE_END — so a mid-stream abort can leave signature-less
   * blocks. Persisting those would corrupt the next turn. Reasoning from
   * already-completed prior steps lives on STEP_FINISHED-flushed assistant
   * messages and is untouched. Aborted-step messages therefore never carry
   * reasoningParts.
   */
  private finalizeAbortedRun(): void {
    if (!this.run.step.message) return;

    // Aborted mid-tool-call: emit a single assistant with partial text +
    // toolCalls, flush received tool_results, and synthesize `{ aborted: true }`
    // results for any tool_use blocks that never got a client response — else
    // the next sendPrompt produces an invalid Anthropic API payload.
    if (this.run.step.toolCalls.length > 0) {
      const stepStart = this.runMessages.length;
      this.runMessages.push({
        id: this.run.step.message.id,
        role: 'assistant',
        content: this.run.step.text || '',
        toolCalls: [...this.run.step.toolCalls],
      });

      this.runMessages.push(...this.run.step.toolResults);

      const respondedIds = new Set(
        this.run.step.toolResults
          .map(m => ('toolCallId' in m ? m.toolCallId : undefined))
          .filter((id): id is string => typeof id === 'string')
      );
      for (const tc of this.run.step.toolCalls) {
        if (!respondedIds.has(tc.id)) {
          this.recordToolResult(this.runMessages, tc.id, JSON.stringify({ aborted: true, reason: 'Cancelled by user before tool finished' }));
        }
      }
      this.emitRunStep(stepStart);

      // The partial text now lives on the tool-call assistant above; clear it
      // so the persistence helper saves the notice only instead of saving the
      // text twice.
      this.run.step.text = '';
    } else if (this.run.step.text) {
      // Aborted mid-text (no tools in flight): push the partial text. Leave
      // the step's text populated so the persistence helper can read it.
      this.runMessages.push({
        id: this.run.step.message.id,
        role: 'assistant',
        content: this.run.step.text,
      });
    }

    // What stays readable for the persistence helper: the text that was not saved with a
    // step. The step's reasoning is dropped with it.
    this.run.step = { ...newStep(false), text: this.run.step.text };
  }

  /**
   * Sends a tool approval response back to the server.
   *
   * @param toolCallId - The ID of the tool call being approved/rejected
   * @param approved - Whether the tool execution is approved
   * @param reason - Optional reason for rejection (shown to AI)
   * @param modifiedArgs - Arguments edited by the user; on an approval the tool runs with these
   */
  sendToolApprovalResponse(
    toolCallId: string,
    approved: boolean,
    reason?: string,
    modifiedArgs?: Record<string, unknown>
  ) {
    const message: ToolApprovalResponseMessage = {
      type: 'tool_approval_response',
      data: {
        toolCallId,
        approved,
        reason,
        ...(modifiedArgs !== undefined ? { modifiedArgs } : {}),
      },
    };

    // Track a synthetic tool result so the conversation history has the
    // required tool_use → tool_result pairing and records the call as rejected.
    // The server's TOOL_CALL_RESULT for it (`{ error: true, ... }`) arrives
    // later and is skipped as already tracked.
    // (Approved tools get their result tracked via sendToolResponse after execution.)
    if (!approved) {
      this.recordToolResult(this.run.step.toolResults, toolCallId, JSON.stringify({ rejected: true, reason: reason || 'User rejected tool execution' }));
    }

    this.send(message);
  }

  /**
   * Retrieves accumulated tool call data for a specific tool call ID.
   * Used to get the complete tool name and arguments after they've been streamed
   * across multiple TOOL_CALL_ARGS events.
   *
   * @param toolCallId - The ID of the tool call
   * @returns Object with tool name and accumulated arguments, or undefined if not found
   */
  getToolCallData(toolCallId: string): { name: string; args: string } | undefined {
    return this.run.toolCalls.get(toolCallId);
  }

  /**
   * Finds a client tool that this client sent to the server during the current
   * run, as last sent. The server waits for the client's result of a call to
   * such a tool, even when the tool was removed since. Server and MCP tools are
   * never sent by the client, so this returns `undefined` for them: the server
   * runs them and sends their result itself.
   *
   * @param name - The tool name the model called, e.g. "Row 1_updateLabel"
   * @returns The tool definition as last sent, or undefined
   */
  getRunTool(name: string): ToolDefinition | undefined {
    return this.run.tools.get(name);
  }

  /** Adds the client tools that go to the server now to the current run's tools. */
  private rememberRunTools(tools: ToolDefinition[]): void {
    for (const tool of tools) {
      this.run.tools.set(tool.name, tool);
    }
  }

  /**
   * Registers an AG-UI event handler for receiving server events.
   *
   * @param id - Unique identifier for this handler
   * @param handler - Callback function to handle incoming AG-UI events
   * @returns Cleanup function to unregister the handler
   */
  onEvent(id: string, handler: AGUIEventHandler) {
    this.eventHandlers.set(id, handler);
    return () => {
      this.eventHandlers.delete(id);
    };
  }

  /**
   * Listens for tool call results as they are recorded for the conversation
   * history, once per call. The content is exactly what the history keeps, so
   * a UI that reads results from here shows the same result before and after
   * the chat is saved and reloaded. A handler that throws stops neither the
   * recording nor the sending of the result; the error is logged.
   *
   * @example
   * ```ts
   * const unsubscribe = client.onToolResult((toolCallId, content) => {
   *   console.log(toolCallId, JSON.parse(content));
   * });
   * ```
   * @returns Cleanup function
   */
  onToolResult(handler: ToolResultHandler): () => void {
    this.toolResultHandlers.add(handler);
    return () => {
      this.toolResultHandlers.delete(handler);
    };
  }

  /**
   * Listens for the steps the run finishes: each time an assistant message with tool calls
   * and the results of those calls enter `runMessages`. Also for the step an aborted run
   * was in, with the results the client writes for the calls that never returned.
   *
   * @returns Cleanup function
   */
  onRunStep(handler: RunStepHandler): () => void {
    this.runStepHandlers.add(handler);
    return () => {
      this.runStepHandlers.delete(handler);
    };
  }

  /** Tells the `onRunStep` handlers the messages that entered `runMessages` from `start` on. */
  private emitRunStep(start: number): void {
    const messages = this.runMessages.slice(start);
    for (const handler of this.runStepHandlers) {
      try {
        handler(messages);
      } catch (error) {
        console.error('[UseAI] onRunStep handler threw:', error);
      }
    }
  }

  /**
   * Writes a tool call's result into the history being built (`target`) and
   * tells the `onToolResult` handlers. Every result the history keeps goes
   * through here, so the handlers see exactly what is saved.
   */
  private recordToolResult(target: Message[], toolCallId: string, content: string, id: string = uuidv4()): void {
    target.push({ id, role: 'tool', content, toolCallId });
    for (const handler of this.toolResultHandlers) {
      // A throwing handler must not stop the caller: sendToolResponse records
      // first and sends after, so the server would never get the result.
      try {
        handler(toolCallId, content);
      } catch (error) {
        console.error('[UseAI] onToolResult handler threw:', error);
      }
    }
  }

  /**
   * Gets the current accumulated message content (useful during streaming).
   */
  get currentMessageContent(): string {
    return this.run.step.text;
  }

  /**
   * Gets the runId of the in-flight run, or null when no run is active.
   */
  get currentRunId(): string | null {
    return this.run.inFlight ? this.run.id : null;
  }

  /**
   * Gets the current reasoning blocks collected during the current run.
   */
  get currentReasoningBlocks(): ReasoningPart[] {
    return this.run.step.reasoningBlocks;
  }

  /**
   * Gets the messages of the latest run: the history it was sent with, plus the turn
   * messages added as it streams.
   */
  get runMessages(): Message[] {
    return this.run.messages;
  }

  /**
   * Listens for what the server says about itself: its agents and whether it takes
   * feedback. The server says both each time a connection opens. Nothing is kept here, so a
   * handler hears only what arrives after it was added.
   *
   * @example
   * ```ts
   * client.onServerInfo((info) => {
   *   if ('agents' in info) console.log(info.agents, info.defaultAgent);
   *   else console.log(info.langfuseEnabled);
   * });
   * ```
   * @returns Cleanup function to unsubscribe
   */
  onServerInfo(handler: (info: ServerInfo) => void): () => void {
    this.serverInfoHandlers.add(handler);
    return () => {
      this.serverInfoHandlers.delete(handler);
    };
  }

  /**
   * Subscribes to connection state changes: the connection opened (also after a
   * reconnection), or was lost. The handler hears changes only; `isConnected()` has the
   * state at any moment.
   *
   * @param handler - Callback function receiving connection state (true = connected, false = disconnected)
   * @returns Cleanup function to unsubscribe
   */
  onConnectionStateChange(handler: (connected: boolean) => void): () => void {
    this.connectionStateHandlers.add(handler);
    return () => {
      this.connectionStateHandlers.delete(handler);
    };
  }

  send(message: UseAIClientMessage) {
    if (this.transport.connected) {
      this.transport.send(message);
    } else {
      console.error('[UseAI] Not connected to server');
    }
  }

  /**
   * Closes the connection to the server and unsubscribes from the transport.
   */
  disconnect() {
    this.transportUnsubscribes.forEach(unsubscribe => unsubscribe());
    this.transportUnsubscribes = [];
    this.transport.disconnect();
  }

  /**
   * Checks if the client is currently connected to the server.
   *
   * @returns true if connected, false otherwise
   */
  isConnected(): boolean {
    return this.transport.connected;
  }

  /**
   * Submits feedback for an assistant message.
   * Sends feedback to the server, which forwards it to Langfuse. Whether the server takes
   * feedback (the `langfuseEnabled` of `onServerInfo`) is for the caller to check: the client
   * does not keep it.
   *
   * @param messageId - The client-side message ID
   * @param traceId - The Langfuse trace ID (`traceId` of RUN_FINISHED)
   * @param feedback - 'upvote' for positive, 'downvote' for negative, null to remove
   */
  submitFeedback(messageId: string, traceId: string, feedback: FeedbackValue): void {
    if (!this.transport.connected) {
      console.warn('[UseAI] Cannot submit feedback: not connected');
      return;
    }

    this.send({
      type: 'message_feedback',
      data: { messageId, traceId, feedback },
    });
  }
}
