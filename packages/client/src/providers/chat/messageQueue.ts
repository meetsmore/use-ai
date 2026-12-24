import { markMessageNotAdded } from '../../utils/sendErrors';
import type { FileAttachment } from '../../fileUpload/types';
import type { UseAIForwardedProps } from '../../types';
import type { CreateChatOptions, ChatMetadata } from '../chatRepository/types';

/**
 * Options for programmatically sending a message via sendMessage().
 */
export interface SendMessageOptions {
  /** Start a new chat before sending. Default: false (continue existing chat) */
  newChat?: boolean;
  /** File attachments to include with the message */
  attachments?: File[];
  /** Open the chat panel after sending. Default: true */
  openChat?: boolean;
  /** Metadata to set on the new chat (only used when newChat: true) */
  metadata?: ChatMetadata;
  /** Agent to bind the new chat to (only used when newChat: true). Every message in that chat goes to it. */
  agent?: string;
  /**
   * Forwarded props for observability and configuration (e.g., telemetryMetadata, mcpHeaders).
   * This is merged with provider-level forwardedProps (message-level takes precedence).
   */
  forwardedProps?: UseAIForwardedProps;
  /**
   * Text sent to the AI before `message`, but not shown in the built-in chat UI.
   * It is saved with the message, so the AI sees it again on every later turn of the chat.
   */
  hiddenText?: string;
}

export interface MessageQueueHost {
  /**
   * The function that actually sends a message (`RepositoryScope.send`).
   * `newChatId` is the chat that `newChat: true` just created.
   */
  sendFn: (message: string, attachments?: FileAttachment[], forwardedProps?: UseAIForwardedProps, hiddenText?: string, newChatId?: string) => Promise<void>;
  /** Creates a new chat */
  createNewChat: (options?: CreateChatOptions) => Promise<string>;
  /** Callback to open/close the chat panel */
  setOpen: (open: boolean) => void;
  /** Whether the client is connected */
  connected: () => boolean;
  /** Resolves when no run is in flight: at once when there is none. */
  idle: () => Promise<void>;
  /**
   * Whether the chats this queue sends to are closed (their repository was replaced). A
   * message that is queued then goes to no chat.
   */
  closed: () => boolean;
}

interface QueuedMessage {
  message: string;
  options?: SendMessageOptions;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/**
 * The programmatic messages (`chat.sendMessage()`) that wait to go out, one at a time.
 *
 * Handles:
 * - Message queuing (one at a time)
 * - Waiting for the run in flight to end between messages
 * - Creating new chats before sending
 * - Opening the chat panel after sending
 * - Converting File[] to FileAttachment[]
 */
export class MessageQueue {
  private readonly pending: QueuedMessage[] = [];
  private processing = false;

  constructor(private readonly host: MessageQueueHost) {}

  private async sendQueuedMessage(message: string, options?: SendMessageOptions): Promise<void> {
    const { newChat = false, attachments = [], openChat = true, metadata, agent, forwardedProps, hiddenText } = options ?? {};
    // A new chat is opened when its message can go out, not before: opening it displays it,
    // and a run in flight would lose its place on screen, and its approvals, to a chat that
    // stays empty until that run ends. The user did not switch; the page sent a message.
    if (newChat) await this.host.idle();
    // The message was written for the chats that were open when it was queued. It does not
    // go to a chat of the next repository: no chat is created for it here, and sendFn
    // checks from then on.
    if (this.host.closed()) throw markMessageNotAdded(new Error('The chat was closed'));

    // The send below goes to the chat by its id, whatever is displayed by then.
    // A chat that cannot be created leaves the message out of every chat.
    const newChatId = newChat
      ? await this.host.createNewChat({ metadata, agent }).catch((error: unknown) => { throw markMessageNotAdded(error); })
      : undefined;

    // Convert File[] to FileAttachment[]
    const fileAttachments: FileAttachment[] = await Promise.all(
      attachments.map(async (file) => {
        let preview: string | undefined;
        if (file.type.startsWith('image/')) {
          preview = await new Promise<string | undefined>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
            reader.onerror = () => resolve(undefined);
            reader.readAsDataURL(file);
          });
        }
        return {
          id: crypto.randomUUID(),
          file,
          preview,
        };
      })
    );

    await this.host.sendFn(message, fileAttachments.length > 0 ? fileAttachments : undefined, forwardedProps, hiddenText, newChatId);

    if (openChat) this.host.setOpen(true);
  }

  // Each queued message settles its own caller's promise, so one failing send
  // neither blocks nor discards the messages queued behind it.
  private async process(): Promise<void> {
    if (this.processing) return;

    this.processing = true;
    try {
      while (this.pending.length > 0) {
        const entry = this.pending.shift()!;
        try {
          await this.sendQueuedMessage(entry.message, entry.options);
        } catch (error) {
          entry.reject(error);
          continue;
        }
        entry.resolve();
        // The run of this message ends before the next one is looked at.
        await this.host.idle();
      }
    } finally {
      this.processing = false;
    }
  }

  /**
   * Programmatically send a message to the chat.
   * Messages are queued and processed one at a time.
   * Rejects on failure (e.g., not connected).
   *
   * Resolves when the message went to the server. A message waits for the run in flight to
   * end. Do not await this in a client tool: the tool is part of that run, and the run cannot
   * end before the tool returns. Call it without `await` there; the message goes out after
   * the run.
   */
  sendMessage = (message: string, options?: SendMessageOptions): Promise<void> => {
    if (!this.host.connected()) {
      return Promise.reject(markMessageNotAdded(new Error('Not connected to UseAI server')));
    }
    return new Promise<void>((resolve, reject) => {
      this.pending.push({ message, options, resolve, reject });
      void this.process();
    });
  };
}
