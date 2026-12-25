import React, { createContext, useContext } from 'react';
import { UseAIChatPanel } from './UseAIChatPanel';
import { UseAIFloatingChatWrapper, CloseButton } from './UseAIFloatingChatWrapper';
import type { SubmitMode } from '../utils/keyboard';
import type { PersistedMessage } from '../providers/chatRepository/types';
import type { AgentInfo, FeedbackValue, ToolAnnotations, EnabledFeatures } from '../types';
import type { FileUploadConfig, FileAttachment, FileProcessingState } from '../fileUpload/types';
import type { TransformFiles } from '../fileUpload/processAttachments';
import type { SavedCommand } from '../commands/types';
import type { Chat } from '../providers/chatRepository/types';
import type { ChatSaveStatus } from '../providers/chat/chatWriteQueue';
import type { ChatStatus } from '../providers/chat/chatStore';
import type { UseAIChatComponentOverrides } from './chatSlots';
import type { ChatStreamingPart, ExecutingToolDisplay } from '../providers/chat/runStream';
import type { ModifiedToolArgs } from '../providers/chat/runToolCalls';

/**
 * Internal context value for chat UI state.
 * This is populated by UseAIProvider and consumed by UseAIChat.
 */
export interface ChatUIContextValue {
  /**
   * A number that changes each time the chat repository is replaced.
   * A component that keeps something of the chats itself (a list it fetched, a draft) can
   * use it as its `key` to start again when the repository changes. The built-in chat does.
   */
  scopeKey?: number;
  /** Whether connected to the server */
  connected: boolean;
  /** Whether the AI is processing */
  loading: boolean;
  /** Whether the AI is processing a run that belongs to the displayed chat */
  loadingInCurrentChat: boolean;
  /** Send a message with optional file attachments */
  sendMessage: (message: string, attachments?: FileAttachment[]) => Promise<void>;
  /**
   * Stops the run in flight, if any. What it had answered is saved with a notice.
   */
  stopRun: () => void;
  /** Current messages in the conversation */
  messages: PersistedMessage[];
  /**
   * Id the streaming answer will be persisted under, or null when no run is
   * streaming into the displayed chat. Passing it to the panel lets the
   * streaming bubble and the persisted one be the same element.
   */
  streamingMessageId: string | null;
  /** The in-flight answer split into ordered parts; empty between runs. */
  streamingParts: ChatStreamingPart[];
  /** Aggregated suggestions from all useAI hooks */
  suggestions: string[];
  /** File upload configuration */
  fileUploadConfig: FileUploadConfig | undefined;
  /** Chat history management */
  history: {
    /** The current chat ID */
    currentId: string | null;
    /** Creates a new chat and switches to it */
    create: () => Promise<string | void>;
    /** Loads an existing chat by ID */
    load: (chatId: string) => Promise<void>;
    /** Deletes a chat by ID */
    delete: (chatId: string) => Promise<void>;
    /** Lists all available chats */
    list: () => Promise<Array<Omit<Chat, 'messages'>>>;
    /** Gets the current chat (with frozen metadata) */
    get: () => Promise<Chat | null>;
  };
  /** Saving the chat in the chat repository */
  save?: {
    /** Whether the chat is saved. `'error'` after a failed save; the messages stay on screen. */
    status: ChatSaveStatus;
    /** Saves the chat again after a failed save */
    retry: () => void;
  };
  /** Opening the first chat from the chat repository */
  init?: {
    /** `'error'` when the chat could not be loaded or created. */
    status: ChatStatus;
    /**
     * Whether a message can be sent now: a chat is open and no other chat is being opened.
     * A message sent otherwise is rejected (`isMessageNotAdded`).
     */
    acceptsMessages?: boolean;
    /** Tries again after a failure */
    retry: () => void;
  };
  /** Agent selection */
  agents: {
    /** List of available agents from the server */
    available: AgentInfo[];
    /** The default agent ID from the server */
    default: string | null;
    /** The currently selected agent ID (null means use server default) */
    selected: string | null;
    /** Sets the agent to use for requests */
    set: (agentId: string | null) => void;
  };
  /** Command management */
  commands: {
    /** List of saved slash commands */
    list: SavedCommand[];
    /** Saves a new command */
    save: (name: string, text: string) => Promise<string>;
    /** Renames an existing command */
    rename: (id: string, newName: string) => Promise<void>;
    /** Deletes a command by ID */
    delete: (id: string) => Promise<void>;
  };
  /**
   * Opt-out toggles for optional chat UI features. Each feature defaults to
   * enabled when omitted.
   */
  enabledFeatures?: EnabledFeatures;
  /** File processing state for send-time transformations (e.g., OCR) */
  fileProcessing: FileProcessingState | null;
  /** Runs a file transformer, with the results kept while the chat repository is in use. */
  transformFiles?: TransformFiles;
  /** UI state for floating chat */
  ui: {
    /** Whether the floating chat is open */
    isOpen: boolean;
    /** Set the chat open state */
    setOpen: (open: boolean) => void;
  };
  /** Tool execution and approval state */
  tools: {
    /** Currently executing tool info for status display */
    executing: ExecutingToolDisplay | null;
    /** Pending tool approval */
    pending: {
      /** All tools awaiting approval */
      tools: Array<{
        toolCallId: string;
        toolCallName: string;
        toolCallArgs: Record<string, unknown>;
        annotations?: ToolAnnotations;
        message?: string;
        metadata?: Record<string, unknown>;
        acceptsModifiedArgs?: boolean;
      }>;
      /** Approve all pending tool calls */
      approveAll: () => void;
      /** Approve all pending tool calls, running the keyed ones with edited arguments */
      approveWithArgs?: (modifiedArgs: ModifiedToolArgs) => Promise<void>;
      /** Reject all pending tool calls with optional reason */
      rejectAll: (reason?: string) => void;
    };
  };
  /** Feedback functionality */
  feedback?: {
    /** Whether feedback is enabled (requires Langfuse on server) */
    enabled: boolean;
    /** Submit feedback for a message */
    submit: (messageId: string, traceId: string, feedback: FeedbackValue) => void;
  };
  /**
   * How the chat textarea should treat the Enter key.
   *
   * - `'enter'` (default): Enter submits, Shift+Enter inserts a newline.
   * - `'mod-enter'`: Enter inserts a newline. Cmd/Ctrl+Enter submits.
   *
   * Recommended to set to `'mod-enter'` on mobile, where soft keyboards lack
   * modifier keys and the user is expected to tap the send button.
   *
   * @default 'enter'
   */
  submitMode?: SubmitMode;
  /** Provider-level component overrides for the built-in chat UI. */
  components?: UseAIChatComponentOverrides;
}

/**
 * Internal context for chat UI state.
 * @internal
 */
export const __UseAIChatContext = createContext<ChatUIContextValue | null>(null);

/**
 * Hook to access chat UI context.
 * @internal
 */
function useChatUIContext(): ChatUIContextValue {
  const context = useContext(__UseAIChatContext);
  if (!context) {
    throw new Error(
      'UseAIChat must be used within a UseAIProvider. ' +
      'Make sure UseAIChat is a descendant of UseAIProvider.'
    );
  }
  return context;
}

/**
 * Props for UseAIChat component.
 */
export interface UseAIChatProps {
  /**
   * When true, renders as a floating panel with backdrop.
   * When false (default), renders inline filling its container.
   */
  floating?: boolean;
  /**
   * How the chat textarea should treat the Enter key. Overrides the value
   * provided on `UseAIProvider` for this instance.
   *
   * - `'enter'` (default): Enter submits, Shift+Enter inserts a newline.
   * - `'mod-enter'`: Enter inserts a newline. Cmd/Ctrl+Enter submits.
   */
  submitMode?: SubmitMode;
  /**
   * Replace individual regions of the built-in chat UI. Instance overrides
   * take precedence over `UseAIProvider.chatComponents`.
   */
  components?: UseAIChatComponentOverrides;
}

/**
 * Standalone chat component that can be placed anywhere within UseAIProvider.
 *
 * Use this when you want to control where the chat UI is rendered,
 * such as embedding it in a sidebar or specific container.
 *
 * @example
 * ```tsx
 * // Embedded in a sidebar
 * <UseAIProvider serverUrl="ws://localhost:8081" renderChat={false}>
 *   <div style={{ display: 'flex', height: '100vh' }}>
 *     <MainContent style={{ flex: 1 }} />
 *     <aside style={{ width: 380 }}>
 *       <UseAIChat />
 *     </aside>
 *   </div>
 * </UseAIProvider>
 *
 * // Floating mode (manually controlled)
 * <UseAIProvider serverUrl="ws://localhost:8081" renderChat={false}>
 *   <App />
 *   <UseAIChat floating />
 * </UseAIProvider>
 * ```
 */
export function UseAIChat({ floating = false, submitMode, components }: UseAIChatProps) {
  const ctx = useChatUIContext();

  const mergedComponents = {
    ...ctx.components,
    ...components,
  };

  const chatPanelProps = {
    submitMode: submitMode ?? ctx.submitMode,
    onSendMessage: ctx.sendMessage,
    messages: ctx.messages,
    loading: ctx.loading,
    loadingInCurrentChat: ctx.loadingInCurrentChat,
    connected: ctx.connected,
    streamingMessageId: ctx.streamingMessageId,
    streamingParts: ctx.streamingParts,
    currentChatId: ctx.history.currentId,
    onNewChat: ctx.history.create,
    onLoadChat: ctx.history.load,
    onDeleteChat: ctx.history.delete,
    onListChats: ctx.history.list,
    onGetChat: ctx.history.get,
    saveStatus: ctx.save?.status,
    onRetrySave: ctx.save?.retry,
    chatStatus: ctx.init?.status,
    chatAcceptsMessages: ctx.init?.acceptsMessages,
    onRetryChatLoad: ctx.init?.retry,
    suggestions: ctx.suggestions,
    availableAgents: ctx.agents.available,
    defaultAgent: ctx.agents.default,
    selectedAgent: ctx.agents.selected,
    onAgentChange: ctx.agents.set,
    fileUploadConfig: ctx.fileUploadConfig,
    fileProcessing: ctx.fileProcessing,
    onTransformFiles: ctx.transformFiles,
    commands: ctx.commands.list,
    onSaveCommand: ctx.commands.save,
    enabledFeatures: ctx.enabledFeatures,
    onRenameCommand: ctx.commands.rename,
    onDeleteCommand: ctx.commands.delete,
    executingTool: ctx.tools.executing,
    feedbackEnabled: ctx.feedback?.enabled,
    onFeedback: ctx.feedback?.submit,
    pendingApprovals: ctx.tools.pending.tools,
    onApproveToolCall: ctx.tools.pending.tools.length > 0 ? ctx.tools.pending.approveAll : undefined,
    onApproveToolCallWithArgs: ctx.tools.pending.tools.length > 0 ? ctx.tools.pending.approveWithArgs : undefined,
    onRejectToolCall: ctx.tools.pending.tools.length > 0 ? ctx.tools.pending.rejectAll : undefined,
    onStop: ctx.stopRun,
    components: mergedComponents,
  };

  if (floating) {
    return (
      <UseAIFloatingChatWrapper
        isOpen={ctx.ui.isOpen}
        onClose={() => ctx.ui.setOpen(false)}
      >
        <UseAIChatPanel
          key={ctx.scopeKey}
          {...chatPanelProps}
          closeButton={<CloseButton onClick={() => ctx.ui.setOpen(false)} />}
        />
      </UseAIFloatingChatWrapper>
    );
  }

  // Keyed by the repository: what the panel keeps itself is of the repository it was written under.
  return <UseAIChatPanel key={ctx.scopeKey} {...chatPanelProps} />;
}
