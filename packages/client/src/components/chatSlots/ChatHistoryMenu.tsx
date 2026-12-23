import React from 'react';
import { useStrings, useTheme } from '../../theme';
import { groupChatsByDate } from '../../utils/chatDateGroups';
import type { Chat } from '../../providers/chatRepository/types';
import { HeaderIconButton, PlusIcon } from './HeaderIconButton';

interface ChatHistoryMenuProps {
  chats: Array<Omit<Chat, 'messages'>>;
  currentChatId: string | null;
  /** Whether the open chat has no messages yet. */
  currentChatEmpty: boolean;
  onLoadChat: (chatId: string) => void;
  onDeleteChat?: (chatId: string) => void;
  onNewChat?: () => void;
}

/** The menu under the header's history button. Place it in a positioned parent. */
export function ChatHistoryMenu({
  chats,
  currentChatId,
  currentChatEmpty,
  onLoadChat,
  onDeleteChat,
  onNewChat,
}: ChatHistoryMenuProps) {
  const theme = useTheme();
  const strings = useStrings();

  return (
    <div
      data-testid="chat-history-menu"
      style={{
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
                      cursor: 'pointer',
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
                      onClick={() => onDeleteChat(chat.id)}
                    >
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path d="M2 4H14M6.5 7V11M9.5 7V11M3 4L4 13C4 13.5304 4.21071 14.0391 4.58579 14.4142C4.96086 14.7893 5.46957 15 6 15H10C10.5304 15 11.0391 14.7893 11.4142 14.4142C11.7893 14.0391 12 13.5304 12 13L13 4M5.5 4V2.5C5.5 2.23478 5.60536 1.98043 5.79289 1.79289C5.98043 1.60536 6.23478 1.5 6.5 1.5H9.5C9.76522 1.5 10.0196 1.60536 10.2071 1.79289C10.3946 1.98043 10.5 2.23478 10.5 2.5V4" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
                      </svg>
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
            cursor: 'pointer',
          }}
        >
          <PlusIcon size={16} />
          {strings.header.newChat}
        </button>
      )}
    </div>
  );
}
