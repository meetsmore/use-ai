import React, { useState } from 'react';
import { useDropdownState } from '../../hooks/useDropdownState';
import { useStrings, useTheme } from '../../theme';
import { getDisplayTextFromContent } from '../../utils/messageContent';
import type { Chat } from '../../providers/chatRepository/types';
import type { AgentInfo } from '../../types';
import { ChatHistoryMenu } from './ChatHistoryMenu';
import { HeaderIconButton, PlusIcon, TrashIcon } from './HeaderIconButton';
import type { ChatHeaderSlotProps } from './types';

/**
 * The title bar: the title of the chat, the agent picker, the chat history menu
 * and the new chat button.
 */
export function DefaultHeader({
  messages,
  currentChatId,
  availableAgents,
  defaultAgent,
  selectedAgent,
  closeButton,
  onNewChat,
  onDeleteChat,
  onListChats,
  onLoadChat,
  onAgentChange,
}: ChatHeaderSlotProps) {
  const theme = useTheme();
  const strings = useStrings();
  const chatHistoryDropdown = useDropdownState();
  const agentDropdown = useDropdownState();
  const [chatHistory, setChatHistory] = useState<Array<Omit<Chat, 'messages'>>>([]);
  const [busy, setBusy] = useState(false);

  /**
   * Runs one chat action at a time. Listing, opening, creating and deleting chats can each wait
   * for the repository, and a second action started meanwhile would be mixed up with the first.
   */
  const runExclusive = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const handleNewChat = async () => {
    if (onNewChat) {
      await onNewChat();
    }
  };

  const toggleChatHistory = async () => {
    if (chatHistoryDropdown.isOpen) {
      chatHistoryDropdown.close();
    } else if (onListChats) {
      await runExclusive(async () => {
        setChatHistory(await onListChats());
        chatHistoryDropdown.open();
      });
    }
  };

  const handleDeleteChat = async (chatId: string) => {
    if (!onDeleteChat || !confirm(strings.header.deleteConfirm)) return;

    try {
      await onDeleteChat(chatId);
      // Before the calls below, which can fail and would leave a row for a chat that is gone.
      setChatHistory((chats) => chats.filter((chat) => chat.id !== chatId));
      // Only the open chat needs a replacement. Deleting another one leaves the user where they are.
      if (chatId === currentChatId && onNewChat) {
        await onNewChat();
      }
      if (onListChats) {
        setChatHistory(await onListChats());
      }
    } catch (error) {
      console.error('[use-ai] Failed to delete chat or to start a new one:', error);
    }
  };

  const handleLoadChat = async (chatId: string) => {
    if (onLoadChat) {
      await onLoadChat(chatId);
      chatHistoryDropdown.close();
    }
  };

  const firstUserMessage = messages.find((m) => m.role === 'user');
  const chatTitle = (firstUserMessage && getDisplayTextFromContent(firstUserMessage.content)) || strings.header.newChat;

  return (
    <>
    <div
      style={{
        // Anchors the chat history menu.
        position: 'relative',
        padding: '10px 8px 10px 16px',
        borderBottom: `1px solid ${theme.borderColor}`,
        background: theme.backgroundColor,
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
      }}
    >
      <div
        data-testid="chat-title"
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: '14px',
          fontWeight: 700,
          color: theme.textColor,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {onListChats ? chatTitle : strings.header.aiAssistant}
      </div>

      {/* Right side: Actions */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
        {/* Model selector */}
        {availableAgents && availableAgents.length > 1 && onAgentChange && (
          <div style={{ position: 'relative' }}>
            <button
              data-testid="agent-selector"
              onClick={agentDropdown.toggle}
              style={{
                background: 'transparent',
                border: 'none',
                padding: '6px 8px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '13px',
                fontWeight: '500',
                color: theme.secondaryTextColor,
                borderRadius: '4px',
                transition: 'all 0.2s',
              }}
              onMouseEnter={(e: React.MouseEvent<HTMLButtonElement>) => {
                e.currentTarget.style.background = theme.hoverBackground;
                e.currentTarget.style.color = theme.textColor;
              }}
              onMouseLeave={(e: React.MouseEvent<HTMLButtonElement>) => {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.color = theme.secondaryTextColor;
              }}
              title="Select AI model"
            >
              <span style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: '120px',
              }}>
                {(() => {
                  const agent = availableAgents.find((a: AgentInfo) => a.id === (selectedAgent ?? defaultAgent));
                  return agent?.name || 'AI';
                })()}
              </span>
              <svg width="10" height="10" viewBox="0 0 12 12" fill="none" style={{ flexShrink: 0 }}>
                <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>

            {/* Agent Selector Dropdown */}
            {agentDropdown.isOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: '100%',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  marginTop: '4px',
                  minWidth: '180px',
                  maxWidth: '280px',
                  background: theme.backgroundColor,
                  borderRadius: '4px',
                  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.15)',
                  zIndex: 1003,
                  overflow: 'hidden',
                  padding: '4px',
                }}
              >
                {availableAgents.map((agent: AgentInfo) => {
                  const isSelected = agent.id === (selectedAgent ?? defaultAgent);
                  return (
                    <div
                      key={agent.id}
                      data-testid="agent-option"
                      onClick={() => {
                        onAgentChange(agent.id === defaultAgent ? null : agent.id);
                        agentDropdown.close();
                      }}
                      style={{
                        padding: '8px 12px',
                        background: isSelected ? theme.activeBackground : 'transparent',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        transition: 'background 0.15s',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                      }}
                      onMouseEnter={(e: React.MouseEvent<HTMLDivElement>) => {
                        if (!isSelected) {
                          e.currentTarget.style.background = theme.hoverBackground;
                        }
                      }}
                      onMouseLeave={(e: React.MouseEvent<HTMLDivElement>) => {
                        if (!isSelected) {
                          e.currentTarget.style.background = 'transparent';
                        }
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{
                          fontSize: '13px',
                          fontWeight: isSelected ? '600' : '500',
                          color: isSelected ? theme.primaryColor : theme.textColor,
                        }}>
                          {agent.name}
                        </div>
                        {agent.annotation && (
                          <div style={{
                            fontSize: '11px',
                            color: theme.secondaryTextColor,
                            marginTop: '2px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}>
                            {agent.annotation}
                          </div>
                        )}
                      </div>
                      {isSelected && (
                        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
                          <path d="M2 7L5.5 10.5L12 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                        </svg>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {onListChats && (
          <HeaderIconButton
            testId="chat-history-dropdown-button"
            label={strings.chatHistoryMenu.open}
            expanded={chatHistoryDropdown.isOpen}
            disabled={busy}
            onClick={toggleChatHistory}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M3.5 4V7.25H6.75M3.8 7.25A6.75 6.75 0 1 1 3.25 10M10 6.5V10L12.5 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </HeaderIconButton>
        )}

        {onNewChat && (
          <HeaderIconButton
            testId="new-chat-button"
            label={strings.header.newChat}
            disabled={busy}
            onClick={() => runExclusive(handleNewChat)}
          >
            <PlusIcon size={20} />
          </HeaderIconButton>
        )}

        {/* Without a history there are no rows to delete from, so the open chat is deleted here. */}
        {!onListChats && onDeleteChat && currentChatId && messages.length > 0 && (
          <HeaderIconButton
            testId="delete-chat-button"
            label={strings.header.deleteChat}
            disabled={busy}
            onClick={() => runExclusive(() => handleDeleteChat(currentChatId))}
          >
            <TrashIcon />
          </HeaderIconButton>
        )}

        {/* Optional close button (passed in for floating mode) */}
        {closeButton}
      </div>

      {chatHistoryDropdown.isOpen && (
        <ChatHistoryMenu
          chats={chatHistory}
          currentChatId={currentChatId}
          currentChatEmpty={messages.length === 0}
          disabled={busy}
          onLoadChat={(chatId) => runExclusive(() => handleLoadChat(chatId))}
          onDeleteChat={onDeleteChat && ((chatId) => runExclusive(() => handleDeleteChat(chatId)))}
          onNewChat={onNewChat && (() => runExclusive(async () => {
            await handleNewChat();
            chatHistoryDropdown.close();
          }))}
        />
      )}
    </div>

      {/* Backdrops to close dropdowns */}
      {chatHistoryDropdown.Backdrop}
      {agentDropdown.Backdrop}
    </>
  );
}
