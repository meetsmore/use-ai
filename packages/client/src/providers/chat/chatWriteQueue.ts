import type { Chat, ChatRepository } from '../chatRepository/types';

/**
 * Whether the open chats are saved in the repository.
 *
 * - `saved`: every write has finished and none failed.
 * - `saving`: a write is waiting or running.
 * - `error`: a write failed and has not been retried successfully. The chat on screen is intact.
 */
export type ChatSaveStatus = 'saved' | 'saving' | 'error';

type Settle = { resolve: () => void; reject: (error: unknown) => void };

type WriteOp =
  | { kind: 'save'; chat: Chat; settles: Settle[] }
  | { kind: 'delete'; settles: Settle[] };

interface ChatWrites {
  /** The writes that wait, in order. */
  ops: WriteOp[];
  /** The write the repository is working on, or `null`. */
  running: WriteOp | null;
  /** Whether the last save failed. The chat in the repository is then older than the one in memory. */
  failed: boolean;
  error: unknown;
}

/** Whether a write of the chat is waiting or running. */
function pending(writes: ChatWrites): boolean {
  return writes.running !== null || writes.ops.length > 0;
}

/** A promise with its settle functions. A rejection nobody waits for is not reported as unhandled. */
function settled(): { promise: Promise<void>; settle: Settle } {
  let settle!: Settle;
  const promise = new Promise<void>((resolve, reject) => { settle = { resolve, reject }; });
  promise.catch(() => {});
  return { promise, settle };
}

/**
 * Runs the writes of one {@link ChatStore} to its repository, so that the writes of one chat
 * never overlap. The queue belongs to the store that made it, and ends with it ({@link close}).
 *
 * `ChatRepository.saveChat` stores the whole chat. Two overlapping saves of one chat can finish
 * in either order, and the older one can win. Here each chat has its own queue and its writes
 * run one at a time, in the order they were made. Writes to different chats run in parallel.
 *
 * This is rule R2 of docs/chat-lifecycle.md.
 *
 * There are two writes:
 * - {@link save}: the whole chat, from the chat in memory. The only write whose failure is
 *   kept ({@link status}, {@link failures}): the next save of the chat is its retry.
 * - {@link delete}.
 */
export class ChatWriteQueue {
  private readonly chats = new Map<string, ChatWrites>();
  private isClosed = false;

  constructor(
    private readonly repository: ChatRepository,
    /** Called whenever {@link status} may have changed. Not after {@link close}. */
    private readonly onChange: () => void,
  ) {}

  /**
   * Ends the queue: its store was closed. The writes that wait are dropped. The one the
   * repository is working on is left to finish, and its result is not looked at. Every
   * promise that was returned for them rejects now, and so does a write made from here on.
   */
  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    const closed = new Error('The chat was closed');
    for (const writes of this.chats.values()) {
      for (const op of [...(writes.running ? [writes.running] : []), ...writes.ops]) {
        for (const settle of op.settles) settle.reject(closed);
      }
    }
    this.chats.clear();
  }

  /**
   * Saves the whole chat. A save that is still waiting is replaced by this one, which contains
   * everything the older one did. A failure is reported through {@link status}; the returned
   * promise also rejects, for a caller that waits for it.
   */
  save(chat: Chat): Promise<void> {
    const { promise, settle } = settled();
    if (this.isClosed) {
      settle.reject(new Error('The chat was closed'));
      return promise;
    }
    const writes = this.writesFor(chat.id);
    // This save contains everything a failed save did not store, so it is the retry.
    writes.failed = false;
    writes.error = null;
    const last = writes.ops[writes.ops.length - 1];
    if (last?.kind === 'save') {
      last.chat = chat;
      last.settles.push(settle);
    } else {
      writes.ops.push({ kind: 'save', chat, settles: [settle] });
    }
    this.run(chat.id, writes);
    return promise;
  }

  /**
   * Deletes a chat, after the writes already made to it. Rejects when the repository fails.
   * A save made after this call runs after the delete and stores the chat again: the caller
   * makes none until the delete has failed.
   */
  delete(chatId: string): Promise<void> {
    const { promise, settle } = settled();
    if (this.isClosed) {
      settle.reject(new Error('The chat was closed'));
      return promise;
    }
    const writes = this.writesFor(chatId);
    const last = writes.ops[writes.ops.length - 1];
    if (last?.kind === 'delete') {
      last.settles.push(settle);
    } else {
      writes.ops.push({ kind: 'delete', settles: [settle] });
    }
    this.run(chatId, writes);
    return promise;
  }

  /** The ids of the chats whose last save failed. */
  failures(): string[] {
    return [...this.chats].filter(([, writes]) => writes.failed).map(([chatId]) => chatId);
  }

  /**
   * Forgets the failed save of a chat that is given up. Returns false, and does nothing, when
   * a write of the chat is waiting or running.
   */
  forget(chatId: string): boolean {
    const writes = this.chats.get(chatId);
    if (!writes) return true;
    if (pending(writes)) return false;
    this.chats.delete(chatId);
    this.onChange();
    return true;
  }

  /** Whether the chat has a write that is waiting or running, or a save that failed. */
  hasUnsaved(chatId: string): boolean {
    const writes = this.chats.get(chatId);
    return !!writes && (writes.failed || pending(writes));
  }

  get status(): ChatSaveStatus {
    let saving = false;
    for (const writes of this.chats.values()) {
      if (writes.failed) return 'error';
      if (pending(writes)) saving = true;
    }
    return saving ? 'saving' : 'saved';
  }

  /** The error of a failed save, or `null` when {@link status} is not `error`. */
  get error(): unknown {
    for (const writes of this.chats.values()) {
      if (writes.failed) return writes.error;
    }
    return null;
  }

  private writesFor(chatId: string): ChatWrites {
    let writes = this.chats.get(chatId);
    if (!writes) {
      writes = { ops: [], running: null, failed: false, error: null };
      this.chats.set(chatId, writes);
    }
    return writes;
  }

  private run(chatId: string, writes: ChatWrites): void {
    const idle = !writes.running;
    // Before the change is told: the status is `saving` from here.
    if (idle) writes.running = writes.ops.shift()!;
    this.onChange();
    if (idle) void this.drain(chatId, writes);
  }

  private async drain(chatId: string, writes: ChatWrites): Promise<void> {
    for (let op = writes.running; op; op = writes.running = writes.ops.shift() ?? null) {
      let failure: { error: unknown } | null = null;
      try {
        if (op.kind === 'save') {
          await this.repository.saveChat(op.chat);
        } else {
          await this.repository.deleteChat(chatId);
        }
      } catch (error) {
        failure = { error };
      }
      // Closed meanwhile: nobody waits for this write anymore.
      if (this.isClosed) return;

      if (!failure) {
        // A deleted chat is gone, and with it what a failed save did not store.
        if (op.kind === 'delete') {
          writes.failed = false;
          writes.error = null;
        }
        for (const settle of op.settles) settle.resolve();
      } else {
        if (op.kind === 'save') {
          console.error(`[use-ai] Failed to save chat ${chatId}:`, failure.error);
          // Unless a newer save is already waiting: it is the retry.
          if (!writes.ops.some(waiting => waiting.kind === 'save')) {
            writes.failed = true;
            writes.error = failure.error;
          }
        }
        for (const settle of op.settles) settle.reject(failure.error);
      }
      if (writes.ops.length > 0) this.onChange();
    }
    if (!writes.failed) this.chats.delete(chatId);
    this.onChange();
  }
}
