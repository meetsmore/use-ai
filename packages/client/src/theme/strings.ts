import { createContext, useContext } from "react";

/**
 * Default text labels for the chat UI.
 * Use for internationalization (i18n) or branding.
 */
export const defaultStrings = {
  // Chat panel header
  header: {
    /** Header title when no chat history feature */
    aiAssistant: 'AI Assistant',
    /** Label for new chat button tooltip */
    newChat: 'New Chat',
    /** Delete chat confirmation message */
    deleteConfirm: 'Delete this chat from history?',
    /** Shown above the input when a chat from the history could not be opened */
    loadFailed: 'The chat could not be opened.',
    /** Shown above the input when a chat could not be deleted */
    deleteFailed: 'The chat could not be deleted.',
    /** Shown above the input when a new chat could not be created */
    newChatFailed: 'A new chat could not be created.',
    /** Delete button tooltip */
    deleteChat: 'Delete Chat',
    /** Connection status: online */
    online: 'Online',
    /** Connection status: offline */
    offline: 'Offline',
  },

  // Chat history dropdown
  chatHistory: {
    /** Chat history: no chats message */
    noChatHistory: 'No chat history yet',
    /** Chat history: active chat indicator */
    active: 'Active',
  },

  // Empty chat state
  emptyChat: {
    /** Empty chat welcome message */
    startConversation: 'Start a conversation with the AI assistant',
    /** Empty chat help text */
    askMeToHelp: 'Ask me to help with your tasks!',
  },

  // Chat input
  input: {
    /** Input placeholder when connected */
    placeholder: 'Type a message...',
    /** Input placeholder when connecting */
    connectingPlaceholder: 'Connecting...',
    /** Loading indicator text */
    thinking: 'Thinking',
    /** Input placeholder in a chat without a run of its own while another chat's reply is in progress */
    busyInOtherChat: 'A reply is in progress in another chat',
    /** File processing indicator text (shown during file transformation like OCR) */
    processingFile: 'Processing file...',
    /** Disclaimer shown under the input box once a conversation has started */
    disclaimer: 'AI can make mistakes. Please double-check important information.',
  },

  // File upload
  fileUpload: {
    /** Attach files button tooltip */
    attachFiles: 'Attach Files',
    /** Drop zone text when dragging files */
    dropFilesHere: 'Drop files here',
    /** File size error (use {filename} and {maxSize} placeholders) */
    fileSizeError: 'File "{filename}" exceeds {maxSize}MB limit',
    /** File type error (use {type} placeholder) */
    fileTypeError: 'File type "{type}" is not accepted',
    /** Error when too many files are attached (use {max} placeholder) */
    maxAttachmentsError: 'You can attach at most {max} files per message',
  },

  // Floating button
  floatingButton: {
    /** Floating button title when connected */
    openAssistant: 'Open AI Assistant',
    /** Floating button title when connecting */
    connectingToAssistant: 'Connecting to AI...',
  },

  // Slash commands
  commands: {
    /** No saved commands empty state */
    noSavedCommands: 'No saved commands yet',
    /** No matching commands message */
    noMatchingCommands: 'No matching commands',
    /** Delete command button tooltip */
    deleteCommand: 'Delete command',
    /** Command name input placeholder */
    commandNamePlaceholder: 'command-name',
    /** Save command button tooltip */
    saveCommand: 'Save command',
    /** Error when command name already exists */
    commandNameExists: 'Command name already exists',
    /** Error when rename is not supported */
    renameNotSupported: 'Rename not supported',
    /** Error when save is not supported */
    saveNotSupported: 'Save not supported',
    /** Error when rename fails */
    renameFailed: 'Failed to rename',
    /** Error when save fails */
    saveFailed: 'Failed to save',
  },

  // Error messages (from server error codes)
  errors: {
    /** Error when AI service is overloaded */
    API_OVERLOADED: 'The AI service is currently experiencing high demand. Please try again in a moment.',
    /** Error when rate limited */
    RATE_LIMITED: 'Too many requests. Please wait a moment before trying again.',
    /** Error when the connection was lost while a response was being generated */
    CONNECTION_LOST: 'The connection was lost. Please send your message again.',
    /** Error for unknown/unexpected errors */
    UNKNOWN_ERROR: 'An unexpected error occurred. Please try again.',
  },

  // Saving the chat history
  save: {
    /** Shown above the input when the chat could not be saved */
    failed: 'This chat could not be saved.',
    /** Button that saves the chat again */
    retry: 'Retry',
  },

  // Sending a message and opening the chat
  send: {
    /** Shown above the input when a message could not be sent */
    failed: 'The message could not be sent.',
    /** Shown above the input when the chat could not be loaded from the chat repository */
    chatLoadFailed: 'The chat could not be loaded.',
    /** Button that loads the chat again */
    retry: 'Retry',
  },

  // Non-error notices shown as system-style bubbles
  notices: {
    /** Shown as a separate bubble after the user aborts generation */
    aborted: 'Generation stopped. You can continue the conversation.',
  },

  // Thinking/reasoning display
  thinking: {
    /** Label shown while thinking is in progress */
    inProgress: 'Thinking...',
    /** Label shown when thinking is complete */
    complete: 'Thinking complete',
  },

  // Tool execution status
  toolExecution: {
    /** Fallback messages when no tool title is provided (one randomly selected) */
    fallbackMessages: ['Working', 'Processing', 'Thinking'],
  },

  // Tool approval dialog
  toolApproval: {
    /** Title shown in the approval dialog */
    title: 'Confirmation Required',
    /** Message shown in the approval dialog. {toolName} is replaced with tool name. */
    message: '"{toolName}" is waiting for your approval.',
    /** Message shown when multiple tools are awaiting approval. {count} is replaced with number. */
    batchMessage: '{count} actions are waiting for your approval.',
    /** Label for approve button */
    approve: 'Allow',
    /** Label for approve all button (batch mode) */
    approveAll: 'Allow All',
    /** Label for reject button */
    reject: 'Deny',
    /** Label for reject all button (batch mode) */
    rejectAll: 'Deny All',
    /** Label for showing tool arguments */
    showDetails: 'Show details',
  },
};

/**
 * Customizable text labels for the chat UI.
 */
export type UseAIStrings = typeof defaultStrings;

export const StringsContext = createContext<UseAIStrings>(defaultStrings);

/**
 * Hook to access the current strings.
 * Returns the strings from UseAIProvider, or defaults if not inside a provider.
 *
 * @example
 * ```tsx
 * function MyComponent() {
 *   const strings = useStrings();
 *   return <button>{strings.input.send}</button>;
 * }
 * ```
 */
export function useStrings(): UseAIStrings {
  return useContext(StringsContext);
}
