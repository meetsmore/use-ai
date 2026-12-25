import type { ChatRepository, Chat, ChatMetadata, CreateChatOptions, PersistedMessage } from '../chatRepository/types';
import type { MultimodalContent } from '../../types';
import { generateChatId } from '../chatRepository/types';
import { ChatWriteQueue, type ChatSaveStatus } from './chatWriteQueue';
import { logger } from '../../utils/logger';

/**
 * Which chat a provider starts with.
 *
 * - `'latest'` (default): the most recently updated chat, or a new chat when there is none.
 * - `'new'`: a new, empty chat. Nothing is read from the repository.
 * - `{ chatId }`: that chat, or a new chat when the repository does not have it.
 */
export type InitialChat = 'latest' | 'new' | { chatId: string };

/**
 * Whether the chat can be used.
 *
 * - `initializing`: the first chat is being loaded. Also after `chatRepository` changes.
 * - `ready`: a chat is open. Messages can be sent.
 * - `error`: the repository failed while the first chat was loaded. Messages are rejected
 *   until a chat is open: `create()`, `load()`, or the start tried again.
 */
export type ChatStatus = 'initializing' | 'ready' | 'error';

/**
 * Which chat is open.
 *
 * - `initializing`: no chat can be used yet. Sends are rejected.
 * - `error`: opening a chat failed.
 * - `ready`: `displayedId` is on screen. Where a run's answer is saved is decided by the run,
 *   not by what is on screen.
 */
type Lifecycle =
  | { phase: 'initializing' }
  | { phase: 'error'; error: unknown }
  | { phase: 'ready'; displayedId: string };

/** What a store knows of the run of one of its chats: how to stop it when the chat closes. */
export interface ChatRunHandle {
  /** Ends the run: its chat was deleted, or its repository was replaced. */
  end(reason: 'closed'): void;
}

/**
 * Everything the store knows about one chat id. The one record of where the chat is:
 * - `chat` null: not in memory. The id is known only because it is being deleted or was deleted.
 * - `stored` false: the repository does not have it. A new chat, until its first save succeeded.
 * - `deleting`: the promise `deleteChat` returned, from the call until it failed. It stays
 *   after the delete succeeded: the chat is gone. A chat being deleted is not shown, cannot
 *   be loaded and is not written, but still takes changes.
 * - `run`: the run in flight in this chat.
 * Whether a save of it is waiting or failed is the queue's ({@link ChatWriteQueue}).
 */
interface ChatEntry {
  chat: Chat | null;
  stored: boolean;
  deleting: Promise<void> | null;
  run: ChatRunHandle | null;
}

type OpenEntry = ChatEntry & { chat: Chat };

/**
 * One switch of the displayed chat that the user asked for: a load or a new chat. The object
 * is its identity, made when the user asks: a switch applies only while it is the latest.
 * `loading` is set while a load is reading its chat: a message is rejected meanwhile.
 */
interface Switch {
  loading: boolean;
}

export interface ChatStoreHost {
  /** Something a render shows has changed: the displayed chat, its messages, a status. */
  onChange(): void;
  /** Which chat to start with. Read each time the store opens its first chat. */
  initialChat(): InitialChat;
}

const NO_MESSAGES: PersistedMessage[] = [];

/** Deep equality for JSON-serializable values. */
function deepEquals(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A copy that callers and repositories can change without touching the chat in memory. */
function copyChat(chat: Chat): Chat {
  return {
    ...chat,
    messages: [...chat.messages],
    metadata: chat.metadata ? { ...chat.metadata } : chat.metadata,
  };
}

/** Whether the chats are in the order of `updatedAt`, newest first. */
function isNewestFirst(chats: ReadonlyArray<{ updatedAt: Date }>): boolean {
  return chats.every((chat, index) => index === 0 || new Date(chats[index - 1].updatedAt).getTime() >= new Date(chat.updatedAt).getTime());
}

/**
 * The chats of one repository, for as long as that repository is the one in use.
 *
 * Everything that belongs to the repository lives here and nowhere else: the chats in memory,
 * the ids that were deleted, which chat is displayed, and the latest switch. When the
 * repository is replaced the store is closed ({@link close}) and a new one is made.
 *
 * A store touches its own repository and its own tables only, so a closed store cannot reach
 * what is in use: nothing of it is shown, and its queue writes nothing. The store asks
 * whether it is closed in three places: it is not started ({@link start}), changes no chat
 * ({@link write}) and takes no run ({@link attachRun}). Everything else may still happen in
 * a closed store, in tables that nothing reads anymore. That a caller outside gets nothing
 * from it is the scope's (`RepositoryScope.functions`).
 *
 * The saves are the store's too ({@link ChatWriteQueue}): when the store closes, the save the
 * repository is working on is left to finish, and the ones that wait are dropped.
 *
 * Each fact is kept in one place:
 *
 * | Fact | Where |
 * |---|---|
 * | What a chat contains | the chat in memory ({@link ChatEntry}.chat) |
 * | Where a chat is for the repository | {@link ChatEntry} (`stored`, `deleting`); waiting and failed saves: {@link ChatWriteQueue} |
 * | Which chat is displayed | {@link Lifecycle} |
 * | Which switch of the displayed chat is the latest | {@link Switch} (`latestSwitch`) |
 * | The run in flight of a chat | {@link ChatEntry}.run |
 *
 * The rules this keeps are in docs/chat-lifecycle.md
 * (C1 to C6, S1 to S5). How:
 * - A change goes to memory first, then to the queue ({@link write}, {@link save}).
 * - The displayed chat changes in one place ({@link show}), which checks in the same step
 *   that the switch is the latest and the chat was not deleted.
 * - A switch begins in one place ({@link startSwitch}), when the user asks for it.
 * - A chat being deleted stays in memory until the repository has deleted it, so nothing is
 *   lost when the delete fails. It is not put back on screen then.
 */
export class ChatStore {
  private readonly queue: ChatWriteQueue;
  private readonly entries = new Map<string, ChatEntry>();
  /**
   * User messages as they went to the model, for those whose saved content holds less (see
   * `ChatRun.addUserMessage`). Only for messages sent since the chat was read from the
   * repository: a chat that is read again gets new message objects.
   */
  readonly sentContent = new WeakMap<PersistedMessage, MultimodalContent[]>();
  private life: Lifecycle = { phase: 'initializing' };
  private latestSwitch: Switch = { loading: false };
  /** How many times the initialization was started. A start that was started again does nothing more. */
  private initAttempts = 0;
  private isClosed = false;

  constructor(
    readonly repository: ChatRepository,
    private readonly host: ChatStoreHost,
  ) {
    this.queue = new ChatWriteQueue(repository, () => this.host.onChange());
  }

  /** Opens the first chat, the first time it is called. Does nothing in a closed store. */
  start(): void {
    if (!this.isClosed && this.initAttempts === 0) this.startInitialization();
  }

  // ── What a render shows ───────────────────────────────────────────────────

  /** Whether the store was closed: its repository is not in use anymore. */
  get closed(): boolean {
    return this.isClosed;
  }

  get status(): ChatStatus {
    return this.life.phase;
  }

  get initError(): unknown {
    return this.life.phase === 'error' ? this.life.error : null;
  }

  get displayedChatId(): string | null {
    return this.life.phase === 'ready' ? this.life.displayedId : null;
  }

  /**
   * Whether a message can be sent to the displayed chat: one is open, and no other chat is
   * being opened in its place.
   */
  get acceptsMessages(): boolean {
    return this.life.phase === 'ready' && !this.latestSwitch.loading;
  }

  get messages(): PersistedMessage[] {
    const chatId = this.displayedChatId;
    return (chatId && this.entries.get(chatId)?.chat?.messages) || NO_MESSAGES;
  }

  get saveStatus(): ChatSaveStatus {
    return this.queue.status;
  }

  get saveError(): unknown {
    return this.queue.error;
  }

  // ── Opening and closing ───────────────────────────────────────────────────

  private setLife(next: Lifecycle): void {
    this.life = next;
    this.host.onChange();
  }

  /** Makes `phase` `initializing` until the first chat is open, or `error` when that fails. */
  private startInitialization(): void {
    this.initAttempts++;
    const attempt = this.initAttempts;
    this.setLife({ phase: 'initializing' });
    void this.initialize(this.host.initialChat(), attempt).catch((error: unknown) => {
      // Not when a chat was opened meanwhile, or when it was started again.
      if (this.life.phase !== 'initializing' || this.initAttempts !== attempt) return;
      console.error('[ChatStore] Failed to initialize chat:', error);
      this.setLife({ phase: 'error', error });
    });
  }

  /**
   * Opens the first chat. Not a switch: a load asked for meanwhile comes after it, and a chat
   * that was opened meanwhile stays.
   */
  private async initialize(initial: InitialChat, attempt: number): Promise<void> {
    const starting = () => this.life.phase === 'initializing' && this.initAttempts === attempt;
    let chatId: string | null = null;
    if (initial === 'latest') {
      const chats = await this.repository.listChats({ limit: 1 });
      chatId = chats[0]?.id ?? null;
    } else if (initial !== 'new') {
      chatId = initial.chatId;
    }
    if (!starting()) return;

    const entry = chatId ? await this.readChat(chatId) : null;
    if (!starting()) return;

    // Not there, or deleted while it was read.
    if (!entry || this.show(entry) !== 'shown') {
      this.openNewChat();
      return;
    }
    logger.debug('[ChatStore] Starting with chat:', entry.chat.id);
  }

  /** Tries to open the first chat again after that failed. `status` shows the result. */
  retryInitialization(): void {
    if (this.life.phase === 'error') this.startInitialization();
  }

  /**
   * Closes the store: the repository was replaced, or the provider unmounted. Its runs are
   * stopped and its saves end with it ({@link ChatWriteQueue.close}): what was not saved by
   * now is lost with the chat in memory.
   */
  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.queue.close();
    // What a stopped run still produces is not saved (see write).
    for (const entry of [...this.entries.values()]) entry.run?.end('closed');
  }

  // ── The table of chats ────────────────────────────────────────────────────

  /** The chat when it is in memory and is not being deleted. */
  private openEntry(chatId: string): OpenEntry | null {
    const entry = this.entries.get(chatId);
    return entry?.chat && !entry.deleting ? entry as OpenEntry : null;
  }

  /** Drops chats from memory that nothing needs anymore. */
  private prune(): void {
    for (const [chatId, entry] of this.entries) {
      // An id without a chat says that the chat is gone: it stays.
      if (!entry.chat) continue;
      const inUse = chatId === this.displayedChatId
        || !entry.stored
        || entry.run
        || entry.deleting
        || this.queue.hasUnsaved(chatId);
      if (!inUse) this.entries.delete(chatId);
    }
  }

  /**
   * Saves a chat in memory as it is now: the one place where a chat is handed to the queue,
   * and so the one place that learns that the repository has it.
   */
  private save(entry: OpenEntry): Promise<void> {
    const saved = this.queue.save(copyChat(entry.chat));
    void saved.then(() => { entry.stored = true; }, () => {});
    return saved;
  }

  /** Saves again every chat of this store whose last save failed, from the chats in memory. */
  retrySave(): void {
    for (const chatId of this.queue.failures()) {
      const entry = this.openEntry(chatId);
      if (entry) void this.save(entry);
    }
  }

  /**
   * The chat in memory, or else the chat as the repository has it. `null` when there is none,
   * or when it is being deleted or was deleted. A chat that was read is not in memory yet:
   * {@link show} puts it there.
   */
  private async readChat(chatId: string): Promise<OpenEntry | null> {
    const known = () => {
      const entry = this.entries.get(chatId);
      if (entry?.deleting) return null;
      return entry?.chat ? entry as OpenEntry : undefined;
    };
    const inMemory = known();
    if (inMemory !== undefined) return inMemory;
    // A chat with a write that waits or runs is in memory, or is being deleted: this one has none.
    const chat = await this.repository.loadChat(chatId);
    if (!chat) return null;
    // Deleted or opened by something else while it was read: that one is newer.
    const meanwhile = known();
    return meanwhile !== undefined ? meanwhile : { chat, stored: true, deleting: null, run: null };
  }

  // ── The displayed chat ────────────────────────────────────────────────────

  /**
   * Starts a switch of the displayed chat: the one place where a switch begins. The switch
   * made before it no longer applies.
   */
  private startSwitch(): Switch {
    const started: Switch = { loading: false };
    this.latestSwitch = started;
    // A switch that replaces a load: messages are accepted again.
    this.host.onChange();
    return started;
  }

  /**
   * Puts a chat on screen: the one place where the displayed chat changes, and the one place
   * that decides whether it may. Called with the result of an `await`, it checks in the same
   * step that the switch `by` is still the latest, and that the chat was not deleted
   * meanwhile. A chat that was just read enters memory here.
   */
  private show(entry: OpenEntry, by?: Switch): 'shown' | 'superseded' | 'gone' {
    if (by && this.latestSwitch !== by) return 'superseded';
    const chatId = entry.chat.id;
    const known = this.entries.get(chatId);
    if (known?.deleting) return 'gone';
    // Opened by something else while it was read: that one is newer.
    if (!known?.chat) this.entries.set(chatId, entry);
    this.setLife({ phase: 'ready', displayedId: chatId });
    this.prune();
    return 'shown';
  }

  /**
   * Makes a new, empty chat and shows it, unless `by` is a switch that no longer applies.
   * Nothing is written: the repository gets the chat with its first message. The displayed
   * chat is used again when it is blank and the options match.
   */
  private openNewChat(options?: CreateChatOptions, by?: Switch): string {
    // Not the chat of a run in flight (its message is on the way), nor one being deleted.
    const displayedId = this.displayedChatId;
    const displayed = displayedId ? this.openEntry(displayedId) : null;
    const blank = displayed && !displayed.run ? displayed.chat : null;
    if (
      blank
      && blank.messages.length === 0
      && blank.title === options?.title
      && deepEquals(blank.metadata, options?.metadata)
      && blank.agent === options?.agent
    ) {
      logger.debug('[ChatStore] The displayed chat is blank and has matching options, reusing:', blank.id);
      return blank.id;
    }

    const now = new Date();
    const chat: Chat = {
      id: generateChatId(),
      title: options?.title,
      messages: [],
      createdAt: now,
      updatedAt: now,
      metadata: options?.metadata ? { ...options.metadata } : undefined,
      agent: options?.agent,
    };
    const entry: OpenEntry = { chat, stored: false, deleting: null, run: null };
    // In memory also when it is not shown: the caller has its id.
    this.entries.set(chat.id, entry);
    this.show(entry, by);
    logger.debug('[ChatStore] New chat:', chat.id);
    return chat.id;
  }

  /**
   * Opens a new, empty chat and returns its id. The chat is in memory only.
   */
  async createNewChat(options?: CreateChatOptions): Promise<string> {
    // A switch from this moment on: a later switch wins. It does not wait for the first chat:
    // the initialization stops when it finds that a chat was opened meanwhile.
    return this.openNewChat(options, this.startSwitch());
  }

  /**
   * Loads an existing chat by ID. Rejects when the chat does not exist or cannot be loaded.
   * Resolves without showing it when another switch was made meanwhile.
   */
  loadChat(chatId: string): Promise<void> {
    // A switch from this moment on: a later switch wins, also one made while this one waits.
    const mine = this.startSwitch();
    // Until it is open or the load failed, a message is rejected: the chat on screen is not
    // the one the user asked for anymore.
    mine.loading = true;
    this.host.onChange();
    return (async () => {
      let entry: OpenEntry | null;
      try {
        // Not after the first chat: the initialization stops when it finds this one open.
        entry = await this.readChat(chatId);
      } finally {
        mine.loading = false;
        this.host.onChange();
      }
      // Another switch was made meanwhile: the chat that was read is not needed.
      if (this.latestSwitch !== mine) return;
      // Not there, or deleted while it was read.
      if (!entry || this.show(entry, mine) === 'gone') {
        throw new Error(`Chat not found: ${chatId}`);
      }
      logger.debug('[ChatStore] Loaded chat:', chatId);
    })();
  }

  // ── Changing chats ────────────────────────────────────────────────────────

  /**
   * Changes an open chat: memory and the screen first, then the repository in the background.
   * Returns the save, or `null` when the chat is not in memory or the store is closed.
   */
  write(chatId: string, change: (chat: Chat) => Chat): Promise<void> | null {
    if (this.isClosed) return null;
    const entry = this.entries.get(chatId);
    if (!entry?.chat) return null;
    const open = entry as OpenEntry;

    const changed: Chat = { ...change(open.chat), updatedAt: new Date() };
    open.chat = changed;
    // A chat being deleted keeps the change in memory only. It is saved when the delete fails.
    if (open.deleting) return Promise.resolve();
    if (this.displayedChatId === chatId) this.host.onChange();
    // A new chat goes to the repository with its first message. One that is empty again is
    // still saved when a save of it is on the way: that save would leave the messages there.
    // A save of it that failed is dropped: the repository never had the chat.
    if (!open.stored && changed.messages.length === 0 && this.queue.forget(chatId)) return Promise.resolve();
    return this.save(open);
  }

  /**
   * Deletes a chat by ID. The chat leaves the screen at once; when it was displayed, a new
   * chat is displayed in its place. Rejects when the repository fails: the chat then exists
   * again as it was, with everything that was added to it meanwhile. It is listed and can
   * be loaded again; the screen stays as it is.
   */
  deleteChat(chatId: string): Promise<void> {
    const entry = this.entries.get(chatId);
    // A chat is deleted once: a second call gets the result of the first.
    if (entry?.deleting) return entry.deleting;

    const wasDisplayed = this.displayedChatId === chatId;
    const run = entry?.run ?? null;

    // Unless its first save is on the way: the delete then runs after it.
    if (entry?.chat && !entry.stored && this.queue.forget(chatId)) {
      // The repository does not have it: there is nothing to wait for.
      const gone = Promise.resolve();
      entry.chat = null;
      entry.deleting = gone;
      if (wasDisplayed) this.openNewChat();
      if (run) {
        logger.debug('[ChatStore] The chat of the run in flight is deleted, stopping the run');
        run.end('closed');
      }
      return gone;
    }

    if (!entry?.chat) {
      // Not in memory: there is nothing to keep for the case that the delete fails. It counts
      // as deleted from now on, so it cannot be opened meanwhile.
      const gone: ChatEntry = { chat: null, stored: true, deleting: null, run: null };
      const deleted: Promise<void> = this.queue.delete(chatId).catch((error: unknown) => {
        if (this.entries.get(chatId) === gone) this.entries.delete(chatId);
        throw error;
      });
      gone.deleting = deleted;
      this.entries.set(chatId, gone);
      return deleted;
    }

    const open = entry as OpenEntry;
    const done: Promise<void> = this.queue.delete(chatId).then(
      () => {
        entry.chat = null;
        logger.debug('[ChatStore] Deleted chat:', chatId);
      },
      (error: unknown) => {
        // The chat still exists, with what was added to it meanwhile. It is not put back on
        // screen: the user opens it again from the list.
        open.deleting = null;
        void this.save(open);
        this.prune();
        throw error;
      },
    );
    open.deleting = done;
    // A new chat takes its place at once. A chat the user is opening still comes after it.
    if (wasDisplayed) this.openNewChat();
    // After the chat is marked: what the stopped run still produces stays in memory.
    if (run) {
      logger.debug('[ChatStore] The chat of the run in flight is deleted, stopping the run');
      run.end('closed');
    }
    return done;
  }

  /**
   * Lists all available chats. Does not wait for saves in progress: a chat with a save that
   * is waiting, running or failed is listed as it is in memory. A chat being deleted is left out.
   */
  async listChats(): Promise<Array<Omit<Chat, 'messages'>>> {
    // Not after the writes in progress: a save that never finishes would keep the list away.
    // The chats with a write that is waiting, running or failed are taken from memory instead.
    // Also the chats whose write finishes while the repository answers: the list may have
    // been made before it.
    const unsavedBefore = new Set([...this.entries.keys()].filter(chatId => this.queue.hasUnsaved(chatId)));
    const listed = await this.repository.listChats();

    const fromMemory = (chatId: string) => {
      const entry = this.openEntry(chatId);
      const unsaved = unsavedBefore.has(chatId) || this.queue.hasUnsaved(chatId);
      return entry && unsaved ? entry.chat : undefined;
    };
    const newestFirst = isNewestFirst(listed);
    const chats = listed
      .filter(item => !this.entries.get(item.id)?.deleting)
      .map((item) => {
        const chat = fromMemory(item.id);
        return chat
          ? { ...item, title: chat.title, updatedAt: chat.updatedAt, metadata: chat.metadata, agent: chat.agent }
          : item;
      });
    // A chat whose first save has not finished is not in the repository's list yet.
    for (const chatId of this.entries.keys()) {
      const chat = fromMemory(chatId);
      if (!chat || chat.messages.length === 0 || chats.some(item => item.id === chatId)) continue;
      const { messages: _messages, ...summary } = chat;
      chats.unshift(summary);
    }
    if (newestFirst) {
      chats.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    }
    return chats;
  }

  /**
   * A copy of an open chat: the displayed one, or the chat of a run. `null` when the chat is
   * not in memory. Metadata is frozen to prevent accidental mutation.
   */
  getChat(chatId: string): Chat | null {
    const inMemory = this.entries.get(chatId)?.chat;
    if (!inMemory) return null;
    const chat = copyChat(inMemory);
    if (chat.metadata) {
      chat.metadata = Object.freeze({ ...chat.metadata });
    }
    return chat;
  }

  /**
   * Updates the metadata of the displayed chat. Rejects when no chat is open or the save
   * fails. The metadata of a chat without messages is kept in memory until its first message.
   */
  async updateMetadata(metadata: ChatMetadata, overwrite = false): Promise<void> {
    const chatId = this.displayedChatId;
    if (!chatId) {
      throw new Error('No chat is open');
    }
    await this.write(chatId, chat => ({
      ...chat,
      metadata: overwrite ? { ...metadata } : { ...chat.metadata, ...metadata },
    }));
  }

  // ── Runs ──────────────────────────────────────────────────────────────────

  /**
   * Gives a run its chat: the displayed chat, or `newChatId` for a chat that `createNewChat`
   * just returned, which is then displayed. Returns the chat as it is now, or `null` when no
   * chat is open, another chat is being opened in place of the displayed one, or that chat
   * is gone. From here until {@link detachRun} the chat stays in
   * memory, and `run` is stopped when the chat is deleted or the store is closed.
   */
  attachRun(run: ChatRunHandle, newChatId?: string): Chat | null {
    if (this.isClosed || this.life.phase !== 'ready') return null;
    // The displayed chat is being replaced by one the user asked for: the message is not
    // for the chat that is still on screen. A new chat of its own is not affected.
    if (!newChatId && this.latestSwitch.loading) return null;
    // A chat that was created and is gone again is not replaced by the displayed one: the
    // caller asked for a new chat.
    const entry = this.openEntry(newChatId ?? this.life.displayedId);
    if (!entry) return null;
    entry.run = run;
    if (entry.chat.id !== this.life.displayedId) {
      this.show(entry, this.startSwitch());
    } else {
      this.prune();
    }
    return entry.chat;
  }

  /** The run has ended. */
  detachRun(run: ChatRunHandle): void {
    for (const entry of this.entries.values()) {
      if (entry.run === run) entry.run = null;
    }
    this.prune();
  }
}
