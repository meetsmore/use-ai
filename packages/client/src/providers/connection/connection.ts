import type { AGUIEvent, AgentInfo, FeedbackValue, Message } from '../../types';
import { UseAIClient, type ClientPage } from '../../client';
import type { UseAITransport } from '../../transport/types';
import { logger } from '../../utils/logger';

/**
 * Where a connection hands what it brings: whatever keeps the runs now (the
 * `RepositoryScope` in use). A run belongs to one connection, and ends when it is lost.
 */
export interface ConnectionRuns {
  /** An event of the run in flight. */
  handleServerEvent(client: UseAIClient, event: AGUIEvent): Promise<void>;
  /** The run finished a step. */
  handleRunStep(messages: Message[]): void;
  /** A tool call got its result. */
  handleToolResult(toolCallId: string, content: string): void;
  /** The connection was lost or closed: the run in flight ends. */
  handleDisconnect(): void;
}

/**
 * What a {@link Connection} needs of the page it is on. These things live as long as the
 * page does, and stay when the connection is replaced. Each is read when it is used.
 */
export interface ConnectionHost {
  /** The client tools and the state of the page, read each time something is sent. */
  page: ClientPage;
  /** What keeps the runs now, or `null` when nothing does. */
  runs(): ConnectionRuns | null;
}

/**
 * What a render shows of a {@link Connection}. The object is replaced when one of its values
 * changes, and is the same object otherwise.
 */
export interface ConnectionState {
  /** Whether the transport is connected to the server. */
  connected: boolean;
  /** The agents the server offers. Empty until it says. */
  agents: AgentInfo[];
  /** The server's default agent. `null` until it says. */
  defaultAgent: string | null;
  /** Whether the server takes feedback on answers (Langfuse). `false` until it says. */
  langfuseEnabled: boolean;
}

/**
 * The connection to one server: its {@link UseAIClient}, what that client is listened to
 * for, and what the server said about itself (its agents, whether it takes feedback).
 *
 * One is made for each server URL. When the URL changes or the provider unmounts, the
 * connection is closed ({@link close}) and dropped, and another is made: nothing of it is
 * unsubscribed piece by piece, and nothing is carried over. What the server said belongs to
 * the connection it said it on, so a new connection starts without agents until its server
 * names them.
 *
 * It does not use React. A page reads {@link state} and hears of changes with
 * {@link subscribe} (`hooks/useConnection.ts`). What lives as long as the page (the tools,
 * the prompts, the selected agent, the chats) is not here: the connection reads the page
 * through its {@link ConnectionHost}, and hands what it brings to the runs of the moment.
 */
export class Connection {
  /** The client of this connection. Nobody else listens to it. */
  readonly client: UseAIClient;
  /** The URL of the server. */
  readonly url: string;
  private snapshot: ConnectionState = { connected: false, agents: [], defaultAgent: null, langfuseEnabled: false };
  private readonly listeners = new Set<() => void>();
  private started = false;
  private isClosed = false;

  /**
   * @param target - The URL of the server, reached over Socket.IO, or a transport to it.
   *   Making a connection opens nothing: {@link start} does.
   */
  constructor(target: string | UseAITransport, private readonly host: ConnectionHost) {
    this.url = typeof target === 'string' ? target : target.url;
    const client = new UseAIClient(target, host.page);
    this.client = client;

    // The client is this connection's alone, so what it is listened to for ends with it:
    // none of these is taken back.
    client.onConnectionStateChange((connected) => {
      logger.debug('[Connection] Connection state changed:', connected);
      this.set({ connected });
      // The server destroys its session on disconnect, so a run in flight cannot go on even
      // when the transport reconnects. It ends, and the user can send again.
      if (!connected) host.runs()?.handleDisconnect();
    });
    client.onServerInfo(info => this.set(info));
    client.onEvent('connection', async (event) => {
      await host.runs()?.handleServerEvent(client, event);
    });
    client.onRunStep(messages => host.runs()?.handleRunStep(messages));
    client.onToolResult((toolCallId, content) => host.runs()?.handleToolResult(toolCallId, content));
  }

  /** Opens the connection, the first time it is called. Does nothing once closed. */
  start(): void {
    if (this.started || this.isClosed) return;
    this.started = true;
    logger.debug('[Connection] Connecting to', this.url);
    this.client.connect();
  }

  /**
   * Closes the connection: the server URL changed, or the provider unmounted. The transport
   * is disconnected, nobody is told of changes anymore, and the run in flight ends as for a
   * lost connection.
   */
  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.listeners.clear();
    this.client.disconnect();
    this.host.runs()?.handleDisconnect();
  }

  /** Whether the connection was closed. A closed connection is never used again. */
  get closed(): boolean {
    return this.isClosed;
  }

  /** What a render shows. The same object until one of its values changes. */
  get state(): ConnectionState {
    return this.snapshot;
  }

  /** Calls `listener` each time {@link state} has become another object. Returns the way to stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private set(change: Partial<ConnectionState>): void {
    const previous = this.snapshot;
    const next = { ...previous, ...change };
    const keys = Object.keys(next) as Array<keyof ConnectionState>;
    if (keys.every(key => next[key] === previous[key])) return;
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * Sends feedback on an answer to the server, which forwards it to Langfuse. Does nothing
   * when this server does not take feedback.
   *
   * @param traceId - The id the answer was saved with (`traceId` of its RUN_FINISHED).
   */
  submitFeedback(messageId: string, traceId: string, feedback: FeedbackValue): void {
    if (!this.snapshot.langfuseEnabled) return;
    this.client.submitFeedback(messageId, traceId, feedback);
  }
}
