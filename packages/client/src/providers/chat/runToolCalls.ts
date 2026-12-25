import type { ToolAnnotations, ToolApprovalRequestEvent } from '../../types';
import type { UseAIClient, ClientPage } from '../../client';
import type { ToolsDefinition, ToolExecutionContext } from '../../defineTool';
import { jsonValuesEqual } from '../../utils/jsonValuesEqual';
import { logger } from '../../utils/logger';

/**
 * Pending tool approval request state.
 */
export interface PendingToolApproval {
  toolCallId: string;
  toolCallName: string;
  toolCallArgs: Record<string, unknown>;
  annotations?: ToolAnnotations;
  /** Optional message explaining why approval is needed (runtime approval) */
  message?: string;
  /** Optional metadata for the approval request (runtime approval) */
  metadata?: Record<string, unknown>;
  /** True when edited arguments sent with an approval of this request are applied */
  acceptsModifiedArgs?: boolean;
}

/** Edited tool arguments, keyed by the toolCallId of the pending approval. */
export type ModifiedToolArgs = Record<string, Record<string, unknown>>;

/**
 * Whether a pending approval belongs to a tool call: the call's own approval
 * (`destructiveHint`, keyed by its `toolCallId`), or one the tool asked for
 * with `ctx.requestApproval`, keyed `${toolCallId}-runtime-${timestamp}`.
 */
export function isApprovalForToolCall(approval: PendingToolApproval, toolCallId: string): boolean {
  return approval.toolCallId === toolCallId || approval.toolCallId.startsWith(`${toolCallId}-runtime-`);
}

/**
 * The tools of the page: what components registered with `useAI()`. They live as long as
 * the page does, not as long as a chat repository, so they are given to the run's tool calls
 * from outside (`useToolRegistry`). The client reads the same object for what it sends: the
 * definitions of the tools and the state of the page, as they are at that moment.
 */
export interface PageTools extends ClientPage {
  /** The tool registered under `name`, or `undefined` when no mounted component has it. */
  get(name: string): ToolsDefinition[string] | undefined;
  /** Calls the tool and resolves with what it returned. Rejects when it is not registered. */
  execute(name: string, input: unknown, ctx: ToolExecutionContext): Promise<unknown>;
  /**
   * Waits until the page has rendered what the tool changed, so the result goes back with
   * the state and the tools the page has after the call.
   */
  settle(name: string, result: unknown): Promise<void>;
}

export interface RunToolCallsHost {
  /** The connection the results and approval answers go out on. `null` before there is one. */
  client(): UseAIClient | null;
  tools: PageTools;
  /**
   * The signal of the run (`ChatRun.signal`), aborted when the run ends. Every tool gets it
   * as `ctx.signal`, and nothing of a call takes effect after it is aborted.
   */
  signal: AbortSignal;
  /** The approvals waiting for the user have changed. */
  onChange(): void;
}

/** The approvals of a page without a run: none. */
export const NO_APPROVALS: PendingToolApproval[] = [];

/**
 * The client tool calls of one run: calling the tool, sending its result, and the approvals
 * that wait for the user (a `destructiveHint` call, or a tool that asks with
 * `ctx.requestApproval`). One for each run, held by its `ChatRun` and over with it.
 *
 * Every call gets the signal of the run as `ctx.signal`, and nothing of the call takes
 * effect after that signal is aborted (U6). The approvals that wait then are dropped.
 */
export class RunToolCalls {
  /** The approvals waiting for the user. A new array each time it changes. */
  pendingApprovals: PendingToolApproval[] = NO_APPROVALS;
  private readonly pendingCalls = new Map<string, { name: string; input: unknown }>();
  /** Resolvers for runtime approval requests (from ctx.requestApproval) */
  private readonly runtimeResolvers = new Map<string, (result: { approved: boolean; reason?: string }) => void>();
  /** The client tool calls that are executing now. */
  private readonly executing = new Set<object>();

  constructor(private readonly host: RunToolCallsHost) {
    host.signal.addEventListener('abort', this.runEnded, { once: true });
  }

  private setPending(next: PendingToolApproval[]): void {
    if (next === this.pendingApprovals) return;
    this.pendingApprovals = next.length > 0 ? next : NO_APPROVALS;
    this.host.onChange();
  }

  /** The tool the page has registered under `name`. */
  getTool = (name: string): ToolsDefinition[string] | undefined => this.host.tools.get(name);

  /** Whether a client tool is executing for the run, which has not ended. */
  isExecuting = (): boolean => this.executing.size > 0 && !this.host.signal.aborted;

  /**
   * The run ended, however it ended: its signal was aborted. Drops the approvals still
   * waiting for the user: a tool approved after its run ended would act with nobody left
   * to receive its result, and a tool waiting in `ctx.requestApproval` gets
   * `{ approved: false }`.
   */
  private runEnded = (): void => {
    // The server waits for an approval without ending the run, so approvals
    // are still pending here only when the run did not finish normally:
    // stopped, failed, disconnected or the provider was torn down.
    this.pendingCalls.clear();
    const resolvers = [...this.runtimeResolvers.values()];
    this.runtimeResolvers.clear();
    for (const resolve of resolvers) {
      resolve({ approved: false, reason: 'The run ended before the user answered' });
    }
    this.setPending(NO_APPROVALS);
  };

  /** Handle a tool approval request event from the server */
  handleApprovalRequest = (event: ToolApprovalRequestEvent): void => {
    logger.debug('[RunToolCalls] Tool approval requested:', event.toolCallName, event.toolCallId);
    this.setPending([
      ...this.pendingApprovals,
      {
        toolCallId: event.toolCallId,
        toolCallName: event.toolCallName,
        toolCallArgs: event.toolCallArgs,
        annotations: event.annotations,
        message: event.message,
        metadata: event.metadata,
        acceptsModifiedArgs: event.acceptsModifiedArgs,
      },
    ]);
  };

  /**
   * Execute a tool call and send the response to the server.
   *
   * The tool gets the run's signal as `ctx.signal`, and nothing of the call takes effect
   * after it is aborted.
   */
  executeToolCall = async (toolCallId: string, name: string, input: unknown): Promise<void> => {
    const { signal } = this.host;
    // The run ended before its tool was called (an approval answered late).
    if (signal.aborted) return;
    const client = this.host.client();
    if (!client) {
      console.error('[RunToolCalls] No client available for tool execution');
      return;
    }

    try {
      // Build ToolExecutionContext with requestApproval for runtime approvals
      const ctx: ToolExecutionContext = {
        toolCallId,
        signal,
        requestApproval: ({ message, metadata }) => {
          // A tool that goes on after its run ended has nobody to ask: the question would
          // show on a page that may display another chat by now.
          if (signal.aborted) {
            return Promise.resolve({ approved: false, reason: 'The run ended before the user answered' });
          }
          return new Promise<{ approved: boolean; reason?: string }>((resolve) => {
            const approvalId = `${toolCallId}-runtime-${Date.now()}`;
            this.runtimeResolvers.set(approvalId, resolve);
            this.setPending([
              ...this.pendingApprovals,
              {
                toolCallId: approvalId,
                toolCallName: name,
                toolCallArgs: (input as Record<string, unknown>) || {},
                message,
                metadata,
              },
            ]);
          });
        },
      };

      logger.debug('[RunToolCalls] Executing tool...');
      let result: unknown;
      const entry = {};
      this.executing.add(entry);
      try {
        result = await this.host.tools.execute(name, input, ctx);
      } finally {
        this.executing.delete(entry);
      }
      // The run ended while the tool worked (e.g. a question gave up waiting on
      // `ctx.signal`). Nothing is left to receive the result, so skip waiting
      // for the page as well.
      if (signal.aborted) return;

      await this.host.tools.settle(name, result);

      // The run may also have ended during the wait above.
      if (signal.aborted) return;
      client.sendToolResponse(toolCallId, result);
    } catch (err) {
      console.error('Tool execution error:', err);
      if (signal.aborted) return;
      client.sendToolResponse(toolCallId, {
        error: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  };

  /** Store a tool call as pending approval (deferred execution) */
  storePendingToolCall = (toolCallId: string, name: string, input: unknown): void => {
    logger.debug(`[RunToolCalls] Storing pending tool call "${name}" for approval`);
    this.pendingCalls.set(toolCallId, { name, input });
  };

  /**
   * Runs a client tool call after the user approved it.
   *
   * The approval dialog shows the name and arguments of the TOOL_APPROVAL_REQUEST event,
   * but the call itself comes from TOOL_CALL_END. The tool runs only when both name the
   * same tool, and with exactly the arguments the user approved: the edited arguments,
   * or else the shown arguments, which must equal the call arguments. Otherwise the
   * tool does not run and the server gets an error result.
   */
  private async executePendingToolAfterApproval(approval: PendingToolApproval, modifiedArgs?: Record<string, unknown>): Promise<void> {
    const { toolCallId } = approval;
    const pendingTool = this.pendingCalls.get(toolCallId);
    if (!pendingTool) {
      console.warn(`[RunToolCalls] No pending tool found for ${toolCallId}`);
      return;
    }

    this.pendingCalls.delete(toolCallId);

    const nameMatches = pendingTool.name === approval.toolCallName;
    const argsMatch = modifiedArgs !== undefined || jsonValuesEqual(pendingTool.input, approval.toolCallArgs);
    if (!nameMatches || !argsMatch) {
      console.error(`[RunToolCalls] Tool call ${toolCallId} differs from the approval request, refusing to run it`);
      this.host.client()?.sendToolResponse(toolCallId, {
        error: `Tool execution refused: the tool call differs from the tool call the user approved. ${pendingTool.name} did not run.`,
      });
      return;
    }

    await this.executeToolCall(toolCallId, pendingTool.name, modifiedArgs ?? pendingTool.input);
  }

  private async approve(modifiedArgsByToolCallId?: ModifiedToolArgs): Promise<void> {
    const client = this.host.client();
    if (!client) return;
    const pendingTools = [...this.pendingApprovals];
    for (const toolCallId of Object.keys(modifiedArgsByToolCallId ?? {})) {
      const pending = pendingTools.find(approval => approval.toolCallId === toolCallId);
      if (!pending?.acceptsModifiedArgs) {
        throw new Error(`[RunToolCalls] Approval ${toolCallId} does not accept edited arguments`);
      }
    }
    logger.debug('[RunToolCalls] Approving all tool calls:', pendingTools.length);

    this.setPending(NO_APPROVALS);
    const runSignal = this.host.signal;

    for (const pending of pendingTools) {
      // The run ended while an earlier approved tool ran: its end dropped the
      // rest, so approving them would answer a run that is over.
      if (runSignal.aborted) break;
      // Check if this is a runtime client-side approval (from ctx.requestApproval)
      const runtimeResolver = this.runtimeResolvers.get(pending.toolCallId);
      if (runtimeResolver) {
        this.runtimeResolvers.delete(pending.toolCallId);
        runtimeResolver({ approved: true });
      } else {
        // Server-side approval (destructiveHint flow)
        // Copy the edited arguments once, so the server gets and the tool runs the same value.
        const edited = modifiedArgsByToolCallId?.[pending.toolCallId];
        const modifiedArgs = edited === undefined ? undefined : structuredClone(edited);
        client.sendToolApprovalResponse(pending.toolCallId, true, undefined, modifiedArgs);
        await this.executePendingToolAfterApproval(pending, modifiedArgs);
      }
    }
  }

  /** Approve all pending tool calls and execute them */
  approveAll = (): Promise<void> => this.approve();

  /**
   * Approve all pending tool calls. A call whose toolCallId is a key of
   * `modifiedArgs` runs with those arguments instead of the AI's. Rejects, and
   * approves nothing, when a key names an approval without `acceptsModifiedArgs`.
   */
  approveWithArgs = (modifiedArgs: ModifiedToolArgs): Promise<void> => this.approve(modifiedArgs);

  /** Reject all pending tool calls with optional reason */
  rejectAll = (reason?: string): void => {
    const client = this.host.client();
    if (!client) return;
    const pendingTools = [...this.pendingApprovals];
    logger.debug('[RunToolCalls] Rejecting all tool calls:', pendingTools.length, reason);

    this.setPending(NO_APPROVALS);

    for (const pending of pendingTools) {
      // Check if this is a runtime client-side approval (from ctx.requestApproval)
      const runtimeResolver = this.runtimeResolvers.get(pending.toolCallId);
      if (runtimeResolver) {
        this.runtimeResolvers.delete(pending.toolCallId);
        runtimeResolver({ approved: false, reason });
      } else {
        // Server-side approval (destructiveHint flow)
        client.sendToolApprovalResponse(pending.toolCallId, false, reason);
        this.pendingCalls.delete(pending.toolCallId);
      }
    }
  };
}
