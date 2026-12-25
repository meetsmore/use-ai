import type { Chat, MessageDisplayMode, PersistedMessage, PersistedMessageContent } from '../chatRepository/types';
import { generateMessageId } from '../chatRepository/types';
import type { ChatRunHandle, ChatStore } from './chatStore';
import type { FileProcessingState } from '../../fileUpload/types';
import type { UseAIClient } from '../../client';
import type { UseAIStrings } from '../../theme';
import { RunToolCalls, type PageTools } from './runToolCalls';
import { RunStream } from './runStream';
import type { Message, MultimodalContent, ReasoningPart } from '../../types';
import { getDisplayTextFromContent } from '../../utils/messageContent';
import { transformMessagesToClientFormat } from '../../utils/messageConversion';
import { logger } from '../../utils/logger';

const CHAT_TITLE_MAX_LENGTH = 50;

/** Generates a chat title from a message, truncating if necessary. */
function generateChatTitle(message: string): string {
  return message.length > CHAT_TITLE_MAX_LENGTH
    ? message.substring(0, CHAT_TITLE_MAX_LENGTH) + '...'
    : message;
}

/** The title of a chat without one: the text of the first user message. */
function titleFor(chat: Chat, messages: PersistedMessage[]): string | undefined {
  if (chat.title) return chat.title;
  const firstUserMessage = messages.find(message => message.role === 'user');
  const text = firstUserMessage ? getDisplayTextFromContent(firstUserMessage.content) : '';
  return text ? generateChatTitle(text) : chat.title;
}

/**
 * Why a run ended:
 * - `finished`: it is over on its own account. The server finished it, it failed, or its
 *   connection was lost. Whoever ends it wrote what its chat gets before.
 * - `aborted`: the user stopped it.
 * - `closed`: it lost its chat. The chat was deleted, or its repository was replaced.
 */
export type RunEndReason = 'finished' | 'aborted' | 'closed';

export interface ChatRunHost {
  /**
   * The run ends. The one place where the host decides by `reason` what the chat gets and
   * whether the server is told, and then clears everything that was kept for the run. What
   * the host saves in the run during this call is kept: for `closed`, in case the chat comes
   * back. The run's signal is aborted by then.
   */
  onEnd(run: ChatRun, reason: RunEndReason): void;
  /** The connection the run's tool results and approval answers go out on. */
  client(): UseAIClient | null;
  /** The tools of the page, which the run's tool calls call. */
  tools: PageTools;
  /** UI strings, as they are now. */
  strings(): UseAIStrings;
  /** Something the run shows on the page has changed. */
  onChange(): void;
}

/** What an event from the server says about the run it belongs to. */
interface RunEvent {
  type: string;
  runId?: string;
}

/**
 * One run: from the moment a message is accepted for a chat until its answer is saved or it
 * fails. The object is the run's identity: a later run of the same chat is another object.
 *
 * A run belongs to two things, and ends when either does:
 * - its chat ({@link ChatStore}). When the chat is deleted or its repository is replaced the
 *   run ends as `closed`: nothing more is sent for it.
 * - the connection it is sent on. A lost connection ends it.
 * The user can also stop it: it ends as `aborted`, at once like a run that lost its chat.
 *
 * It keeps what belongs to it: its history, whether its message is in the chat, the id it
 * has on the server, and the steps it finished. Async work that belongs to a run keeps the
 * object and asks {@link endReason} after every `await`.
 *
 * The rules this keeps are in docs/chat-lifecycle.md (U2, U5, U6, U8).
 *
 * It ends in one place, {@link end}, with the reason, and never waits for the server to do so.
 */
export class ChatRun implements ChatRunHandle {
  /** Whether the run's user message is in the chat. */
  messageAdded = false;
  private chat: Chat | null = null;
  private runId: string | null = null;
  /** The steps the run has finished: assistant messages with tool calls, and their results. */
  private readonly steps: PersistedMessage[] = [];
  /** How many of {@link steps} are in the chat already. */
  private stepsSaved = 0;
  private processing: FileProcessingState | null = null;
  private reason: RunEndReason | null = null;
  /** Whether the run still takes what it produced: until its host has heard of its end. */
  private takesWrites = true;
  private readonly controller = new AbortController();
  /**
   * Aborted when the run ends, however it ends. What the run starts outside this object (a
   * tool it calls, an approval it asks for, progress it reports) is given this signal, and
   * is over when it is aborted.
   */
  readonly signal = this.controller.signal;
  /**
   * The run's client tool calls and the approvals that wait for the user. They are over
   * when {@link signal} is aborted.
   */
  readonly toolCalls: RunToolCalls;
  /** What the run streamed, as the page shows it while the run is in flight. */
  readonly stream: RunStream;

  private constructor(
    private readonly store: ChatStore,
    private readonly host: ChatRunHost,
  ) {
    this.toolCalls = new RunToolCalls({
      client: () => host.client(),
      tools: host.tools,
      signal: this.signal,
      onChange: () => host.onChange(),
    });
    this.stream = new RunStream({
      toolCalls: this.toolCalls,
      strings: () => host.strings(),
      onChange: () => host.onChange(),
    });
  }

  /**
   * Starts a run in the displayed chat of `store`, or in `newChatId` (a chat that
   * `createNewChat` just returned). Returns `null` when no chat is open, or that chat is gone.
   */
  static begin(store: ChatStore, host: ChatRunHost, newChatId?: string): ChatRun | null {
    const run = new ChatRun(store, host);
    run.chat = store.attachRun(run, newChatId);
    if (!run.chat) return null;
    run.history = transformMessagesToClientFormat(run.chat.messages, message => store.sentContent.get(message));
    logger.debug('[ChatRun] Run started in chat:', run.chat.id);
    return run;
  }

  /** The chat's messages before this run's message, as they go to the model. */
  history: Message[] = [];

  /** The chat the run belongs to. Its message and its answer are saved there. */
  get chatId(): string {
    return this.chat!.id;
  }

  get ended(): boolean {
    return this.reason !== null;
  }

  /** Whether the run was sent to the server. */
  get sent(): boolean {
    return this.runId !== null;
  }

  /**
   * Why the run ended, or `null` while it goes on. The one question to ask after an `await`:
   * work for a run that ended must stop.
   */
  get endReason(): RunEndReason | null {
    return this.reason;
  }

  /**
   * What the page shows of the files the run is processing before it goes out, or `null`.
   * It is the run's: a run that ended shows none, and changes none of a later run.
   */
  get fileProcessing(): FileProcessingState | null {
    return this.ended ? null : this.processing;
  }

  setFileProcessing(state: FileProcessingState | null): void {
    this.processing = state;
  }

  /** The run goes to the server now, as `runId`. */
  markSent(runId: string): void {
    this.runId = runId;
  }

  /**
   * Whether an event from the server is about this run: it names it. Nothing is before the
   * run was sent, or after it ended.
   */
  accepts(event: RunEvent): boolean {
    return !this.ended && this.runId !== null && event.runId === this.runId;
  }

  /**
   * Adds the run's user message to its chat and saves it in the background.
   * `sentContent` is the content as it goes to the model, when it holds more than `content`
   * can (an attachment embedded in the message is saved by name only). It is kept in memory
   * for the history of the chat's later runs.
   */
  addUserMessage(content: PersistedMessageContent, sentContent?: MultimodalContent[]): void {
    const message: PersistedMessage = {
      id: generateMessageId(),
      role: 'user',
      content,
      createdAt: new Date(),
    };
    if (sentContent) this.store.sentContent.set(message, sentContent);
    const saved = this.write((chat) => {
      // The display variant, so the title does not include transformed_file text.
      const text = chat.title ? '' : getDisplayTextFromContent(content);
      return {
        ...chat,
        title: text ? generateChatTitle(text) : chat.title,
        messages: [...chat.messages, message],
      };
    });
    if (saved) {
      this.messageAdded = true;
    } else {
      console.error('[ChatRun] Chat is not open:', this.chatId);
    }
  }

  /** The run finished steps: assistant messages with tool calls, and their results. */
  addSteps(steps: PersistedMessage[]): void {
    if (this.takesWrites) this.steps.push(...steps);
  }

  /**
   * Adds what the run produced to its chat: the steps it finished that are not in the chat
   * yet, then `finalMessage` when there is one. The one place where a run writes what it
   * produced. After the run ended, or when its chat is gone, nothing is saved.
   */
  save(finalMessage: PersistedMessage | null): void {
    if (!this.takesWrites) {
      console.warn('[ChatRun] The run has ended, cannot save AI response');
      return;
    }
    const steps = this.steps.slice(this.stepsSaved);
    if (steps.length === 0 && !finalMessage) return;
    const saved = this.write((chat) => {
      // Assistant messages with tool calls, and tool result messages, go before the final message.
      const messages = [...chat.messages, ...steps, ...(finalMessage ? [finalMessage] : [])];
      return { ...chat, title: titleFor(chat, messages), messages };
    });
    if (saved) {
      this.stepsSaved += steps.length;
    } else {
      // The chat was deleted while the run was in flight, or its repository was replaced.
      logger.debug('[ChatRun] The chat of the run is gone, not saving its response:', this.chatId);
    }
  }

  /** Saves an AI response in the run's chat, after the steps the run finished ({@link save}). */
  saveResponse(
    content: string,
    displayMode?: MessageDisplayMode,
    traceId?: string,
    reasoningParts?: ReasoningPart[],
    messageId?: string,
  ): void {
    this.save({
      id: messageId ?? generateMessageId(),
      role: 'assistant',
      content,
      createdAt: new Date(),
      displayMode,
      traceId,
      ...(reasoningParts && reasoningParts.length > 0 ? { reasoningParts } : {}),
    });
  }

  /** Saves the steps the run finished, without a final message. */
  saveSteps(): void {
    this.save(null);
  }

  /** Changes the run's chat. Returns false when the chat is gone. */
  private write(change: (chat: Chat) => Chat): boolean {
    return this.store.write(this.chatId, change) !== null;
  }

  /**
   * Ends the run: the one place where a run ends, and the one way to end it, sent or not.
   * - `finished`: by whoever saw it finish, fail or lose its connection.
   * - `aborted`: by the user's stop. The host saves what the run had answered.
   * - `closed`: by the store, when the chat was deleted or its repository was replaced.
   * For the last two the host tells the server, and nothing the server still sends for the
   * run is taken.
   */
  end(reason: RunEndReason): void {
    if (this.reason !== null) return;
    this.reason = reason;
    if (reason !== 'finished') logger.debug(`[ChatRun] The run ends early (${reason}):`, this.chatId);
    this.controller.abort();
    this.host.onEnd(this, reason);
    this.takesWrites = false;
    this.store.detachRun(this);
  }
}
