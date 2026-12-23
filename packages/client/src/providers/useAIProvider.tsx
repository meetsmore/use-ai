import React, { createContext, useContext, useState, useEffect, useLayoutEffect, ReactNode, useCallback, useRef, useMemo } from 'react';
import type { UseAIConfig, AGUIEvent, AgentInfo, UseAIForwardedProps, EnabledFeatures } from '../types';
import { UseAIFloatingButton } from '../components/UseAIFloatingButton';
import { UseAIChatPanel } from '../components/UseAIChatPanel';
import { UseAIFloatingChatWrapper, CloseButton } from '../components/UseAIFloatingChatWrapper';
import { __UseAIChatContext, type ChatUIContextValue } from '../components/UseAIChat';
import { UseAIClient, type RunTarget } from '../client';
import { convertToolsToDefinitions, type ToolsDefinition } from '../defineTool';
import type { ChatRepository, Chat, ChatMetadata, CreateChatOptions, PersistedMessage, PersistedMessageContent } from './chatRepository/types';
import { LocalStorageChatRepository } from './chatRepository/LocalStorageChatRepository';
import type { FileAttachment, FileUploadConfig, FileProcessingState } from '../fileUpload/types';
import { processAttachments, clearTransformationCache } from '../fileUpload/processAttachments';
import { buildPersistedParts } from '../fileUpload/buildPersistedParts';
import { EmbedFileUploadBackend } from '../fileUpload/EmbedFileUploadBackend';
import type { MultimodalContent } from '@meetsmore-oss/use-ai-core';
import type { CommandRepository, SavedCommand } from '../commands/types';
import { useChatManagement } from '../hooks/useChatManagement';
import { useAgentSelection } from '../hooks/useAgentSelection';
import { useCommandManagement } from '../hooks/useCommandManagement';
import { useToolSystem, type RegisterToolsOptions } from '../hooks/useToolSystem';
import type { SubmitMode } from '../utils/keyboard';
import { usePromptState } from '../hooks/usePromptState';
import { useFeedback } from '../hooks/useFeedback';
import { useServerEvents, type ChatStreamingPart } from '../hooks/useServerEvents';
import { useMessageQueue, type SendMessageOptions } from '../hooks/useMessageQueue';
import { ThemeContext, StringsContext, defaultTheme, defaultStrings } from '../theme';
import type { UseAITheme, UseAIStrings } from '../theme';
import type { UseAIChatComponentOverrides } from '../components/chatSlots';
import { ChatRenderersContext, type UseAIChatRenderers } from '../components/chatRenderers';
import { logger, setDebugLogging } from '../utils/logger';

/** Stable identity so a hidden chat's streaming parts do not re-render consumers. */
const EMPTY_STREAMING_PARTS: ChatStreamingPart[] = [];

// ── Context Types ───────────────────────────────────────────────────────────

/**
 * Chat management context (from useChatManagement hook).
 */
export interface ChatContextValue {
  /** The current chat ID */
  currentId: string | null;
  /** Creates a new chat and switches to it */
  create: (options?: CreateChatOptions) => Promise<string>;
  /** Loads an existing chat by ID */
  load: (chatId: string) => Promise<void>;
  /** Deletes a chat by ID */
  delete: (chatId: string) => Promise<void>;
  /** Lists all available chats */
  list: () => Promise<Array<Omit<Chat, 'messages'>>>;
  /** Clears the current chat messages */
  clear: () => Promise<void>;
  /**
   * Programmatically send a message to the chat.
   * Throws on failure (e.g., not connected).
   */
  sendMessage: (message: string, options?: SendMessageOptions) => Promise<void>;
  /** Get the current chat object. Metadata is frozen to prevent accidental mutation. */
  get: () => Promise<Chat | null>;
  /**
   * Update metadata for a chat, by default the current one.
   * @param metadata Metadata to set/merge
   * @param overwrite If true, replaces all metadata instead of merging (default: false)
   * @param chatId Chat to update. Pass `context.chat.id` from a file transformer: the user may
   *               have switched chats while the file was processed.
   */
  updateMetadata: (metadata: ChatMetadata, overwrite?: boolean, chatId?: string) => Promise<void>;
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
 * Tool system context (from useToolSystem hook).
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
  /** The underlying WebSocket client instance */
  client: UseAIClient | null;
  /** Tool system (registry, waiters, execution) */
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
   * Aborts the in-flight run, if any. Persists the partial response and
   * leaves the conversation in a state where the user can send a follow-up.
   */
  abortRun: () => void;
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
  abortRun: () => {},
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
  /** Callback when a message is sent */
  onSendMessage: (message: string) => void;
  /**
   * Aborts the in-flight run. While a message is still being prepared, its run is aborted as
   * soon as it is sent. No-op when nothing is in progress.
   * Use this to wire a "stop" button while `loading` is true.
   */
  onAbort: () => void;
  /** Array of messages in the conversation */
  messages: PersistedMessage[];
  /** Whether the AI is currently processing */
  loading: boolean;
  /**
   * Whether the run in progress belongs to the chat on screen. Pass it on, with
   * `currentChatId` and `preparingAttachments`, when rendering `UseAIChatPanel`: it stops only
   * a run of that chat.
   */
  loadingInCurrentChat?: boolean;
  /** Id of the chat on screen */
  currentChatId?: string | null;
  /** Whether attachments of the message just sent are still processed or uploaded, before its run starts */
  preparingAttachments?: boolean;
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
   */
  chatRepository?: ChatRepository;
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
  // effects (the client connection, for example) also follow the prop.
  setDebugLogging(debug);

  const fileUploadConfig = fileUploadConfigProp === false
    ? undefined
    : (fileUploadConfigProp ?? DEFAULT_FILE_UPLOAD_CONFIG);

  const theme = { ...defaultTheme, ...customTheme };
  const strings = { ...defaultStrings, ...customStrings };

  // ── Core State ──────────────────────────────────────────────────────────

  const [connected, setConnected] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [messages, setMessages] = useState<PersistedMessage[]>([]);
  const [fileProcessingState, setFileProcessingState] = useState<FileProcessingState | null>(null);
  const [preparingAttachments, setPreparingAttachments] = useState(false);

  const handleSetChatOpen = useCallback((open: boolean) => {
    setIsChatOpen(open);
    onOpenChange?.(open);
  }, [onOpenChange]);

  const clientRef = useRef<UseAIClient | null>(null);
  const repositoryRef = useRef<ChatRepository>(
    chatRepository || new LocalStorageChatRepository()
  );

  // ── Hooks ───────────────────────────────────────────────────────────────

  const promptState = usePromptState({
    systemPrompt,
    clientRef,
    connected,
  });

  const toolSystem = useToolSystem({
    clientRef,
    buildState: promptState.buildStateFromPrompts,
  });

  const chatManagement = useChatManagement({
    repository: repositoryRef.current,
    clientRef,
    messages,
    setMessages,
    connected,
  });

  const serverEvents = useServerEvents({
    toolSystem,
    saveAIResponse: chatManagement.saveAIResponse,
    strings,
  });

  const feedback = useFeedback({
    clientRef,
    repository: repositoryRef.current,
    getDisplayedChatId: () => chatManagement.displayedChatId,
    setMessages,
  });

  const {
    availableAgents,
    defaultAgent,
    selectedAgent,
    setAgent,
  } = useAgentSelection({ clientRef, connected, visibleAgentIds });

  const {
    commands,
    refreshCommands,
    saveCommand,
    renameCommand,
    deleteCommand,
  } = useCommandManagement({ repository: commandRepository });

  // ── Client Lifecycle ────────────────────────────────────────────────────

  // Ref to always call the latest handleServerEvent from the stable subscription
  const handleServerEventRef = useRef(serverEvents.handleServerEvent);
  handleServerEventRef.current = serverEvents.handleServerEvent;

  // Same pattern for handleDisconnect: the connection subscription is set up
  // once per client lifecycle, but the handler closes over state that may
  // change between renders.
  const handleDisconnectRef = useRef(serverEvents.handleDisconnect);
  handleDisconnectRef.current = serverEvents.handleDisconnect;

  const resolvedServerUrl = transport?.url ?? serverUrl!;

  useEffect(() => {
    logger.debug('[UseAIProvider] Initializing client for', resolvedServerUrl);
    // `transport` is deliberately not a dependency: an inline object must not
    // re-create the client on every render.
    const client = new UseAIClient(transport ?? serverUrl!);

    const unsubscribeConnection = client.onConnectionStateChange((isConnected) => {
      logger.debug('[UseAIProvider] Connection state changed:', isConnected);
      setConnected(isConnected);
      if (!isConnected) {
        // The server destroys its session on disconnect (keyed by connection id),
        // so any in-flight run is unrecoverable even after the transport reconnects.
        // Reset UI state so the user can send a new message instead of being
        // stuck in a permanent "loading" state.
        handleDisconnectRef.current();
      }
    });

    logger.debug('[UseAIProvider] Connecting...');
    client.connect();

    const unsubscribe = client.onEvent('globalChat', async (event: AGUIEvent) => {
      await handleServerEventRef.current(client, event);
    });

    // Stable for the hook's lifetime (a useCallback with no changing deps).
    const unsubscribeToolResult = client.onToolResult(serverEvents.handleToolResult);

    clientRef.current = client;

    return () => {
      unsubscribeConnection();
      unsubscribe();
      unsubscribeToolResult();
      client.disconnect();
      // The connection subscription is already gone, so handleDisconnect does
      // not run here. A tool still working for this client's run (a question
      // waiting for the user) would otherwise wait forever.
      toolSystem.endRun();
    };
  }, [serverUrl]);

  // The file transformation cache is module-level and outlives the provider.
  // Clear it on unmount so results from one session (for example, before a
  // user switch that remounts the provider) are not reused in the next one.
  useEffect(() => () => clearTransformationCache(), []);

  // ── Tool Registration Sync ──────────────────────────────────────────────

  const lastRegisteredToolsRef = useRef<string>('');

  useEffect(() => {
    const client = clientRef.current;
    if (!client || !client.isConnected()) return;

    if (!toolSystem.hasTools) {
      // All tools were unregistered (e.g., page navigation).
      // Clear stale tools from the client instance.
      if (lastRegisteredToolsRef.current !== '') {
        lastRegisteredToolsRef.current = '';
        client.registerTools([]);
        logger.debug('[Provider] All tools unregistered, clearing client tools');
      }
      return;
    }

    const toolKeys = Object.keys(toolSystem.aggregatedTools).sort().join(',');
    if (toolKeys === lastRegisteredToolsRef.current) {
      logger.debug('[Provider] Skipping re-registration, tools unchanged');
      return;
    }

    lastRegisteredToolsRef.current = toolKeys;
    logger.debug('[Provider] Registering tools:', toolKeys);

    try {
      const toolDefinitions = convertToolsToDefinitions(toolSystem.aggregatedTools);
      logger.debug(`[Provider] Registering ${toolDefinitions.length} tools`);
      client.registerTools(toolDefinitions);
    } catch (err) {
      console.error('Failed to register tools:', err);
    }
  }, [toolSystem.hasTools, toolSystem.aggregatedTools, connected]);

  // ── Approvals Outside the Run's Chat ────────────────────────────────────

  const { streamingChatIdRef, runFromChatRef } = serverEvents;
  const displayedChatId = chatManagement.displayedChatId;
  const { pendingApprovals, rejectAll } = toolSystem;
  useLayoutEffect(() => {
    if (pendingApprovals.length === 0) return;
    if (!runFromChatRef.current) return;
    // The run's chat is set when it is sent. It is null when the run was sent
    // with no chat open.
    const runChatId = streamingChatIdRef.current;
    if (runChatId === displayedChatId) return;
    logger.debug('[Provider] Rejecting approvals of a run in another chat:', runChatId);
    rejectAll('The user switched to another chat');
  }, [pendingApprovals, displayedChatId, streamingChatIdRef, runFromChatRef, rejectAll]);

  // ── Abort ───────────────────────────────────────────────────────────────

  // A send has no run to abort until its attachments are processed and the prompt is sent.
  // An abort in that time marks the sends in progress and is applied as soon as their run exists.
  const sendsInProgressRef = useRef(new Set<{ aborted: boolean }>());

  const abortRun = useCallback(() => {
    sendsInProgressRef.current.forEach(send => { send.aborted = true; });
    clientRef.current?.abortRun();
  }, []);

  // ── Message Sending ─────────────────────────────────────────────────────

  const startRun = useCallback(async (message: string, attachments?: FileAttachment[], messageForwardedProps?: UseAIForwardedProps, hiddenText?: string, newChatId?: string) => {
    if (!clientRef.current) return;

    serverEvents.clearStreamingParts();

    // newChatId comes from sendMessage({ newChat: true }), which can call this before the
    // provider re-renders with the chat it created.
    const activatedChatId = chatManagement.activatePendingChat(newChatId);
    const activeChatId = activatedChatId || chatManagement.currentChatId;

    serverEvents.streamingChatIdRef.current = activeChatId;

    // The run's chat, history and agent are captured here, before the first await. The user can
    // switch chats while attachments are processed; everything below uses these values.
    const client = clientRef.current;
    const runTarget: RunTarget = {
      threadId: activeChatId ?? client.threadId,
      messages: [...client.messages],
      agent: client.selectedAgent,
    };
    const chat = activeChatId ? await chatManagement.getChat(activeChatId) : null;
    if (chat?.agent) {
      runTarget.agent = chat.agent;
    }

    const messageParts = message.trim() ? [{ type: 'text' as const, text: message }] : [];
    let persistedContent: PersistedMessageContent = message;
    let multimodalContent: MultimodalContent[] | undefined;

    if (attachments && attachments.length > 0) {
      serverEvents.setLoading(true);
      setPreparingAttachments(true);

      let fileContent: MultimodalContent[];
      try {
        fileContent = await processAttachments(attachments, {
          getCurrentChat: async () => chat,
          backend: fileUploadConfig?.backend,
          transformers: fileUploadConfig?.transformers,
          onFileProgress: (_fileId, state) => {
            setFileProcessingState(state);
          },
        });
      } catch (error) {
        serverEvents.setLoading(false);
        throw error;
      } finally {
        setFileProcessingState(null);
        setPreparingAttachments(false);
      }

      // Persist the transformed text alongside attachment metadata so the
      // full context survives a localStorage rehydration. See
      // docs/plans/bugfix-transformed-file-persistence.md.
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

    if (activeChatId) {
      await chatManagement.saveUserMessage(activeChatId, persistedContent);
    }
    serverEvents.setLoading(true);

    // Reload by the same id: a transformer may have updated the chat's metadata during the upload.
    const chatForProps = activeChatId && attachments && attachments.length > 0
      ? await chatManagement.getChat(activeChatId)
      : chat;
    const providerResult = forwardedPropsProvider ? forwardedPropsProvider({ chatId: activeChatId, chat: chatForProps }) : {};
    const providerProps = providerResult instanceof Promise ? await providerResult : providerResult;

    const mergedForwardedProps = {
      ...providerProps,
      ...messageForwardedProps,
    };

    // Set only once the run is sent, so a send that fails earlier does not make a later
    // generate() run look like one from the chat.
    serverEvents.runFromChatRef.current = true;
    try {
      await client.sendPrompt(
        message,
        multimodalContent,
        Object.keys(mergedForwardedProps).length > 0
          ? mergedForwardedProps
          : undefined,
        runTarget
      );
    } catch (error) {
      serverEvents.runFromChatRef.current = false;
      throw error;
    }
  }, [chatManagement, serverEvents, fileUploadConfig, forwardedPropsProvider]);

  const handleSendMessage = useCallback(async (...args: Parameters<typeof startRun>) => {
    const send = { aborted: false };
    sendsInProgressRef.current.add(send);
    try {
      await startRun(...args);
    } finally {
      sendsInProgressRef.current.delete(send);
    }
    if (send.aborted) clientRef.current?.abortRun();
  }, [startRun]);

  // ── Message Queue (programmatic sendMessage) ────────────────────────────

  const messageQueue = useMessageQueue({
    sendFn: handleSendMessage,
    createNewChat: chatManagement.createNewChat,
    setOpen: handleSetChatOpen,
    connected,
    loading: serverEvents.loading,
    hasPendingApproval: toolSystem.pendingApprovals.length > 0,
  });

  // ── Context Values ──────────────────────────────────────────────────────

  const value: UseAIContextValue = {
    serverUrl: resolvedServerUrl,
    connected,
    client: clientRef.current,
    tools: {
      register: toolSystem.registerTools,
      unregister: toolSystem.unregisterTools,
      signalReady: toolSystem.signalReady,
      registerWaiter: toolSystem.registerWaiter,
      unregisterWaiter: toolSystem.unregisterWaiter,
    },
    prompts: {
      update: promptState.updatePrompt,
    },
    chat: {
      currentId: chatManagement.currentChatId,
      create: chatManagement.createNewChat,
      load: chatManagement.loadChat,
      delete: chatManagement.deleteChat,
      list: chatManagement.listChats,
      clear: chatManagement.clearCurrentChat,
      sendMessage: messageQueue.sendMessage,
      get: chatManagement.getCurrentChat,
      updateMetadata: chatManagement.updateMetadata,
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
    abortRun,
  };

  // ── Chat UI ─────────────────────────────────────────────────────────────

  const effectiveStreamingMessageId = serverEvents.streamingChatIdRef.current === chatManagement.displayedChatId
    ? serverEvents.streamingMessageId : null;
  const effectiveStreamingParts = serverEvents.streamingChatIdRef.current === chatManagement.displayedChatId
    ? serverEvents.streamingParts : EMPTY_STREAMING_PARTS;
  const effectiveFileProcessing = serverEvents.streamingChatIdRef.current === chatManagement.displayedChatId
    ? fileProcessingState : null;
  const loadingInCurrentChat = serverEvents.loading
    && serverEvents.streamingChatIdRef.current === chatManagement.displayedChatId;

  const chatUIContextValue: ChatUIContextValue = {
    connected,
    loading: serverEvents.loading,
    loadingInCurrentChat,
    sendMessage: handleSendMessage,
    abortRun,
    messages,
    streamingMessageId: effectiveStreamingMessageId,
    streamingParts: effectiveStreamingParts,
    suggestions: promptState.aggregatedSuggestions,
    fileUploadConfig,
    fileProcessing: effectiveFileProcessing,
    preparingAttachments,
    history: {
      currentId: chatManagement.displayedChatId,
      create: chatManagement.createNewChat,
      load: chatManagement.loadChat,
      delete: chatManagement.deleteChat,
      list: chatManagement.listChats,
      get: chatManagement.getCurrentChat,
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
      executing: serverEvents.executingTool,
      pending: {
        tools: toolSystem.pendingApprovals,
        approveAll: toolSystem.approveAll,
        approveWithArgs: toolSystem.approveWithArgs,
        rejectAll: toolSystem.rejectAll,
      },
    },
    feedback: {
      enabled: feedback.enabled,
      submit: feedback.submitFeedback,
    },
    submitMode,
    components: chatComponents,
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
    onAbort: abortRun,
    messages,
    loading: serverEvents.loading,
    loadingInCurrentChat,
    connected,
    streamingMessageId: effectiveStreamingMessageId,
    streamingParts: effectiveStreamingParts,
    currentChatId: chatManagement.displayedChatId,
    onNewChat: chatManagement.createNewChat,
    onLoadChat: chatManagement.loadChat,
    onDeleteChat: chatManagement.deleteChat,
    onListChats: chatManagement.listChats,
    suggestions: promptState.aggregatedSuggestions,
    availableAgents,
    defaultAgent,
    selectedAgent,
    onAgentChange: setAgent,
    fileUploadConfig,
    fileProcessing: effectiveFileProcessing,
    preparingAttachments,
    commands,
    onSaveCommand: saveCommand,
    enabledFeatures,
    onRenameCommand: renameCommand,
    onDeleteCommand: deleteCommand,
    executingTool: serverEvents.executingTool,
    feedbackEnabled: feedback.enabled,
    onFeedback: feedback.submitFeedback,
    pendingApprovals: toolSystem.pendingApprovals,
    onApproveToolCall: toolSystem.pendingApprovals.length > 0 ? toolSystem.approveAll : undefined,
    onApproveToolCallWithArgs: toolSystem.pendingApprovals.length > 0 ? toolSystem.approveWithArgs : undefined,
    onRejectToolCall: toolSystem.pendingApprovals.length > 0 ? toolSystem.rejectAll : undefined,
    submitMode,
    components: chatComponents,
  };

  const renderDefaultChat = () => {
    if (isUIDisabled) return null;
    return (
      <UseAIFloatingChatWrapper isOpen={isChatOpen} onClose={() => handleSetChatOpen(false)}>
        <UseAIChatPanel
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
        isOpen={isChatOpen}
        onClose={() => handleSetChatOpen(false)}
        onSendMessage={handleSendMessage}
        onAbort={abortRun}
        messages={messages}
        loading={serverEvents.loading}
        loadingInCurrentChat={loadingInCurrentChat}
        currentChatId={chatManagement.displayedChatId}
        preparingAttachments={preparingAttachments}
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
