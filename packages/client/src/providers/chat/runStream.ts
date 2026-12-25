import type {
  AGUIEvent,
  ToolCallStartEvent,
  ToolCallEndEvent,
  ToolCallArgsEvent,
  RunErrorEvent,
  RunFinishedEvent,
  TextMessageContentEvent,
  TextMessageStartEvent,
  ToolCallStartExtensions,
  RunTraceExtensions,
  ToolApprovalRequestEvent,
  ReasoningMessageContentEvent,
  ReasoningPart,
} from '../../types';
import { EventType, ErrorCode, TOOL_APPROVAL_REQUEST } from '../../types';
import type { UseAIClient } from '../../client';
import { generateMessageId } from '../chatRepository/types';
import { isApprovalForToolCall, type RunToolCalls } from './runToolCalls';
import type { UseAIStrings } from '../../theme';
import type { MessageDisplayMode } from '../chatRepository/types';
import { getToolCallStatus } from '../../utils/toolCalls';
import { logger } from '../../utils/logger';

/** What a {@link RunStream} needs of the run's tool calls ({@link RunToolCalls}). */
export type RunStreamToolCalls = Pick<
  RunToolCalls,
  'getTool' | 'pendingApprovals' | 'handleApprovalRequest' | 'executeToolCall' | 'storePendingToolCall'
>;

/**
 * What a {@link RunStream} needs of a run (`ChatRun`). It is handed the run with everything
 * that is about one: an event, the user's stop, a lost connection. It keeps none.
 */
export interface StreamedRun {
  /** Whether the run's user message is in the chat. */
  readonly messageAdded: boolean;
  /**
   * Saves an AI response in the chat of the run. The tool-call steps the run finished go
   * before it: the run holds them (`ChatRun.addSteps`), not this object.
   */
  saveResponse(
    content: string,
    displayMode?: MessageDisplayMode,
    traceId?: string,
    reasoningParts?: ReasoningPart[],
    messageId?: string,
  ): void;
  /** Saves the steps the run finished, for a run that ends without saying anything after them. */
  saveSteps(): void;
  /** The run is over: the server finished it, it failed, or its connection was lost. */
  end(reason: 'finished'): void;
}

export interface RunStreamOptions {
  /** Executes the run's tool calls and holds the approvals that wait for the user. */
  toolCalls: RunStreamToolCalls;
  /** UI strings for error messages and tool execution fallbacks, as they are now. */
  strings: () => UseAIStrings;
  /** Something a render shows has changed: the parts, the id, the executing tool. */
  onChange: () => void;
}

/**
 * One piece of the answer currently being produced, in the order the model
 * emitted it. A run that thinks, calls a tool, thinks again and answers keeps
 * those boundaries here, so the UI can show it as it happened. Flattening the
 * parts into what one bubble shows is the UI's job (see `utils/streamingParts`).
 */
export type ChatStreamingPart =
  | { kind: 'reasoning'; text: string }
  /**
   * `messageId` is the id of the assistant message this text is persisted as,
   * so deltas of one step reach one part even when reasoning interrupts them.
   * @example "msg_01abc123"
   */
  | { kind: 'text'; text: string; messageId?: string }
  | {
      kind: 'tool_call';
      /** @example "toolu_01abc123" */
      toolCallId: string;
      /** The name the tool was called by, including any `useAI` id prefix, e.g. "Row 1_updateLabel". */
      name: string;
      /** Args arrive as a JSON string, incomplete until the call is fully received. */
      args: string;
      status: ChatToolCallStatus;
      /**
       * The tool's result as kept in the conversation history, once there is
       * one: the JSON string sent back to the model, e.g. `'{"success":true}'`.
       */
      result?: string;
    };

/**
 * Where a tool call is. A persisted turn only has the four finished states,
 * read from each call's result by `getToolCallStatus`; the same function
 * decides them while the answer streams, so a call shows the same state
 * before and after the chat is reloaded.
 *
 * - `receiving-args`: the call has started and its arguments are still streaming
 * - `awaiting-approval`: the user is asked to approve the call before it runs
 * - `running`: the call is executing (or waiting for the user, e.g. a question)
 * - `done`: it returned a result
 * - `error`: it returned `{ error }` or `{ success: false }`, or threw
 * - `rejected`: the user rejected it
 * - `aborted`: the run ended before it returned
 */
export type ChatToolCallStatus =
  | 'receiving-args'
  | 'awaiting-approval'
  | 'running'
  | 'done'
  | 'error'
  | 'rejected'
  | 'aborted';

/** The `tool_call` member of {@link ChatStreamingPart}. */
export type ChatToolCallPart = Extract<ChatStreamingPart, { kind: 'tool_call' }>;

export interface ExecutingToolDisplay {
  /** @example "toolu_01abc123" */
  toolCallId: string;
  /** Registered tool name, e.g. "searchDocs". */
  name: string;
  /** The tool's `title` annotation, or a generic fallback when it has none. */
  displayText: string;
}

export const NO_PARTS: ChatStreamingPart[] = [];

/** A reasoning block with no text (the provider sent only an encrypted value) is not a part to show. */
const isBlankReasoning = (part: ChatStreamingPart) => part.kind === 'reasoning' && !part.text.trim();

/**
 * What one run shows on the page while it is in flight, and what the server's events do to
 * it. One for each run, held by its `ChatRun`: nothing of it is cleared when the run ends,
 * it is dropped with the run.
 *
 * - Streaming text accumulation (TEXT_MESSAGE_CONTENT/END events)
 * - Executing tool display (TOOL_CALL_START/END events)
 * - Tool execution dispatch (delegates to the run's tool calls)
 * - Error handling (RUN_ERROR events)
 *
 * It does not own the connection or the run: it is handed the run with each event
 * ({@link StreamedRun}). What the run answered is saved in that run, and that run is ended.
 */
export class RunStream {
  /**
   * Id the streaming answer will be persisted under, allocated at RUN_STARTED.
   * The chat panel renders the streaming answer as a provisional message with
   * this id, so the persisted answer replaces it under the same React key.
   * @example "msg_1723972800000_k3j9x2a"
   */
  streamingMessageId: string | null = null;
  /**
   * The trace of the run, when the server traces it: RUN_STARTED has it. The answer is saved
   * with it however the run ends, so the answer of a run the user stopped has feedback too.
   */
  private traceId: string | undefined;
  private parts: ChatStreamingPart[] = NO_PARTS;
  private executing: { toolCallId: string; name: string; title: string | null } | null = null;
  private executingFallback: string | null = null;
  // Set on REASONING_MESSAGE_END so the next reasoning delta opens a new part.
  // The server normally opens every block with REASONING_MESSAGE_START, but a
  // provider that streams deltas without a start chunk gets only one START per
  // step, and those deltas would otherwise land in the block that already
  // ended. The persisted side splits on END too (client.ts pushes one block per
  // END), so both sides cut the reasoning at the same boundary.
  private reasoningPartEnded = false;
  /** What {@link streamingParts} and {@link executingTool} returned last, so they return the same object for the same state. */
  private shown: { parts: ChatStreamingPart[]; approvals: unknown; result: ChatStreamingPart[] } | null = null;
  private shownTool: ExecutingToolDisplay | null = null;

  constructor(private readonly options: RunStreamOptions) {}

  private changed(): void {
    this.options.onChange();
  }

  private setParts(update: (prev: ChatStreamingPart[]) => ChatStreamingPart[]): void {
    const next = update(this.parts);
    if (next === this.parts) return;
    this.parts = next;
    this.changed();
  }

  private setExecuting(next: RunStream['executing']): void {
    if (next === this.executing) return;
    this.executing = next;
    this.changed();
  }

  /**
   * The in-flight answer split into ordered parts.
   *
   * A call waiting for approval shows as such until the user answers. Derived
   * from the pending approvals rather than stored in the part, so approving or
   * rejecting needs no update here.
   */
  get streamingParts(): ChatStreamingPart[] {
    const { pendingApprovals } = this.options.toolCalls;
    if (this.shown && this.shown.parts === this.parts && this.shown.approvals === pendingApprovals) {
      return this.shown.result;
    }
    // getTurnParts skips a blank reasoning block in the saved turn,
    // so it is left out here too and both give the same parts.
    const shownParts = this.parts.some(isBlankReasoning)
      ? this.parts.filter(part => !isBlankReasoning(part))
      : this.parts;
    const result = pendingApprovals.length === 0
      ? shownParts
      : shownParts.map(part =>
        part.kind === 'tool_call' && part.status === 'running'
          && pendingApprovals.some(pending => isApprovalForToolCall(pending, part.toolCallId))
          ? { ...part, status: 'awaiting-approval' as const }
          : part);
    this.shown = { parts: this.parts, approvals: pendingApprovals, result };
    return result;
  }

  /** Currently executing tool info for UI display, or null */
  get executingTool(): ExecutingToolDisplay | null {
    const raw = this.executing;
    if (!raw) return null;
    const displayText = raw.title ?? this.executingFallback ?? this.options.strings().toolExecution.fallbackMessages[0];
    const last = this.shownTool;
    if (last && last.toolCallId === raw.toolCallId && last.name === raw.name && last.displayText === displayText) return last;
    return (this.shownTool = { toolCallId: raw.toolCallId, name: raw.name, displayText });
  }

  /**
   * Appends `delta` to this step's text part, starting one if needed.
   *
   * The step's part is found by id rather than taken from the end, because
   * reasoning can arrive between two text deltas of the same step. Splitting
   * there would join the two halves with a blank line the persisted message
   * does not have, and the answer would change as the run finishes.
   */
  private appendText(messageId: string | undefined, delta: string): void {
    this.setParts((prev) => {
      for (let index = prev.length - 1; index >= 0; index--) {
        const part = prev[index];
        if (part.kind === 'text' && part.messageId === messageId) {
          const next = [...prev];
          next[index] = { ...part, text: part.text + delta };
          return next;
        }
      }
      return [...prev, { kind: 'text', text: delta, messageId }];
    });
  }

  /**
   * Replaces the tool call part with `toolCallId` by `update(part)`. Without
   * such a part the array is kept: a new one re-renders the whole panel for
   * nothing, and args arrive one event per token.
   */
  private updateToolCallPart(toolCallId: string, update: (part: ChatToolCallPart) => ChatToolCallPart): void {
    this.setParts((prev) => {
      const index = prev.findIndex(part => part.kind === 'tool_call' && part.toolCallId === toolCallId);
      if (index < 0) return prev;
      const next = [...prev];
      next[index] = update(prev[index] as ChatToolCallPart);
      return next;
    });
  }

  /**
   * Records a call's result from `UseAIClient.onToolResult`, which fires once
   * per call as the result enters the conversation history. Reading it from
   * there rather than from TOOL_CALL_RESULT keeps the streamed status equal to
   * the persisted one: for a rejected call the server reports `{ error: true }`
   * while the history keeps `{ rejected: true }`, and a stopped run gets its
   * `{ aborted: true }` results from the client alone.
   */
  handleToolResult = (toolCallId: string, content: string): void => {
    this.updateToolCallPart(toolCallId, part => ({ ...part, status: getToolCallStatus(content), result: content }));
  };

  /** Appends `delta` to the trailing reasoning part, starting one if needed. */
  private appendReasoning(delta: string): void {
    this.setParts((prev) => {
      const last = prev[prev.length - 1];
      if (last?.kind === 'reasoning') {
        return [...prev.slice(0, -1), { ...last, text: last.text + delta }];
      }
      return [...prev, { kind: 'reasoning', text: delta }];
    });
  }

  // RUN_FINISHED: saves the final step. Reads the post-finalizeRun client state:
  // currentMessageContent for its text, currentReasoningBlocks for its reasoning.
  private persistFinalResponse(run: StreamedRun, client: UseAIClient, traceId?: string): void {
    const content = client.currentMessageContent;
    const reasoningParts = client.currentReasoningBlocks.length > 0
      ? [...client.currentReasoningBlocks]
      : undefined;

    // A bubble only when the AI produced a final text response.
    if (content) {
      run.saveResponse(content, undefined, traceId, reasoningParts, this.streamingMessageId ?? undefined);
    } else {
      run.saveSteps();
    }
  }

  /**
   * The user stopped the run in flight: saves in its chat what it had answered, then a
   * notice. Everything it needs is on the page, so it does not wait for the server. Called
   * as the run ends; `client` is `null` for a run that was not sent yet.
   */
  saveStoppedRun = (run: StreamedRun, client: UseAIClient | null): void => {
    const notice = this.options.strings().notices.aborted;
    if (!client) {
      run.saveResponse(notice, 'info');
      return;
    }
    // The run's signal is aborted by now (ChatRun.end), so a tool that finishes meanwhile
    // does not send a second result.
    // Flushes the stopped step into the run's messages: tool_results for the tool calls
    // that got none, without reasoning that has no signature yet.
    client.finalizeRun({ aborted: true });
    // The partial answer stays as it is, and a separate `info` bubble notes the stop. The
    // bubble is display-only: transformMessagesToClientFormat drops `info` messages, so it
    // never goes to the model. Without trailing text there is no empty bubble: the steps
    // the run finished (with the synthetic tool_results) are saved with the notice.
    // The partial answer is saved with the trace of the run (RUN_STARTED had it), so it has
    // feedback buttons like a finished answer. A run that is not traced has none.
    const content = client.currentMessageContent;
    if (content) run.saveResponse(content, undefined, this.traceId, undefined, this.streamingMessageId ?? undefined);
    run.saveResponse(notice, 'info');
  };

  /**
   * Handles a server event. Takes the client instance so it can access client-internal
   * state (the tool calls it put together, currentMessageContent).
   *
   * `run` is the run the event is about: this object's. What the event saves and ends is
   * that run.
   */
  handleServerEvent = async (client: UseAIClient, event: AGUIEvent, run: StreamedRun): Promise<void> => {
    const ts = this.options.toolCalls;
    const strs = this.options.strings();

    if (event.type === EventType.RUN_STARTED) {
      this.streamingMessageId = generateMessageId();
      this.traceId = (event as RunTraceExtensions).traceId;
      this.changed();
    } else if (event.type === EventType.REASONING_MESSAGE_START) {
      this.reasoningPartEnded = false;
      this.setParts(prev => [...prev, { kind: 'reasoning', text: '' }]);
    } else if (event.type === EventType.REASONING_MESSAGE_CONTENT) {
      const reasoningEvent = event as ReasoningMessageContentEvent;
      if (this.reasoningPartEnded) {
        this.reasoningPartEnded = false;
        this.setParts(prev => [...prev, { kind: 'reasoning', text: reasoningEvent.delta }]);
      } else {
        this.appendReasoning(reasoningEvent.delta);
      }
    } else if (event.type === EventType.TEXT_MESSAGE_START) {
      const startEvent = event as TextMessageStartEvent;
      this.setParts(prev => [...prev, { kind: 'text', text: '', messageId: startEvent.messageId }]);
    } else if (event.type === EventType.TOOL_CALL_ARGS) {
      const argsEvent = event as ToolCallArgsEvent;
      this.updateToolCallPart(argsEvent.toolCallId, part => ({ ...part, args: part.args + argsEvent.delta }));
    } else if (event.type === EventType.TOOL_CALL_START) {
      const e = event as ToolCallStartEvent & Partial<ToolCallStartExtensions>;

      // Get title from event annotations, local tool definition, or null (fallback)
      const tool = ts.getTool(e.toolCallName);
      const title = e.annotations?.title ?? tool?._options?.annotations?.title ?? null;

      if (!title) {
        const fallbacks = strs.toolExecution.fallbackMessages;
        this.executingFallback = fallbacks[Math.floor(Math.random() * fallbacks.length)];
      }

      this.executing = { toolCallId: e.toolCallId, name: e.toolCallName, title };
      this.parts = [
        ...this.parts,
        { kind: 'tool_call', toolCallId: e.toolCallId, name: e.toolCallName, args: '', status: 'receiving-args' },
      ];
      this.changed();
    } else if (event.type === EventType.TOOL_CALL_END) {
      const toolCallEnd = event as ToolCallEndEvent;
      const toolCallId = toolCallEnd.toolCallId;

      if (this.executing?.toolCallId === toolCallId) this.setExecuting(null);
      this.updateToolCallPart(toolCallId, part => ({ ...part, status: 'running' }));

      const toolCallData = client.getToolCallData(toolCallId);
      if (!toolCallData) {
        console.error(`[RunStream] Tool call ${toolCallId} not found`);
        return;
      }

      const name = toolCallData.name;
      const input = JSON.parse(toolCallData.args);

      const tool = ts.getTool(name);
      const runTool = client.getRunTool(name);
      // Server and MCP tools are never sent by the client. The server runs
      // them and sends their result as TOOL_CALL_RESULT, so leave them to it.
      if (!tool && !runTool) {
        logger.debug(`[RunStream] Tool "${name}" is not a client tool, the server runs it`);
        return;
      }

      // A client tool that is gone from the registry (for example, its
      // component unmounted during the run) still goes through
      // executeToolCall: it sends an error result, so the server does not
      // wait for a result that never comes.
      const destructive = tool
        ? tool._options?.annotations?.destructiveHint === true
        : runTool?.annotations?.destructiveHint === true;

      // Defer execution if tool requires approval
      if (destructive) {
        logger.debug(`[RunStream] Tool "${name}" requires approval, deferring execution`);
        ts.storePendingToolCall(toolCallId, name, input);
        return;
      }

      await ts.executeToolCall(toolCallId, name, input);
    } else if ((event.type as string) === TOOL_APPROVAL_REQUEST) {
      const e = event as unknown as ToolApprovalRequestEvent;
      ts.handleApprovalRequest(e);
    } else if (event.type === EventType.TEXT_MESSAGE_CONTENT) {
      const contentEvent = event as TextMessageContentEvent;
      this.appendText(contentEvent.messageId, contentEvent.delta);
    } else if (event.type === EventType.REASONING_MESSAGE_END) {
      this.reasoningPartEnded = true;
    } else if (event.type === EventType.RUN_FINISHED) {
      // client.ts handleEvent already called finalizeRun({ aborted: false })
      // for RUN_FINISHED; this branch only persists the resulting state.
      // Feedback on the answer is sent with the trace id. A run that is not traced has none.
      const finishedEvent = event as RunFinishedEvent & RunTraceExtensions;
      this.persistFinalResponse(run, client, finishedEvent.traceId ?? this.traceId);
      // Ending the run aborts its signal: a tool still working for it (a question waiting
      // for the user's answer) has nobody left to answer.
      run.end('finished');
    } else if (event.type === EventType.RUN_ERROR) {
      // The user's stop does not come here: it ends the run on the page at once
      // (saveStoppedRun), and what the server says about that run afterwards is dropped.
      const errorEvent = event as RunErrorEvent;
      const errorCode = errorEvent.message as ErrorCode;
      console.error('[RunStream] Run error:', errorCode);
      const userMessage = (strs.errors as Partial<Record<ErrorCode, string>>)[errorCode] || errorEvent.message || strs.errors[ErrorCode.UNKNOWN_ERROR];
      run.saveResponse(userMessage, 'error');
      run.end('finished');
    }
  };

  /**
   * The connection of the run was lost. The server session is destroyed and the run cannot
   * resume, so it ends.
   */
  handleDisconnect = (run: StreamedRun): void => {
    // A message that is in the chat gets the error under it. A run that had not added its
    // message yet leaves nothing behind: its send fails and the caller keeps the text.
    if (run.messageAdded) {
      const strs = this.options.strings();
      run.saveResponse(strs.errors[ErrorCode.CONNECTION_LOST] || strs.errors[ErrorCode.UNKNOWN_ERROR], 'error');
    }
    run.end('finished');
  };
}
