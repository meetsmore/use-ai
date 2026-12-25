import React, { createContext, useContext, useState, ReactNode, useCallback, useRef, useMemo } from 'react';
import type { UseAIConfig, AgentInfo, FeedbackValue, UseAIForwardedProps, EnabledFeatures } from '../types';
import { UseAIFloatingButton } from '../components/UseAIFloatingButton';
import { UseAIChatPanel } from '../components/UseAIChatPanel';
import { UseAIFloatingChatWrapper, CloseButton } from '../components/UseAIFloatingChatWrapper';
import { __UseAIChatContext, type ChatUIContextValue } from '../components/UseAIChat';
import type { UseAIClient } from '../client';
import type { ToolsDefinition } from '../defineTool';
import type { ChatRepository, Chat, ChatMetadata, CreateChatOptions, PersistedMessage } from './chatRepository/types';
import { LocalStorageChatRepository } from './chatRepository/LocalStorageChatRepository';
import type { FileUploadConfig } from '../fileUpload/types';
import { EmbedFileUploadBackend } from '../fileUpload/EmbedFileUploadBackend';
import type { CommandRepository, SavedCommand } from '../commands/types';
import { useRepositoryScope } from '../hooks/useRepositoryScope';
import { useConnection } from '../hooks/useConnection';
import type { Connection, ConnectionHost } from './connection/connection';
import type { ChatStatus, InitialChat } from './chat/chatStore';
import type { RepositoryScopeHost } from './chat/repositoryScope';
import type { ChatSaveStatus } from './chat/chatWriteQueue';
import { useAgentSelection } from '../hooks/useAgentSelection';
import { useCommandManagement } from '../hooks/useCommandManagement';
import { useToolRegistry, type RegisterToolsOptions } from '../hooks/useToolRegistry';
import type { SubmitMode } from '../utils/keyboard';
import { usePromptState } from '../hooks/usePromptState';
import { NO_PARTS, type ChatStreamingPart } from './chat/runStream';
import type { SendMessageOptions } from './chat/messageQueue';
import { ThemeContext, StringsContext, defaultTheme, defaultStrings } from '../theme';
import type { UseAITheme, UseAIStrings } from '../theme';
import type { UseAIChatComponentOverrides } from '../components/chatSlots';
import { ChatRenderersContext, type UseAIChatRenderers } from '../components/chatRenderers';
import { setDebugLogging } from '../utils/logger';

/** Logged once for a provider: a tool that sends without awaiting is fine, and would repeat it. */
const SEND_DURING_TOOL_WARNING = '[use-ai] sendMessage() was called while a client tool is executing. '
  + 'The message goes out after the run in flight ends. This is fine as long as the tool does not '
  + 'await it: a tool that awaits sendMessage() waits for its own run to end, and never returns.';

// ── Context Types ───────────────────────────────────────────────────────────

/**
 * Chat management context (from the RepositoryScope of the repository in use).
 */
export interface ChatContextValue {
  /**
   * The chat on screen: the one `get()`, `clear()` and `updateMetadata()` act on, and the one
   * the next message goes to. `null` only while `status` is not `'ready'`.
   */
  currentId: string | null;
  /**
   * Whether the chat can be used. `'initializing'` until the first chat is open (see
   * `initialChat`), and again after `chatRepository` changes. `create` and `load` do not
   * wait for it: they open their own chat. `sendMessage` to the displayed chat is rejected
   * until it is `'ready'`.
   */
  status: ChatStatus;
  /**
   * Whether the open chats are saved in the chat repository. `'error'` after a failed save:
   * the messages stay on screen, and the next save or `retrySave()` stores them.
   */
  saveStatus: ChatSaveStatus;
  /** The error of the failed save when `saveStatus` is `'error'`, otherwise `null`. */
  saveError: unknown;
  /** The error that made `status` `'error'`, otherwise `null`. */
  initError: unknown;
  /** Saves again every chat whose last save failed. */
  retrySave: () => void;
  /** Creates a new chat and switches to it */
  create: (options?: CreateChatOptions) => Promise<string>;
  /** Loads an existing chat by ID. Rejects when the chat does not exist or cannot be loaded. */
  load: (chatId: string) => Promise<void>;
  /** Deletes a chat by ID */
  delete: (chatId: string) => Promise<void>;
  /** Lists all available chats */
  list: () => Promise<Array<Omit<Chat, 'messages'>>>;
  /** Clears the current chat messages */
  clear: () => Promise<void>;
  /**
   * Programmatically send a message to the chat.
   * Rejects on failure (e.g., not connected). `isMessageNotAdded(error)` tells that the
   * message is in no chat: also when no chat was open (`status` is not `'ready'`) or another
   * chat was being opened (`load()` had not finished). Send it again then; `newChat: true`
   * is not affected.
   *
   * Resolves when the message went to the server. A message waits for the run in flight to
   * end, so do not await this in a client tool: the tool is part of that run, and the run
   * cannot end before the tool returns. Call it without `await` there.
   */
  sendMessage: (message: string, options?: SendMessageOptions) => Promise<void>;
  /** Get the current chat object. Metadata is frozen to prevent accidental mutation. */
  get: () => Promise<Chat | null>;
  /**
   * Update metadata for the current chat (`currentId`).
   * @param metadata Metadata to set/merge
   * @param overwrite If true, replaces all metadata instead of merging (default: false)
   */
  updateMetadata: (metadata: ChatMetadata, overwrite?: boolean) => Promise<void>;
}

/**
 * Agent selection context (from useAgentSelection hook).
 */
export interface AgentContextValue {
  /** List of available agents from the server */
  available: AgentInfo[];
  /** The default agent ID from the server */
  default: string | null;
  /** The currently selected agent ID (null means use server default) */
  selected: string | null;
  /** Sets the agent to use for requests */
  set: (agentId: string | null) => void;
}

/**
 * Command management context (from useCommandManagement hook).
 */
export interface CommandContextValue {
  /** List of saved slash commands */
  list: SavedCommand[];
  /** Refreshes the commands list from storage */
  refresh: () => Promise<void>;
  /** Saves a new command */
  save: (name: string, text: string) => Promise<string>;
  /** Renames an existing command */
  rename: (id: string, newName: string) => Promise<void>;
  /** Deletes a command by ID */
  delete: (id: string) => Promise<void>;
}

/**
 * Tool registry context (from useToolRegistry hook).
 */
export interface ToolRegistryContextValue {
  /** Registers tools for a specific component */
  register: (id: string, tools: ToolsDefinition, options?: RegisterToolsOptions) => void;
  /** Unregisters tools for a specific component */
  unregister: (id: string) => void;
  /** Signals that a component has completed registration in useLayoutEffect */
  signalReady: (id: string) => void;
  /** Registers a waiter function for a component */
  registerWaiter: (id: string, waiter: () => Promise<void>) => void;
  /** Unregisters a waiter function */
  unregisterWaiter: (id: string) => void;
}

/**
 * Prompt management context.
 */
export interface PromptsContextValue {
  /** Updates the prompt and suggestions for a specific component */
  update: (id: string, prompt?: string, suggestions?: string[]) => void;
}

/**
 * Context value provided by UseAIProvider.
 * Contains connection state and methods for managing tools and prompts.
 */
export interface UseAIContextValue {
  /** URL of the server. With an explicit `transport`, this is the transport's `url`. */
  serverUrl: string;
  /** Whether the client is connected to the server */
  connected: boolean;
  /** The client of the connection to `serverUrl`. Another instance after `serverUrl` changes. `null` without a provider. */
  client: UseAIClient | null;
  /** Tool registry (registration and waiters) */
  tools: ToolRegistryContextValue;
  /** Prompt management */
  prompts: PromptsContextValue;
  /** Chat management */
  chat: ChatContextValue;
  /** Agent selection */
  agents: AgentContextValue;
  /** Command management */
  commands: CommandContextValue;
  /**
   * Stops the in-flight run, if any. The run ends at once, without waiting for the server:
   * what it had answered is saved in its chat with a notice, and the next message can go
   * out. Works also before the run went to the server; the `sendMessage()` of that run then
   * rejects with an error named `AbortError`.
   */
  stopRun: () => void;
}

/**
 * React context for UseAI provider state.
 * @internal Exported only for testing purposes. Use {@link useAIContext} instead.
 */
export const __UseAIContext = createContext<UseAIContextValue | null>(null);

/**
 * Flag to track if the "no provider" warning has been logged.
 * Prevents spamming the console with repeated warnings.
 */
let hasWarnedAboutMissingProvider = false;

/**
 * No-op context value returned when UseAIProvider is not present.
 * Allows hooks to gracefully degrade instead of crashing.
 */
const noOpContextValue: UseAIContextValue = {
  serverUrl: '',
  connected: false,
  client: null,
  tools: {
    register: () => {},
    unregister: () => {},
    signalReady: () => {},
    registerWaiter: () => {},
    unregisterWaiter: () => {},
  },
  prompts: {
    update: () => {},
  },
  chat: {
    currentId: null,
    status: 'initializing',
    saveStatus: 'saved',
    saveError: null,
    initError: null,
    retrySave: () => {},
    create: async () => '',
    load: async () => {},
    delete: async () => {},
    list: async () => [],
    clear: async () => {},
    sendMessage: async () => {},
    get: async () => null,
    updateMetadata: async () => {},
  },
  agents: {
    available: [],
    default: null,
    selected: null,
    set: () => {},
  },
  commands: {
    list: [],
    refresh: async () => {},
    save: async () => '',
    rename: async () => {},
    delete: async () => {},
  },
  stopRun: () => {},
};

// ── Component Props ─────────────────────────────────────────────────────────

/**
 * Props for custom floating button component.
 * Used to customize the appearance and behavior of the AI chat trigger button.
 */
export interface FloatingButtonProps {
  /** Callback when the button is clicked */
  onClick: () => void;
  /** Whether the client is connected to the server */
  connected: boolean;
  /** Whether there are unread messages */
  hasUnread?: boolean;
}

/**
 * Props for custom chat panel component.
 * Used to customize the appearance and behavior of the AI chat interface.
 */
export interface ChatPanelProps {
  /** Whether the chat panel is open */
  isOpen: boolean;
  /** Callback when the panel should close */
  onClose: () => void;
  /**
   * Sends a message. Resolves when the message's run went to the server. Rejects when it could not be sent;
   * `isMessageNotAdded(error)` tells whether the text is not in the chat and should be put
   * back into the input.
   */
  onSendMessage: (message: string) => Promise<void>;
  /**
   * Stops the in-flight run at once. No-op when no run is active.
   * Use this to wire a "stop" button while `loading` is true.
   */
  onStop: () => void;
  /** Array of messages in the conversation */
  messages: PersistedMessage[];
  /** Whether the AI is currently processing */
  loading: boolean;
  /** Whether the client is connected to the server */
  connected: boolean;
  /** The in-flight answer split into ordered parts; empty between runs */
  streamingParts?: ChatStreamingPart[];
  /**
   * Id the streaming answer will be persisted under, or null between runs.
   * Render the in-flight answer under this id to let the persisted answer take
   * the same React key, so the bubble is updated instead of replaced and a
   * selection inside it survives.
   */
  streamingMessageId?: string | null;
  /** Optional array of suggestion strings to display when chat is empty */
  suggestions?: string[];
  /** List of available agents from the server */
  availableAgents?: AgentInfo[];
  /** The default agent ID from the server */
  defaultAgent?: string | null;
  /** The currently selected agent ID */
  selectedAgent?: string | null;
  /** Callback when agent is changed */
  onAgentChange?: (agentId: string | null) => void;
}

export type UseAIProviderProps = UseAIConfig & UseAIProviderOptions;

/**
 * Context passed to `forwardedPropsProvider` for each message send.
 */
export interface ForwardedPropsProviderContext {
  /**
   * ID of the chat the message belongs to, captured when the send starts.
   * `null` when no chat is active.
   */
  chatId: string | null;
  /**
   * That chat, loaded by `chatId`. With attachments it is reloaded after they are processed,
   * so it includes metadata written by file transformers.
   * `null` when no chat is active or it was not found.
   */
  chat: Chat | null;
}

export interface UseAIProviderOptions {
  children: ReactNode;
  systemPrompt?: string;
  CustomButton?: React.ComponentType<FloatingButtonProps> | null;
  CustomChat?: React.ComponentType<ChatPanelProps> | null;
  /** Default component overrides for every built-in chat rendered by this provider. */
  chatComponents?: UseAIChatComponentOverrides;
  /**
   * How things inside an answer are drawn, such as fenced code blocks by
   * language. Applies to the built-in chat, to `CustomChat`, and to custom
   * `Message` slots that render `DefaultMessage`.
   */
  chatRenderers?: UseAIChatRenderers;
  /**
   * Custom chat repository for message persistence.
   * Defaults to LocalStorageChatRepository if not provided.
   *
   * Pass the same instance on every render (create it outside the component or with
   * `useMemo`). When the instance changes (a migration, say: the same user moves from
   * `localStorage` to a server), the provider drops the open chat, aborts a run in flight and
   * starts again with the new repository's chats. The provider's children are not remounted.
   * For another user or tenant, mount the provider again (`key`).
   */
  chatRepository?: ChatRepository;
  /**
   * Which chat to start with. Read on mount and when `chatRepository` changes.
   *
   * - `'latest'`: the most recently updated chat, or a new chat when there is none.
   * - `'new'`: a new, empty chat.
   * - `{ chatId }`: that chat, or a new chat when the repository does not have it.
   *
   * `chat.status` from `useAIContext()` is `'ready'` once the chat is open.
   *
   * @default 'latest'
   */
  initialChat?: InitialChat;
  /**
   * Provider function for forwarded props (telemetry metadata, MCP headers, etc.).
   * Called before each message is sent. Can be sync or async.
   * Props from this provider are merged with message-level forwardedProps,
   * with message-level taking precedence.
   *
   * Receives a {@link ForwardedPropsProviderContext} whose `chatId` and `chat` are the chat the
   * message is being sent from. Use them instead of reading the current chat from your own state:
   * attachment processing can take a while, and the user may switch chats in the meantime.
   * Providers that take no arguments keep working.
   *
   * @example
   * ```tsx
   * <UseAIProvider
   *   serverUrl="wss://your-server.com"
   *   forwardedPropsProvider={() => ({
   *     mcpHeaders: {
   *       // Exact match
   *       'https://api.example.com': {
   *         headers: { 'Authorization': `Bearer ${userToken}` }
   *       },
   *       // Wildcard subdomain
   *       'https://*.meetsmore.com': {
   *         headers: { 'X-API-Key': apiKey }
   *       },
   *       // Multiple wildcards
   *       '*://*.example.com': {
   *         headers: { 'X-Custom': 'value' }
   *       },
   *     },
   *     telemetryMetadata: {
   *       userId: currentUser.id,
   *       tenantId: tenant.id,
   *     },
   *   })}
   * >
   *   <App />
   * </UseAIProvider>
   * ```
   */
  forwardedPropsProvider?: (
    context: ForwardedPropsProviderContext
  ) => UseAIForwardedProps | Promise<UseAIForwardedProps>;
  /**
   * Configuration for file uploads.
   * File upload is enabled by default with EmbedFileUploadBackend, 10MB max size,
   * and accepts images and PDFs.
   *
   * Set to `false` to disable file uploads.
   *
   * @default { backend: EmbedFileUploadBackend, maxFileSize: 10MB, acceptedTypes: ['image/*', 'application/pdf'] }
   *
   * @example
   * ```typescript
   * // Custom config
   * fileUploadConfig={{
   *   backend: new EmbedFileUploadBackend(),
   *   maxFileSize: 5 * 1024 * 1024, // 5MB
   *   acceptedTypes: ['image/*'],
   * }}
   *
   * // Disable file uploads
   * fileUploadConfig={false}
   * ```
   */
  fileUploadConfig?: FileUploadConfig | false;
  /**
   * Custom command repository for slash command persistence.
   * Defaults to LocalStorageCommandRepository if not provided.
   */
  commandRepository?: CommandRepository;
  /**
   * Opt-out toggles for optional chat UI features. Each feature defaults to
   * enabled, so only set a flag to false to hide it. For example, set
   * `{ slashCommands: false }` to hide the "save as slash command" UI while
   * keeping "/" autocomplete for existing saved commands.
   */
  enabledFeatures?: EnabledFeatures;
  /**
   * Whether to render the built-in chat UI (floating button + panel).
   * Set to false when using the `<UseAIChat>` component to control chat placement.
   * @default true
   */
  renderChat?: boolean;
  /**
   * Custom theme for all chat UI components.
   * Partial allows overriding only specific values.
   */
  theme?: Partial<UseAITheme>;
  /**
   * Custom strings for all chat UI components.
   * Useful for internationalization (i18n) or branding.
   * Partial allows overriding only specific strings.
   */
  strings?: Partial<UseAIStrings>;
  /**
   * List of agent IDs to show in the UI.
   * When provided, only agents with these IDs will be shown (if they exist on the server).
   *
   * @example
   * ```typescript
   * <UseAIProvider
   *   serverUrl="wss://your-server.com"
   *   visibleAgentIds={['claude-sonnet', 'claude-opus']}
   * >
   *   <App />
   * </UseAIProvider>
   * ```
   */
  visibleAgentIds?: AgentInfo['id'][];
  /**
   * Writes debug logs to the browser console.
   * Debug logs can contain user data, such as tool arguments and workflow inputs.
   * Do not turn them on in production.
   *
   * You can also set `localStorage.setItem('use-ai:debug', 'true')` in the browser console.
   *
   * @default false
   */
  debug?: boolean;
  /**
   * Callback when the chat open state should change.
   * Called by programmatic actions like `sendMessage({ openChat: true })`.
   * Useful when `renderChat=false` and you control the chat panel's visibility externally.
   *
   * @example
   * ```tsx
   * const [sidebarOpen, setSidebarOpen] = useState(false);
   *
   * <UseAIProvider
   *   serverUrl="ws://localhost:8081"
   *   renderChat={false}
   *   onOpenChange={(isOpen) => {
   *     // Sync with external sidebar state
   *     setSidebarOpen(isOpen);
   *   }}
   * >
   *   <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)}>
   *     <UseAIChat />
   *   </Sidebar>
   * </UseAIProvider>
   * ```
   */
  onOpenChange?: (isOpen: boolean) => void;
  /**
   * How the built-in chat panel should treat the Enter key.
   *
   * - `'enter'` (default): Enter submits, Shift+Enter inserts a newline.
   *   Typical desktop behavior.
   * - `'mod-enter'`: Enter inserts a newline. Cmd/Ctrl+Enter submits.
   *   Recommended for mobile/touch devices where soft keyboards lack modifier
   *   keys and the user is expected to tap the send button.
   *
   * Can be overridden per-instance via the `submitMode` prop on `<UseAIChat>`.
   *
   * @default 'enter'
   *
   * @example
   * ```tsx
   * import { isMobileApp } from '@/lib/is-mobile';
   *
   * <UseAIProvider
   *   serverUrl="wss://your-server.com"
   *   submitMode={isMobileApp() ? 'mod-enter' : 'enter'}
   * >
   *   <App />
   * </UseAIProvider>
   * ```
   */
  submitMode?: SubmitMode;
}

/**
 * Default file upload configuration.
 * - Backend: EmbedFileUploadBackend (base64 data URLs)
 * - Max size: 10MB
 * - Accepted types: images and PDFs
 */
const DEFAULT_FILE_UPLOAD_CONFIG: FileUploadConfig = {
  backend: new EmbedFileUploadBackend(),
  maxFileSize: 10 * 1024 * 1024, // 10MB
  acceptedTypes: ['image/*', 'application/pdf'],
};

// ── Provider Component ──────────────────────────────────────────────────────

/**
 * Provider component that manages AI client connection and tool registration.
 * Must wrap all components that use the useAI hook.
 *
 * Features:
 * - Establishes and maintains WebSocket connection to UseAI server
 * - Aggregates tools from all child useAI hooks
 * - Handles tool execution requests from the AI
 * - Provides floating button and chat panel UI
 *
 * @param props - Provider configuration and children
 *
 * @example
 * ```typescript
 * import { UseAIProvider } from '@meetsmore-oss/use-ai-client';
 *
 * function App() {
 *   return (
 *     <UseAIProvider
 *       serverUrl="wss://your-server.com"
 *       systemPrompt="You are a helpful assistant for managing todos"
 *     >
 *       <YourApp />
 *     </UseAIProvider>
 *   );
 * }
 * ```
 */
export function UseAIProvider({
  serverUrl,
  transport,
  children,
  systemPrompt,
  CustomButton,
  CustomChat,
  chatComponents,
  chatRenderers,
  chatRepository,
  initialChat,
  forwardedPropsProvider,
  fileUploadConfig: fileUploadConfigProp,
  commandRepository,
  enabledFeatures,
  renderChat = true,
  theme: customTheme,
  strings: customStrings,
  visibleAgentIds,
  onOpenChange,
  submitMode = 'enter',
  debug = false,
}: UseAIProviderProps) {
  // Set during render, not in an effect, so that the debug logs of the first
  // effects (opening the connection, for example) also follow the prop.
  setDebugLogging(debug);

  const fileUploadConfig = fileUploadConfigProp === false
    ? undefined
    : (fileUploadConfigProp ?? DEFAULT_FILE_UPLOAD_CONFIG);

  const theme = { ...defaultTheme, ...customTheme };
  const strings = { ...defaultStrings, ...customStrings };

  // ── Core State ──────────────────────────────────────────────────────────

  const [isChatOpen, setIsChatOpen] = useState(false);

  const handleSetChatOpen = useCallback((open: boolean) => {
    setIsChatOpen(open);
    onOpenChange?.(open);
  }, [onOpenChange]);

  // The default repository is created once, so leaving `chatRepository` unset never looks
  // like a change of repository.
  const defaultRepositoryRef = useRef<ChatRepository | null>(null);
  const repository = chatRepository
    ?? (defaultRepositoryRef.current ??= new LocalStorageChatRepository());

  // ── Hooks ───────────────────────────────────────────────────────────────

  const promptState = usePromptState({ systemPrompt });

  const toolRegistry = useToolRegistry({
    buildState: promptState.buildStateFromPrompts,
  });

  // What lives as long as the page, as the scope of a repository reads it: the latest
  // props, the connection in use, the registered tools, the selected agent. The object is
  // the same on every render. The connection and the selected agent come from hooks that
  // are called below: the scope reaches them through `pageRef`, when it uses them.
  const latestRef = useRef({ strings, initialChat, fileUploadConfig, forwardedPropsProvider, handleSetChatOpen });
  latestRef.current = { strings, initialChat, fileUploadConfig, forwardedPropsProvider, handleSetChatOpen };
  const pageRef = useRef<{ getConnection: () => Connection | null; getSelectedAgent: () => string | null }>({
    getConnection: () => null,
    getSelectedAgent: () => null,
  });
  const scopeHost = useRef<RepositoryScopeHost>({
    client: () => pageRef.current.getConnection()?.client ?? null,
    tools: toolRegistry.pageTools,
    selectedAgent: () => pageRef.current.getSelectedAgent(),
    strings: () => latestRef.current.strings,
    initialChat: () => latestRef.current.initialChat ?? 'latest',
    fileUploadConfig: () => latestRef.current.fileUploadConfig,
    forwardedPropsProvider: () => latestRef.current.forwardedPropsProvider,
    setOpen: open => latestRef.current.handleSetChatOpen(open),
  }).current;

  // Everything about chats and runs is in the RepositoryScope of the repository in use. When
  // `repository` becomes another instance, that scope is dropped and another is made.
  //
  // ORDER: `useRepositoryScope` is called before `useConnection`. When the provider unmounts
  // the scope must be closed first: its run ends with its chat, and the `abort_run` for it
  // goes out on a connection that is still open. The other way round the run would end as
  // for a lost connection, with an error saved in its chat, and the server would not be
  // told. React 16 cleans up a component's effects in the order its hooks are called, so
  // there this order is what decides (see `useConnection`).
  const {
    state: chatState,
    chats,
    scopeKey,
    getScope,
    stopRun,
    approveAll,
    approveWithArgs,
    rejectAll,
    isToolExecuting,
  } = useRepositoryScope(repository, scopeHost);

  // The connection to the server: its client, what the client is listened to for, and what
  // the server said about itself. When the server URL becomes another one, that connection
  // is dropped and another is made. It reads the page when it sends, and hands what it
  // brings to the scope in use at that moment: it outlives a chat repository.
  const connectionHost = useRef<ConnectionHost>({
    page: toolRegistry.pageTools,
    runs: getScope,
  }).current;
  const {
    state: connectionState,
    connection,
    getConnection,
  } = useConnection(transport ?? serverUrl!, connectionHost);
  const { connected } = connectionState;

  // Which agent a run goes to is the page's choice, and stays when the connection changes.
  const {
    availableAgents,
    defaultAgent,
    selectedAgent,
    setAgent,
    getSelectedAgent,
  } = useAgentSelection({
    serverAgents: connectionState.agents,
    defaultAgent: connectionState.defaultAgent,
    visibleAgentIds,
  });
  pageRef.current = { getConnection, getSelectedAgent };

  /** Feedback on an answer: saved on the message in its chat, and sent to the server when it takes feedback. */
  const submitFeedback = useCallback((messageId: string, traceId: string, feedback: FeedbackValue) => {
    chats.setMessageFeedback(messageId, feedback);
    getConnection()?.submitFeedback(messageId, traceId, feedback);
  }, [chats, getConnection]);

  const {
    commands,
    refreshCommands,
    saveCommand,
    renameCommand,
    deleteCommand,
  } = useCommandManagement({ repository: commandRepository });

  const resolvedServerUrl = connection.url;

  // ── Message Sending ─────────────────────────────────────────────────────

  /**
   * A message waits for the run in flight to end, so a client tool must not await a send:
   * the run cannot end before the tool returns. A call made while a tool is executing is
   * warned about.
   */
  const warnedSendDuringToolRef = useRef(false);
  const warnSendDuringTool = useCallback(() => {
    if (!isToolExecuting() || warnedSendDuringToolRef.current) return;
    warnedSendDuringToolRef.current = true;
    console.warn(SEND_DURING_TOOL_WARNING);
  }, [isToolExecuting]);

  /** Sends a message from the chat UI: resolves when its run went to the server. */
  const handleSendMessage = useCallback((...args: Parameters<typeof chats.send>): Promise<void> => {
    warnSendDuringTool();
    return chats.send(...args);
  }, [chats, warnSendDuringTool]);

  // ── Context Values ──────────────────────────────────────────────────────

  const value: UseAIContextValue = {
    serverUrl: resolvedServerUrl,
    connected,
    client: connection.client,
    tools: {
      register: toolRegistry.registerTools,
      unregister: toolRegistry.unregisterTools,
      signalReady: toolRegistry.signalReady,
      registerWaiter: toolRegistry.registerWaiter,
      unregisterWaiter: toolRegistry.unregisterWaiter,
    },
    prompts: {
      update: promptState.updatePrompt,
    },
    chat: {
      currentId: chatState.displayedChatId,
      status: chatState.status,
      saveStatus: chatState.saveStatus,
      saveError: chatState.saveError,
      initError: chatState.initError,
      retrySave: chats.retrySave,
      create: chats.createNewChat,
      load: chats.loadChat,
      delete: chats.deleteChat,
      list: chats.listChats,
      clear: chats.clearCurrentChat,
      sendMessage: (message, options) => {
        warnSendDuringTool();
        return chats.sendMessage(message, options);
      },
      get: chats.getCurrentChat,
      updateMetadata: chats.updateMetadata,
    },
    agents: {
      available: availableAgents,
      default: defaultAgent,
      selected: selectedAgent,
      set: setAgent,
    },
    commands: {
      list: commands,
      refresh: refreshCommands,
      save: saveCommand,
      rename: renameCommand,
      delete: deleteCommand,
    },
    stopRun,
  };

  // ── Chat UI ─────────────────────────────────────────────────────────────

  // What the run streams is shown only in the run's chat.
  const { messages, runInDisplayedChat, pendingApprovals } = chatState;
  const effectiveStreamingMessageId = runInDisplayedChat ? chatState.streamingMessageId : null;
  const effectiveStreamingParts = runInDisplayedChat ? chatState.streamingParts : NO_PARTS;
  const effectiveFileProcessing = runInDisplayedChat ? chatState.fileProcessing : null;
  // A run is in flight from the moment its message is accepted until it ends.
  const loading = chatState.runInFlight;
  const loadingInCurrentChat = loading && runInDisplayedChat;

  const chatUIContextValue: ChatUIContextValue = {
    connected,
    loading,
    loadingInCurrentChat,
    sendMessage: handleSendMessage,
    stopRun,
    messages,
    streamingMessageId: effectiveStreamingMessageId,
    streamingParts: effectiveStreamingParts,
    suggestions: promptState.aggregatedSuggestions,
    fileUploadConfig,
    fileProcessing: effectiveFileProcessing,
    transformFiles: chats.transformFiles,
    history: {
      currentId: chatState.displayedChatId,
      create: chats.createNewChat,
      load: chats.loadChat,
      delete: chats.deleteChat,
      list: chats.listChats,
      get: chats.getCurrentChat,
    },
    save: {
      status: chatState.saveStatus,
      retry: chats.retrySave,
    },
    init: {
      status: chatState.status,
      acceptsMessages: chatState.acceptsMessages,
      retry: chats.retryInitialization,
    },
    agents: {
      available: availableAgents,
      default: defaultAgent,
      selected: selectedAgent,
      set: setAgent,
    },
    commands: {
      list: commands,
      save: saveCommand,
      rename: renameCommand,
      delete: deleteCommand,
    },
    enabledFeatures,
    ui: {
      isOpen: isChatOpen,
      setOpen: handleSetChatOpen,
    },
    tools: {
      executing: chatState.executingTool,
      pending: {
        tools: pendingApprovals,
        approveAll,
        approveWithArgs,
        rejectAll,
      },
    },
    feedback: {
      enabled: connectionState.langfuseEnabled,
      submit: submitFeedback,
    },
    submitMode,
    components: chatComponents,
    scopeKey,
  };

  // Keyed on the inner map, so an inline `chatRenderers={{ codeBlocks }}` does
  // not hand every consumer a new context value on each provider render.
  const codeBlockRenderers = chatRenderers?.codeBlocks;
  const chatRenderersValue = useMemo<UseAIChatRenderers>(
    () => ({ codeBlocks: codeBlockRenderers }),
    [codeBlockRenderers],
  );

  const isUIDisabled = CustomButton === null || CustomChat === null;
  const ButtonComponent = isUIDisabled ? null : (CustomButton || UseAIFloatingButton);
  const hasCustomChat = CustomChat !== undefined && CustomChat !== null;

  const chatPanelProps = {
    onSendMessage: handleSendMessage,
    onStop: stopRun,
    messages,
    loading,
    loadingInCurrentChat,
    connected,
    streamingMessageId: effectiveStreamingMessageId,
    streamingParts: effectiveStreamingParts,
    currentChatId: chatState.displayedChatId,
    onNewChat: chats.createNewChat,
    onLoadChat: chats.loadChat,
    onDeleteChat: chats.deleteChat,
    onListChats: chats.listChats,
    onGetChat: chats.getCurrentChat,
    saveStatus: chatState.saveStatus,
    onRetrySave: chats.retrySave,
    chatStatus: chatState.status,
    chatAcceptsMessages: chatState.acceptsMessages,
    onRetryChatLoad: chats.retryInitialization,
    suggestions: promptState.aggregatedSuggestions,
    availableAgents,
    defaultAgent,
    selectedAgent,
    onAgentChange: setAgent,
    fileUploadConfig,
    fileProcessing: effectiveFileProcessing,
    onTransformFiles: chats.transformFiles,
    commands,
    onSaveCommand: saveCommand,
    enabledFeatures,
    onRenameCommand: renameCommand,
    onDeleteCommand: deleteCommand,
    executingTool: chatState.executingTool,
    feedbackEnabled: connectionState.langfuseEnabled,
    onFeedback: submitFeedback,
    pendingApprovals,
    onApproveToolCall: pendingApprovals.length > 0 ? approveAll : undefined,
    onApproveToolCallWithArgs: pendingApprovals.length > 0 ? approveWithArgs : undefined,
    onRejectToolCall: pendingApprovals.length > 0 ? rejectAll : undefined,
    submitMode,
    components: chatComponents,
  };

  const renderDefaultChat = () => {
    if (isUIDisabled) return null;
    return (
      <UseAIFloatingChatWrapper isOpen={isChatOpen} onClose={() => handleSetChatOpen(false)}>
        <UseAIChatPanel
          // What the panel keeps itself (the list of chats it fetched, a notice, the files
          // and the text waiting to be sent) is of the repository it was written under.
          key={scopeKey}
          {...chatPanelProps}
          closeButton={<CloseButton onClick={() => handleSetChatOpen(false)} />}
        />
      </UseAIFloatingChatWrapper>
    );
  };

  const renderCustomChat = () => {
    if (!CustomChat) return null;
    return (
      <CustomChat
        // Mounted again for another repository, like the built-in chat: what it keeps itself
        // (a draft, an open menu, a list it fetched) belongs to the repository it was made for.
        key={scopeKey}
        isOpen={isChatOpen}
        onClose={() => handleSetChatOpen(false)}
        onSendMessage={handleSendMessage}
        onStop={stopRun}
        messages={messages}
        loading={loading}
        connected={connected}
        streamingParts={effectiveStreamingParts}
        streamingMessageId={effectiveStreamingMessageId}
        suggestions={promptState.aggregatedSuggestions}
        availableAgents={availableAgents}
        defaultAgent={defaultAgent}
        selectedAgent={selectedAgent}
        onAgentChange={setAgent}
      />
    );
  };

  const renderBuiltInChat = () => {
    if (!renderChat) return null;
    return (
      <>
        {ButtonComponent && (
          <ButtonComponent
            onClick={() => handleSetChatOpen(true)}
            connected={connected}
          />
        )}
        {hasCustomChat ? renderCustomChat() : renderDefaultChat()}
      </>
    );
  };

  return (
    <ThemeContext.Provider value={theme}>
      <StringsContext.Provider value={strings}>
        <__UseAIContext.Provider value={value}>
          <__UseAIChatContext.Provider value={chatUIContextValue}>
            <ChatRenderersContext.Provider value={chatRenderersValue}>
              {children}
              {renderBuiltInChat()}
            </ChatRenderersContext.Provider>
          </__UseAIChatContext.Provider>
        </__UseAIContext.Provider>
      </StringsContext.Provider>
    </ThemeContext.Provider>
  );
}

// ── Context Hook ────────────────────────────────────────────────────────────

/**
 * Hook to access the UseAI context.
 * When used outside a UseAIProvider, returns a no-op context and logs a warning.
 */
export function useAIContext(): UseAIContextValue {
  const context = useContext(__UseAIContext);
  if (!context) {
    if (!hasWarnedAboutMissingProvider) {
      console.warn(
        '[use-ai] useAI hook used without UseAIProvider. AI features will be disabled. ' +
        'Wrap your app in <UseAIProvider> to enable AI features.'
      );
      hasWarnedAboutMissingProvider = true;
    }
    return noOpContextValue;
  }
  return context;
}
