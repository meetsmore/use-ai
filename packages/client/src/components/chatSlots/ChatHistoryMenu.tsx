import React from 'react';
import { useStrings, useTheme } from '../../theme';
import { groupChatsByDate } from '../../utils/chatDateGroups';
import type { Chat } from '../../providers/chatRepository/types';
import { HeaderIconButton, PlusIcon, TrashIcon } from './HeaderIconButton';

interface ChatHistoryMenuProps {
  chats: Array<Omit<Chat, 'messages'>>;
  currentChatId: string | null;
  /** Whether the open chat has no messages yet. */
  currentChatEmpty: boolean;
  /** Disables every action, while one of them is in progress. */
  disabled: boolean;
  onLoadChat: (chatId: string) => void;
  onDeleteChat?: (chatId: string) => void;
  onNewChat?: () => void;
}

/** The menu under the header's history button. Place it in a positioned parent. */
export function ChatHistoryMenu({
  chats,
  currentChatId,
  currentChatEmpty,
  disabled,
  onLoadChat,
  onDeleteChat,
  onNewChat,
}: ChatHistoryMenuProps) {
  const theme = useTheme();
  const strings = useStrings();

  return (
    <div
      data-testid="chat-history-menu"
      aria-busy={disabled}
      style={{
        opacity: disabled ? 0.6 : 1,
        position: 'absolute',
        top: '100%',
        right: '8px',
        width: '288px',
        maxWidth: 'calc(100% - 16px)',
        boxSizing: 'border-box',
        background: theme.backgroundColor,
        border: `1px solid ${theme.borderColor}`,
        borderRadius: '4px',
        boxShadow: theme.dropdownShadow,
        zIndex: 1003,
        overflow: 'hidden',
      }}
    >
      <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
        {chats.length === 0 && (
          <div style={{ textAlign: 'center', color: theme.secondaryTextColor, padding: '32px 16px', fontSize: '13px' }}>
            {strings.chatHistory.noChatHistory}
          </div>
        )}
        {groupChatsByDate(chats).map((group, groupIndex) => (
          <div
            key={group.name}
            data-testid="chat-history-group"
            style={{ borderTop: groupIndex > 0 ? `1px solid ${theme.borderColor}` : undefined }}
          >
            <div style={{ padding: '10px 12px 4px', fontSize: '12px', fontWeight: 700, color: theme.secondaryTextColor }}>
              {strings.chatHistoryMenu[group.name]}
            </div>
            {group.chats.map((chat) => {
              const isOpenChat = chat.id === currentChatId;
              const updatedAt = new Date(chat.updatedAt);
              return (
                <div
                  key={chat.id}
                  data-testid="chat-history-item"
                  style={{ display: 'flex', alignItems: 'center', paddingRight: '8px' }}
                  onMouseEnter={(e: React.MouseEvent<HTMLDivElement>) => {
                    e.currentTarget.style.background = theme.hoverBackground;
                  }}
                  onMouseLeave={(e: React.MouseEvent<HTMLDivElement>) => {
                    e.currentTarget.style.background = 'transparent';
                  }}
                >
                  <button
                    type="button"
                    aria-current={isOpenChat ? 'true' : undefined}
                    disabled={disabled}
                    onClick={() => onLoadChat(chat.id)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 4px 8px 12px',
                      background: 'transparent',
                      border: 'none',
                      fontFamily: 'inherit',
                      textAlign: 'left',
                      cursor: disabled ? 'default' : 'pointer',
                    }}
                  >
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: '13px',
                        lineHeight: '20px',
                        fontWeight: isOpenChat ? 700 : 400,
                        color: theme.textColor,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {chat.title || strings.header.newChat}
                    </span>
                    <span style={{ flexShrink: 0, fontSize: '12px', color: theme.secondaryTextColor }}>
                      {isOpenChat
                        ? strings.chatHistory.active
                        : group.name === 'today'
                          ? updatedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
                          : updatedAt.toLocaleDateString([], { month: 'short', day: 'numeric' })}
                    </span>
                  </button>
                  {onDeleteChat && (isOpenChat && currentChatEmpty ? (
                    // Deleting the open empty chat would only replace it with another empty one.
                    <span style={{ width: '28px', flexShrink: 0 }} />
                  ) : (
                    <HeaderIconButton
                      testId="delete-chat-button"
                      label={strings.header.deleteChat}
                      disabled={disabled}
                      onClick={() => onDeleteChat(chat.id)}
                    >
                      <TrashIcon />
                    </HeaderIconButton>
                  ))}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {onNewChat && (
        <button
          type="button"
          data-testid="chat-history-new-chat-button"
          disabled={disabled}
          onClick={onNewChat}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            padding: '10px 12px',
            background: 'transparent',
            border: 'none',
            borderTop: `1px solid ${theme.borderColor}`,
            fontFamily: 'inherit',
            fontSize: '12px',
            color: theme.primaryColor,
            cursor: disabled ? 'default' : 'pointer',
          }}
        >
          <PlusIcon size={16} />
          {strings.header.newChat}
        </button>
      )}
    </div>
  );
}
