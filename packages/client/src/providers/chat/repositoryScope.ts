import type { ChatRepository, Chat, ChatMetadata, CreateChatOptions, PersistedMessage, PersistedMessageContent } from '../chatRepository/types';
import type { AGUIEvent, FeedbackValue, Message, MultimodalContent, UseAIForwardedProps } from '../../types';
import { ErrorCode } from '../../types';
import type { UseAIClient, RunTarget } from '../../client';
import type { UseAIStrings } from '../../theme';
import type { FileAttachment, FileUploadConfig, FileProcessingState } from '../../fileUpload/types';
import { processAttachments, getTransformedContent, type TransformationCache, type TransformFiles } from '../../fileUpload/processAttachments';
import { buildPersistedParts } from '../../fileUpload/buildPersistedParts';
import { extractTurnMessages } from '../../utils/messageConversion';
import { markMessageNotAdded, runStoppedError } from '../../utils/sendErrors';
import { logger } from '../../utils/logger';
import type { ChatSaveStatus } from './chatWriteQueue';
import { ChatStore, type ChatStatus, type InitialChat } from './chatStore';
import { ChatRun } from './chatRun';
import type { RunEndReason } from './chatRun';
import { NO_APPROVALS, type PageTools, type PendingToolApproval, type ModifiedToolArgs } from './runToolCalls';
import { NO_PARTS, type ChatStreamingPart, type ExecutingToolDisplay } from './runStream';
import { MessageQueue, type SendMessageOptions } from './messageQueue';

/**
 * What a {@link RepositoryScope} needs of the page it is on. These things live as long as the
 * page does, and stay when the scope is replaced with the repository. Each is read when
 * it is used, so the scope works with what the page has now.
 */
export interface RepositoryScopeHost {
  /** The connection to the server. `null` before there is one. */
  client(): UseAIClient | null;
  /** The tools components registered with `useAI()`. */
  tools: PageTools;
  /** The agent the user selected, or `null` for the server default. Read for each run. */
  selectedAgent(): string | null;
  /** UI strings: the errors and notices that are saved in a chat. */
  strings(): UseAIStrings;
  /** Which chat to start with. Read each time the scope opens its first chat. */
  initialChat(): InitialChat;
  /** The file upload configuration, or `undefined` when uploads are off. */
  fileUploadConfig(): FileUploadConfig | undefined;
  /** Called before each message is sent, for the props that go to the server with it. */
  forwardedPropsProvider(): ((context: { chatId: string | null; chat: Chat | null }) => UseAIForwardedProps | Promise<UseAIForwardedProps>) | undefined;
  /** Opens or closes the chat panel (`sendMessage({ openChat })`). */
  setOpen(open: boolean): void;
}

/**
 * What a render shows of a {@link RepositoryScope}. The object is replaced when one of its
 * values changes, and is the same object otherwise.
 */
export interface RepositoryScopeState {
  /** Whether the chat can be used. See {@link ChatStatus}. */
  status: ChatStatus;
  /** The error that made `status` `error`, otherwise `null`. */
  initError: unknown;
  /** The displayed chat ID. `null` only while `status` is not `ready`. */
  displayedChatId: string | null;
  /** The messages of the displayed chat. Empty while `status` is not `ready`. */
  messages: PersistedMessage[];
  /** Whether the open chats are saved in the repository. */
  saveStatus: ChatSaveStatus;
  /** The error of the failed write when `saveStatus` is `error`, otherwise `null`. */
  saveError: unknown;
  /**
   * Whether a message can be sent to the displayed chat: `status` is `ready`, and no other
   * chat is being opened in its place. A message sent otherwise is rejected.
   */
  acceptsMessages: boolean;
  /** Whether a run is in flight: from the moment its message is accepted until it ends. */
  runInFlight: boolean;
  /** Whether the run in flight is of the displayed chat. What it streams is shown only there. */
  runInDisplayedChat: boolean;
  /** The approvals waiting for the user. */
  pendingApprovals: PendingToolApproval[];
  /** The in-flight answer split into ordered parts; empty between runs. */
  streamingParts: ChatStreamingPart[];
  /** Id the streaming answer will be persisted under, or `null` between runs. */
  streamingMessageId: string | null;
  /** The tool the run is executing, for display, or `null`. */
  executingTool: ExecutingToolDisplay | null;
  /** Progress of the attachments the run in flight is preparing, or `null`. */
  fileProcessing: FileProcessingState | null;
}

/**
 * The functions of a scope that are handed to an application or a chat UI, which may keep
 * them. Each belongs to the scope that made it and goes through one gate
 * ({@link RepositoryScope.functions}): once that scope is closed (the repository became
 * another instance, or the provider unmounted) it does nothing (R1).
 */
export interface RepositoryScopeFunctions {
  /** Tries to open a chat again after it failed. `status` shows the result. */
  retryInitialization: () => void;
  /** Opens a new, empty chat and returns its id. See {@link RepositoryScope.createNewChat}. */
  createNewChat: (options?: CreateChatOptions) => Promise<string>;
  /** Loads an existing chat by ID. See {@link RepositoryScope.loadChat}. */
  loadChat: (chatId: string) => Promise<void>;
  /** Deletes a chat by ID. See {@link RepositoryScope.deleteChat}. */
  deleteChat: (chatId: string) => Promise<void>;
  /** Lists all available chats. See {@link RepositoryScope.listChats}. */
  listChats: () => Promise<Array<Omit<Chat, 'messages'>>>;
  /** Get the displayed chat. Metadata is frozen to prevent accidental mutation. */
  getCurrentChat: () => Promise<Chat | null>;
  /** Clears the messages of the displayed chat */
  clearCurrentChat: () => Promise<void>;
  /** Update metadata for the displayed chat. Rejects when no chat is open or the save fails. */
  updateMetadata: (metadata: ChatMetadata, overwrite?: boolean) => Promise<void>;
  /** Sets the feedback of a message in the displayed chat and saves it in the background. */
  setMessageFeedback: (messageId: string, feedback: FeedbackValue) => void;
  /** Saves again every chat whose last write failed. */
  retrySave: () => void;
  /** Runs a file transformer, with the results the scope keeps. See {@link RepositoryScope.transformFiles}. */
  transformFiles: RepositoryScope['transformFiles'];
  /** Sends a message now, after the run in flight. See {@link RepositoryScope.send}. */
  send: RepositoryScope['send'];
  /** Queues a programmatic message. See {@link RepositoryScope.sendMessage}. */
  sendMessage: (message: string, options?: SendMessageOptions) => Promise<void>;
}

/** Sending a message: a closed scope rejects it as not added, and the send says the rest itself. */
const MESSAGE_FUNCTIONS: ReadonlySet<keyof RepositoryScopeFunctions> = new Set(['send', 'sendMessage']);
/** Functions that return nothing: in a closed scope they do nothing. */
const SILENT_FUNCTIONS: ReadonlySet<keyof RepositoryScopeFunctions> = new Set(['retryInitialization', 'setMessageFeedback', 'retrySave']);

/**
 * The chats and the runs of one chat repository instance. Named for the repository, not
 * for a conversation: it holds many chats.
 *
 * Everything that lives as long as that repository is the one in use is here: its chats
 * ({@link ChatStore}), the run in flight ({@link ChatRun}), what that run has on the page
 * (its tool calls and approvals, what it streamed, the progress of its files), the send
 * itself ({@link send}), the messages that wait to be sent ({@link sendMessage}) and what
 * the file transformers returned ({@link transformFiles}).
 *
 * One is made for each repository instance. When the repository is replaced, the scope is
 * closed ({@link close}) and dropped, and another is made: nothing is cleared piece by
 * piece, and nothing is carried over. What comes back to a closed scope changes nothing,
 * and the functions it handed out do nothing (R1, {@link functions}).
 *
 * It does not use React. A page reads {@link state} and hears of changes with
 * {@link subscribe} (`hooks/useRepositoryScope.ts`). What lives as long as the page (the
 * connection, the tools components registered, the props of the provider) is given to it
 * as a {@link RepositoryScopeHost}.
 *
 * The rules this keeps are in docs/chat-lifecycle.md: U1, U3, U4 and U9 here, the others in
 * the objects it holds.
 */
export class RepositoryScope {
  readonly store: ChatStore;
  private readonly queue: MessageQueue;
  /** The run in flight (U1). */
  private run: ChatRun | null = null;
  /** Resolves when the run in flight ends. `null` when there is none. */
  private runEnd: { promise: Promise<void>; resolve: () => void } | null = null;
  /**
   * What the file transformers returned for the files of this repository's chats. A
   * transformer that returns after the scope closed writes here, where nobody reads.
   */
  private readonly transformations: TransformationCache = new Map();
  private readonly listeners = new Set<() => void>();
  private snapshot: RepositoryScopeState;
  /**
   * The functions that are handed out. The same object for as long as the scope lives.
   * Inside the scope its own methods are called, without the gate.
   */
  readonly functions: RepositoryScopeFunctions;
  private approvalCheckQueued = false;
  /** The scope of the same repository that took this closed one's place, if any ({@link replacedBy}). */
  private successor: RepositoryScope | null = null;

  constructor(
    readonly repository: ChatRepository,
    private readonly host: RepositoryScopeHost,
  ) {
    this.store = new ChatStore(repository, {
      onChange: () => this.changed(),
      initialChat: () => host.initialChat(),
    });
    this.queue = new MessageQueue({
      sendFn: (...args) => this.send(...args),
      createNewChat: options => this.createNewChat(options),
      setOpen: open => host.setOpen(open),
      connected: () => host.client()?.isConnected() ?? false,
      idle: () => this.idle(),
      closed: () => this.closed,
    });
    this.snapshot = this.read();
    this.functions = this.handOut();
  }

  /**
   * Makes {@link functions}: every function that leaves the scope, each behind the same gate.
   * The one place that says what a function of a closed scope does, so a function that is
   * added here needs no check of its own:
   * - called in a closed scope, it rejects with "The chat was closed";
   * - answered after the scope was closed meanwhile, it rejects the same way: nothing of
   *   this repository is handed over anymore;
   * - in both cases, when another scope of the same repository took this one's place
   *   ({@link replacedBy}), that scope is asked instead.
   * Two kinds differ. A message is rejected as not added, and only when it is sent: what a
   * send that began says afterwards is its own ({@link send}), because by then the message
   * may be in a chat. A function that returns nothing does nothing.
   *
   * A function is also the first thing that may be asked of the scope (a child's effect
   * runs before the provider's): the scope is started here.
   */
  private handOut(): RepositoryScopeFunctions {
    const own: RepositoryScopeFunctions = {
      retryInitialization: this.retryInitialization,
      createNewChat: this.createNewChat,
      loadChat: this.loadChat,
      deleteChat: this.deleteChat,
      listChats: this.listChats,
      getCurrentChat: this.getCurrentChat,
      clearCurrentChat: this.clearCurrentChat,
      updateMetadata: this.updateMetadata,
      setMessageFeedback: this.setMessageFeedback,
      retrySave: this.retrySave,
      transformFiles: this.transformFiles,
      send: this.send,
      sendMessage: this.sendMessage,
    };
    const closed = () => new Error('The chat was closed');
    const gate = (name: keyof RepositoryScopeFunctions, call: (...args: unknown[]) => unknown) => {
      /** The same function of the scope that took this one's place ({@link replacedBy}). */
      const next = () => this.successor?.functions[name] as ((...args: unknown[]) => unknown) | undefined;
      if (SILENT_FUNCTIONS.has(name)) {
        return (...args: unknown[]): void => {
          if (this.closed) {
            next()?.(...args);
            return;
          }
          this.start();
          call(...args);
        };
      }
      const message = MESSAGE_FUNCTIONS.has(name);
      return async (...args: unknown[]): Promise<unknown> => {
        if (this.closed) {
          const forward = next();
          if (forward) return forward(...args);
          throw message ? markMessageNotAdded(closed()) : closed();
        }
        this.start();
        if (message) return call(...args);
        let result: unknown;
        try {
          result = await call(...args);
        } catch (error) {
          // Closed meanwhile: what the call says is about chats nobody has anymore.
          if (!this.closed) throw error;
        }
        if (!this.closed) return result;
        // Asked of this scope and not answered by it: asked again of the one in its place.
        const forward = next();
        if (forward) return forward(...args);
        throw closed();
      };
    };
    const names = Object.keys(own) as Array<keyof RepositoryScopeFunctions>;
    return Object.fromEntries(
      names.map(name => [name, gate(name, own[name] as (...args: unknown[]) => unknown)]),
    ) as unknown as RepositoryScopeFunctions;
  }

  // ── Opening and closing ───────────────────────────────────────────────────

  /** Opens the first chat, the first time it is called. Does nothing in a closed scope. */
  start(): void {
    this.store.start();
  }

  /**
   * Closes the scope: its repository was replaced, or the provider unmounted. The run in
   * flight is stopped (U6), with everything it has on the page, and nobody is told of
   * changes anymore. Its saves end with it: the one the repository is working on is left to
   * finish, the others are dropped.
   */
  close(): void {
    if (this.closed) return;
    this.listeners.clear();
    this.store.close();
  }

  /**
   * Another scope of the same repository takes the place of this closed one: React cleaned
   * up the provider's effects and ran them again without a new render in between (StrictMode
   * after the first mount, a Suspense boundary that shows the provider again). The repository
   * is still the one in use, so the functions this scope handed out are answered by `next`
   * from here on. Without this, a child's mount-only effect would call a closed scope under
   * StrictMode, and nothing would run it again.
   */
  replacedBy(next: RepositoryScope): void {
    this.successor = next;
  }

  /** Whether the scope was closed: its repository was replaced, or the provider unmounted. */
  get closed(): boolean {
    return this.store.closed;
  }

  // ── What a render shows ───────────────────────────────────────────────────

  /** What a render shows. The same object until one of its values changes. */
  get state(): RepositoryScopeState {
    return this.snapshot;
  }

  /** Calls `listener` each time {@link state} has become another object. Returns the way to stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private read(): RepositoryScopeState {
    const { store, run } = this;
    const displayedChatId = store.displayedChatId;
    return {
      status: store.status,
      initError: store.initError,
      displayedChatId,
      messages: store.messages,
      saveStatus: store.saveStatus,
      saveError: store.saveError,
      acceptsMessages: store.acceptsMessages,
      runInFlight: run !== null,
      runInDisplayedChat: run !== null && displayedChatId !== null && run.chatId === displayedChatId,
      // What a run has on the page is the run's: without one there is none.
      pendingApprovals: run?.toolCalls.pendingApprovals ?? NO_APPROVALS,
      streamingParts: run?.stream.streamingParts ?? NO_PARTS,
      streamingMessageId: run?.stream.streamingMessageId ?? null,
      executingTool: run?.stream.executingTool ?? null,
      fileProcessing: run?.fileProcessing ?? null,
    };
  }

  /** Something that is shown may have changed. Tells the listeners when it has. */
  private changed(): void {
    // Called by the objects this one holds, also while it is being made.
    if (!this.snapshot) return;
    this.rejectApprovalsOfAnotherChat();
    const next = this.read();
    const previous = this.snapshot;
    const keys = Object.keys(next) as Array<keyof RepositoryScopeState>;
    if (keys.every(key => next[key] === previous[key])) return;
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }

  // ── Chats ─────────────────────────────────────────────────────────────────

  /** Tries to open a chat again after it failed. `state.status` shows the result. */
  retryInitialization = (): void => this.store.retryInitialization();

  /**
   * Opens a new, empty chat and returns its id. The chat is in memory only: it is written to
   * the repository with its first message, and is not listed before that.
   */
  createNewChat = (options?: CreateChatOptions): Promise<string> => this.store.createNewChat(options);

  /**
   * Loads an existing chat by ID. Rejects when the chat does not exist or cannot be loaded.
   * Resolves without showing it when another switch was made meanwhile.
   */
  loadChat = (chatId: string): Promise<void> => this.store.loadChat(chatId);

  /**
   * Deletes a chat by ID. The chat leaves the screen at once; when it was displayed, a new
   * chat is displayed in its place. Rejects when the repository fails: the chat then exists
   * again as it was. It is listed and can be loaded again; the screen stays as it is.
   */
  deleteChat = (chatId: string): Promise<void> => this.store.deleteChat(chatId);

  /** Lists all available chats. Does not wait for saves in progress. */
  listChats = (): Promise<Array<Omit<Chat, 'messages'>>> => this.store.listChats();

  /** Gets the displayed chat. Metadata is frozen to prevent accidental mutation. */
  getCurrentChat = async (): Promise<Chat | null> => {
    const chatId = this.store.displayedChatId;
    return chatId ? this.store.getChat(chatId) : null;
  };

  /** Clears the messages of the displayed chat. */
  clearCurrentChat = async (): Promise<void> => {
    const chatId = this.store.displayedChatId;
    if (chatId && this.store.write(chatId, chat => ({ ...chat, messages: [] }))) {
      logger.debug('[RepositoryScope] Cleared chat:', chatId);
    }
  };

  /**
   * Update metadata for the displayed chat. Rejects when no chat is open or the save fails.
   * The metadata of a chat without messages is kept in memory until its first message.
   */
  updateMetadata = (metadata: ChatMetadata, overwrite = false): Promise<void> => this.store.updateMetadata(metadata, overwrite);

  /** Sets the feedback of a message in the displayed chat and saves it in the background. */
  setMessageFeedback = (messageId: string, feedback: FeedbackValue): void => {
    const chatId = this.store.displayedChatId;
    if (!chatId) {
      console.warn('[RepositoryScope] No chat ID, cannot update feedback');
      return;
    }
    if (!this.store.messages.some(msg => msg.id === messageId)) {
      console.warn('[RepositoryScope] Message not found:', messageId);
      return;
    }
    this.store.write(chatId, chat => ({
      ...chat,
      messages: chat.messages.map(msg => (msg.id === messageId ? { ...msg, feedback } : msg)),
    }));
  };

  /** Saves again every chat whose last write failed. */
  retrySave = (): void => this.store.retrySave();

  /**
   * Runs a file transformer, or returns what it returned for the same files before in this
   * scope. For a file that is transformed when it is attached, before it is sent.
   */
  transformFiles: TransformFiles = (files, transformer, context, onProgress) =>
    getTransformedContent(files, transformer, context, onProgress, this.transformations);

  // ── The run in flight ─────────────────────────────────────────────────────

  /**
   * Starts a run in the displayed chat, or in `newChatId` (a chat that `createNewChat` just
   * returned). Returns `null` when no chat takes the message, or a run is in flight.
   */
  private beginRun(newChatId?: string): ChatRun | null {
    if (this.run) return null;
    const run = ChatRun.begin(this.store, {
      onEnd: (ended, reason) => this.runEnded(ended, reason),
      client: () => this.host.client(),
      tools: this.host.tools,
      strings: () => this.host.strings(),
      onChange: () => this.changed(),
    }, newChatId);
    if (!run) return null;
    this.run = run;
    let resolve = () => {};
    const promise = new Promise<void>((done) => { resolve = done; });
    this.runEnd = { promise, resolve };
    this.changed();
    return run;
  }

  /**
   * Every way a run ends comes here, from {@link ChatRun.end}: finished, failed, stopped,
   * disconnected, its chat closed, or its send stopped halfway. The one place that decides
   * by the reason what the chat gets and whether the server is told. The run's signal is
   * aborted by then, so a tool that is still working for it changes nothing more. Then this
   * clears what the page shows of the run, and lets the next message go out (U9).
   */
  private runEnded(run: ChatRun, reason: RunEndReason): void {
    // A run that the user stopped, or that lost its chat, ends without waiting for the server.
    if (reason !== 'finished') {
      const client = run.sent ? this.host.client() : null;
      if (reason === 'aborted') {
        // What the run had answered is all on the page: it is saved with a notice. A message
        // that is not in the chat yet goes back to the caller (see send).
        if (run.messageAdded) run.stream.saveStoppedRun(run, client);
      } else if (run.messageAdded) {
        // The message is not left without an answer when the chat comes back (its delete
        // failed). A chat that is gone, or of a replaced repository, takes nothing.
        const errors = this.host.strings().errors;
        run.saveResponse(errors[ErrorCode.UNKNOWN_ERROR], 'error');
      }
      // The server is told to abort the run, and nothing it still sends for it is taken, so
      // the next run does not wait for it.
      client?.abortRun();
    }
    if (this.run === run) {
      this.run = null;
      const end = this.runEnd;
      this.runEnd = null;
      end?.resolve();
    }
    this.changed();
  }

  /**
   * The user stops the run in flight. It ends at once, sent or not: what it had answered is
   * saved in its chat with a notice. Does nothing without a run.
   */
  stopRun = (): void => this.run?.end('aborted');

  // ── What the connection brings ────────────────────────────────────────────

  /**
   * An event from the server. An event that is not about the run in flight (the run was not
   * sent yet, or the event names another run) does not reach it: it would end it, or be
   * saved in its chat (U5). What an event starts (a tool call) gets the signal of its run,
   * and is over with that run. The events of a run that was stopped never come here
   * (`UseAIClient.abortRun`).
   */
  handleServerEvent = async (client: UseAIClient, event: AGUIEvent): Promise<void> => {
    const run = this.run;
    if (!run || !run.accepts(event as { type: string; runId?: string })) {
      logger.debug('[RepositoryScope] Dropping an event that is not of the run in flight:', event.type);
      return;
    }
    await run.stream.handleServerEvent(client, event, run);
  };

  /** The run finished steps (`UseAIClient.onRunStep`). They are the run's own: it saves them with its answer. */
  handleRunStep = (messages: Message[]): void => {
    const run = this.run;
    if (run?.sent) run.addSteps(extractTurnMessages(messages));
  };

  /** A tool call got its result (`UseAIClient.onToolResult`). */
  handleToolResult = (toolCallId: string, content: string): void => this.run?.stream.handleToolResult(toolCallId, content);

  /** The connection was lost: the run in flight ends (U7). */
  handleDisconnect = (): void => this.run?.stream.handleDisconnect(this.run);

  // ── Approvals ─────────────────────────────────────────────────────────────

  /** Approves every approval that waits for the user, and executes the calls. */
  approveAll = async (): Promise<void> => this.run?.toolCalls.approveAll();
  /** As {@link approveAll}, with edited arguments for the calls that accept them. */
  approveWithArgs = async (modifiedArgs: ModifiedToolArgs): Promise<void> => this.run?.toolCalls.approveWithArgs(modifiedArgs);
  /** Rejects every approval that waits for the user. */
  rejectAll = (reason?: string): void => this.run?.toolCalls.rejectAll(reason);
  /** Whether a client tool is executing now. */
  isToolExecuting = (): boolean => this.run?.toolCalls.isExecuting() ?? false;

  private approvalsAreOfAnotherChat(): boolean {
    return this.run !== null
      && this.run.toolCalls.pendingApprovals.length > 0
      && this.run.chatId !== this.store.displayedChatId;
  }

  /**
   * An approval is answered on the page of its run's chat. When another chat is displayed,
   * the approvals are rejected: the user would answer them without seeing what they are for.
   *
   * Looked at once the change that is going on is done, not in the middle of it: a delete
   * of the run's chat displays another chat first and gives the run up next, and that run
   * is not answered.
   */
  private rejectApprovalsOfAnotherChat(): void {
    if (this.approvalCheckQueued || !this.approvalsAreOfAnotherChat()) return;
    this.approvalCheckQueued = true;
    void Promise.resolve().then(() => {
      this.approvalCheckQueued = false;
      if (!this.approvalsAreOfAnotherChat()) return;
      logger.debug('[RepositoryScope] Rejecting approvals of a run in another chat:', this.run?.chatId);
      this.run?.toolCalls.rejectAll('The user switched to another chat');
    });
  }

  // ── Sending ───────────────────────────────────────────────────────────────

  /** Resolves when no run is in flight (U1): at once when there is none. */
  private async idle(): Promise<void> {
    for (let running = this.runEnd?.promise; running; running = this.runEnd?.promise) {
      await running;
    }
  }

  /**
   * Programmatically sends a message (`chat.sendMessage()`). Messages are queued and go out
   * one at a time; each waits for the run before it.
   */
  sendMessage = (message: string, options?: SendMessageOptions): Promise<void> => this.queue.sendMessage(message, options);

  /**
   * Sends a message: resolves when its run went to the server.
   *
   * One run is in flight at a time (U1): what a run produces is saved in the chat of the run
   * in flight, so a second run would take over the first one's answer. A send made during a
   * run waits for it to end, then goes to the chat that is displayed by then.
   *
   * It waits for nothing else. When no chat takes the message as it goes out (the first
   * chat is not open yet, or another chat is being opened), the caller gets it back (U4).
   */
  send = async (
    message: string,
    attachments?: FileAttachment[],
    messageForwardedProps?: UseAIForwardedProps,
    hiddenText?: string,
    newChatId?: string,
  ): Promise<void> => {
    const fileUploadConfig = this.host.fileUploadConfig();
    const forwardedPropsProvider = this.host.forwardedPropsProvider();
    await this.idle();
    // The message was written for a chat of the repository in use when it was sent.
    if (this.closed) {
      throw markMessageNotAdded(new Error('The chat was closed'));
    }
    const client = this.host.client();
    if (!client) {
      throw markMessageNotAdded(new Error('Not connected to UseAI server'));
    }

    // The run and its chat, chosen now: the displayed chat, or newChatId from
    // sendMessage({ newChat: true }). The run's answer is saved in this chat, and its
    // history is that chat's messages as they are now (U2, U3).
    const run = this.beginRun(newChatId);
    if (!run) {
      throw markMessageNotAdded(new Error('No chat is open'));
    }
    const activeChatId = run.chatId;
    /**
     * Why this send must stop, or `null`. Asked after every await: the run lost its chat
     * (deleted, or the repository was replaced), the user stopped it, or it ended or cannot
     * go out (the connection was lost; a later send to the same chat is another run).
     */
    const stopped = (): 'closed' | 'aborted' | 'disconnected' | null => {
      const reason = run.endReason;
      if (reason === 'closed' || reason === 'aborted') return reason;
      return reason === 'finished' || !client.isConnected() ? 'disconnected' : null;
    };
    /**
     * Ends a send whose message is not in the chat yet. The caller gets the error, and the
     * chat UI puts the text back into the input.
     */
    const stopBeforeMessage = (error: unknown): Error => {
      run.end('finished');
      return markMessageNotAdded(error);
    };
    /**
     * Ends a send whose message is already in the chat. The chat gets an error bubble under
     * the message, like for a run that fails, so the message is not left without an answer.
     * When the run already ended (the connection was lost meanwhile), the bubble is in the
     * chat already.
     */
    const stopAfterMessage = (code: ErrorCode.CONNECTION_LOST | ErrorCode.UNKNOWN_ERROR) => {
      if (run.ended) return;
      const errors = this.host.strings().errors;
      run.saveResponse(errors[code] || errors[ErrorCode.UNKNOWN_ERROR], 'error');
      run.end('finished');
    };
    const errorBeforeMessage = (reason: 'closed' | 'aborted' | 'disconnected') => stopBeforeMessage(
      reason === 'aborted'
        ? runStoppedError()
        : new Error(reason === 'closed' ? 'The chat was closed' : 'Not connected to UseAI server'),
    );

    // The run's chat, history and agent are captured here, before the first await. The user can
    // switch chats while attachments are processed; everything below uses these values.
    const runTarget: RunTarget = {
      threadId: activeChatId,
      messages: run.history,
      agent: this.host.selectedAgent(),
    };
    const chat = this.store.getChat(activeChatId);
    if (chat?.agent) {
      runTarget.agent = chat.agent;
    }

    const messageParts = message.trim() ? [{ type: 'text' as const, text: message }] : [];
    let reason: ReturnType<typeof stopped>;
    let persistedContent: PersistedMessageContent = message;
    let multimodalContent: MultimodalContent[] | undefined;

    if (attachments && attachments.length > 0) {
      let fileContent: MultimodalContent[];
      try {
        fileContent = await processAttachments(attachments, {
          getCurrentChat: async () => chat,
          backend: fileUploadConfig?.backend,
          transformers: fileUploadConfig?.transformers,
          cache: this.transformations,
          onFileProgress: (_fileId, state) => {
            // The progress is the run's: what is reported after it ended shows nowhere.
            run.setFileProcessing(state);
            this.changed();
          },
        });
      } catch (error) {
        throw stopBeforeMessage(error);
      } finally {
        run.setFileProcessing(null);
        this.changed();
      }
      // Persist the transformed text alongside attachment metadata so the
      // full context survives a localStorage rehydration.
      persistedContent = buildPersistedParts(message, attachments, fileContent);

      multimodalContent = [...messageParts, ...fileContent];
    }

    if (hiddenText?.trim()) {
      persistedContent = [
        { type: 'hidden_text', text: hiddenText },
        ...(Array.isArray(persistedContent) ? persistedContent : messageParts),
      ];
      multimodalContent = [{ type: 'text', text: hiddenText }, ...(multimodalContent ?? messageParts)];
    }

    // The client does not report a message it could not send. Checked before the message is
    // added, so a send made while disconnected leaves nothing in the chat.
    reason = stopped();
    if (reason) throw errorBeforeMessage(reason);

    // Shown at once and saved in the background: the run does not wait for the repository.
    run.addUserMessage(persistedContent, multimodalContent);

    // Reload by the same id: a transformer may have updated the chat's metadata during the upload.
    const chatForProps = attachments && attachments.length > 0
      ? this.store.getChat(activeChatId)
      : chat;
    let providerProps: UseAIForwardedProps;
    try {
      // Inside the try: a provider may throw instead of returning a rejected promise.
      providerProps = forwardedPropsProvider ? await forwardedPropsProvider({ chatId: activeChatId, chat: chatForProps }) : {};
    } catch (error) {
      stopAfterMessage(ErrorCode.UNKNOWN_ERROR);
      throw error;
    }
    reason = stopped();
    if (reason === 'closed') {
      // The chat was deleted with the message in it, or belongs to a replaced repository.
      // When the delete fails, the chat comes back with the message and the error bubble.
      stopAfterMessage(ErrorCode.UNKNOWN_ERROR);
      throw new Error('The chat was closed');
    }
    // The user stopped the run before it went out: the chat has the message and the notice.
    if (reason === 'aborted') throw runStoppedError();
    // Also when the connection is back: the lost connection ended this run, and the chat
    // already says so. Sending now would start a run that nothing keeps track of.
    if (reason === 'disconnected') {
      stopAfterMessage(ErrorCode.CONNECTION_LOST);
      throw new Error('The connection was lost');
    }

    const mergedForwardedProps = {
      ...providerProps,
      ...messageForwardedProps,
    };

    try {
      const sending = client.sendPrompt(
        message,
        multimodalContent,
        Object.keys(mergedForwardedProps).length > 0
          ? mergedForwardedProps
          : undefined,
        runTarget
      );
      // From here the server's events are about this run, and the steps it finishes are its own.
      run.markSent(client.currentRunId!);
      await sending;
    } catch (error) {
      stopAfterMessage(ErrorCode.UNKNOWN_ERROR);
      throw error;
    }
  };
}
