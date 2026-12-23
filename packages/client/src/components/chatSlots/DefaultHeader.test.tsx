import React from 'react';
import { afterEach, beforeEach, describe, test, expect, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { StringsContext, defaultStrings } from '../../theme';
import type { Chat, PersistedMessage } from '../../providers/chatRepository/types';
import { DefaultHeader } from './DefaultHeader';
import type { ChatHeaderSlotProps } from './types';

type ListedChat = Omit<Chat, 'messages'>;

const daysAgo = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date;
};
const listed = (id: string, title: string | undefined, updatedAt: Date): ListedChat => ({
  id, title, createdAt: updatedAt, updatedAt,
});
const userMessage: PersistedMessage = { id: 'm1', role: 'user', content: 'Open question', createdAt: new Date() };

/** A header over a list of chats that `onDeleteChat` and `onNewChat` really change. */
function renderHeader(overrides: Partial<ChatHeaderSlotProps> = {}) {
  let chats = [
    listed('open', 'Open chat', daysAgo(0)),
    listed('week', 'Last week', daysAgo(3)),
    listed('old', 'Long ago', daysAgo(40)),
  ];
  const props = {
    onListChats: mock(async () => chats),
    onLoadChat: mock(async (_chatId: string) => {}),
    onDeleteChat: mock(async (chatId: string) => {
      chats = chats.filter((chat) => chat.id !== chatId);
    }),
    onNewChat: mock(async () => {
      chats = [listed('new', undefined, new Date()), ...chats];
      return 'new';
    }),
  };
  const result = render(
    <DefaultHeader
      connected
      messages={[userMessage]}
      currentChatId="open"
      availableAgents={[]}
      defaultAgent={null}
      selectedAgent={null}
      {...props}
      {...overrides}
    />
  );
  return { ...result, ...props };
}

async function openHistory({ getByTestId, findByTestId }: ReturnType<typeof renderHeader>) {
  fireEvent.click(getByTestId('chat-history-dropdown-button'));
  return within(await findByTestId('chat-history-menu'));
}

const row = (menu: Awaited<ReturnType<typeof openHistory>>, title: string) =>
  within(menu.getByText(title).closest('[data-testid="chat-history-item"]') as HTMLElement);

describe('DefaultHeader', () => {
  const originalConfirm = globalThis.confirm;
  let confirmDelete: ReturnType<typeof mock>;

  beforeEach(() => {
    confirmDelete = mock(() => true);
    globalThis.confirm = confirmDelete as unknown as typeof confirm;
  });

  afterEach(() => {
    globalThis.confirm = originalConfirm;
  });

  test('shows the title as text, and only the history button opens the history', async () => {
    const header = renderHeader();

    expect(header.getByTestId('chat-title')).toHaveTextContent('Open question');
    fireEvent.click(header.getByTestId('chat-title'));
    expect(header.onListChats).not.toHaveBeenCalled();

    const button = header.getByTestId('chat-history-dropdown-button');
    expect(button).toHaveAttribute('aria-label', 'Chat history');
    await openHistory(header);
    expect(button).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(button);
    expect(header.queryByTestId('chat-history-menu')).toBeNull();
  });

  test('groups the chats by date and marks the open one', async () => {
    const menu = await openHistory(renderHeader());

    const groups = menu.getAllByTestId('chat-history-group').map((group) => group.textContent);
    expect(groups).toHaveLength(3);
    expect(groups[0]).toBe('TodayOpen chatActive');
    expect(groups[1]).toStartWith('Past 7 daysLast week');
    expect(groups[2]).toStartWith('OlderLong ago');
    expect(menu.getByText('Open chat').closest('button')).toHaveAttribute('aria-current', 'true');
  });

  test('opens a chat and closes the history', async () => {
    const header = renderHeader();
    const menu = await openHistory(header);

    fireEvent.click(menu.getByText('Last week'));

    await waitFor(() => expect(header.queryByTestId('chat-history-menu')).toBeNull());
    expect(header.onLoadChat.mock.calls).toEqual([['week']]);
  });

  test('deleting another chat stays in the open one', async () => {
    const header = renderHeader();
    const menu = await openHistory(header);

    fireEvent.click(row(menu, 'Last week').getByTestId('delete-chat-button'));

    await waitFor(() => expect(menu.queryByText('Last week')).toBeNull());
    expect(header.onDeleteChat.mock.calls).toEqual([['week']]);
    expect(header.onNewChat).not.toHaveBeenCalled();
    expect(header.onLoadChat).not.toHaveBeenCalled();
    expect(menu.getByText('Open chat')).toBeInTheDocument();
  });

  test('deleting the open chat starts a new one', async () => {
    const header = renderHeader();
    const menu = await openHistory(header);

    fireEvent.click(row(menu, 'Open chat').getByTestId('delete-chat-button'));

    await waitFor(() => expect(menu.queryByText('Open chat')).toBeNull());
    expect(header.onDeleteChat.mock.calls).toEqual([['open']]);
    expect(header.onNewChat).toHaveBeenCalledTimes(1);
  });

  test('blocks every other action until the delete is done', async () => {
    let finishDelete = () => {};
    const onDeleteChat = mock((_chatId: string) => new Promise<void>((resolve) => { finishDelete = resolve; }));
    const header = renderHeader({ onDeleteChat });
    const menu = await openHistory(header);

    fireEvent.click(row(menu, 'Open chat').getByTestId('delete-chat-button'));
    await waitFor(() => expect(header.getByTestId('new-chat-button')).toBeDisabled());
    fireEvent.click(menu.getByText('Last week'));
    fireEvent.click(row(menu, 'Open chat').getByTestId('delete-chat-button'));
    fireEvent.click(header.getByTestId('chat-history-new-chat-button'));
    expect(header.onLoadChat).not.toHaveBeenCalled();
    expect(header.onNewChat).not.toHaveBeenCalled();
    expect(onDeleteChat).toHaveBeenCalledTimes(1);

    await act(async () => finishDelete());
    expect(header.onNewChat).toHaveBeenCalledTimes(1);
    expect(header.getByTestId('new-chat-button')).toBeEnabled();
  });

  test('asks for the list once when the history button is clicked again before it opens', async () => {
    let finishList = (_chats: ListedChat[]) => {};
    const onListChats = mock(() => new Promise<ListedChat[]>((resolve) => { finishList = resolve; }));
    const header = renderHeader({ onListChats });

    fireEvent.click(header.getByTestId('chat-history-dropdown-button'));
    fireEvent.click(header.getByTestId('chat-history-dropdown-button'));
    fireEvent.click(header.getByTestId('new-chat-button'));
    expect(onListChats).toHaveBeenCalledTimes(1);
    expect(header.onNewChat).not.toHaveBeenCalled();

    await act(async () => finishList([listed('open', 'Open chat', new Date())]));
    expect(header.getByTestId('chat-history-menu')).toBeInTheDocument();
    expect(header.getByTestId('chat-history-dropdown-button')).toBeEnabled();
  });

  test('blocks every other action until the clicked chat is loaded', async () => {
    let finishLoad = () => {};
    const onLoadChat = mock((_chatId: string) => new Promise<void>((resolve) => { finishLoad = resolve; }));
    const header = renderHeader({ onLoadChat });
    const menu = await openHistory(header);

    fireEvent.click(menu.getByText('Last week'));
    await waitFor(() => expect(header.getByTestId('new-chat-button')).toBeDisabled());
    fireEvent.click(header.getByTestId('chat-history-new-chat-button'));
    fireEvent.click(row(menu, 'Last week').getByTestId('delete-chat-button'));
    expect(header.onNewChat).not.toHaveBeenCalled();
    expect(header.onDeleteChat).not.toHaveBeenCalled();

    await act(async () => finishLoad());
    expect(header.queryByTestId('chat-history-menu')).toBeNull();
    expect(header.getByTestId('new-chat-button')).toBeEnabled();
  });

  test('drops the row of a deleted chat even when creating the replacement fails', async () => {
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    const header = renderHeader({ onNewChat: mock(async () => { throw new Error('offline'); }) });
    const menu = await openHistory(header);

    fireEvent.click(row(menu, 'Open chat').getByTestId('delete-chat-button'));

    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    errorSpy.mockRestore();
    expect(menu.queryByText('Open chat')).toBeNull();
    expect(menu.getByText('Last week')).toBeInTheDocument();
    expect(header.getByTestId('new-chat-button')).toBeEnabled();
  });

  test('keeps the delete button in the header when there is no history', async () => {
    const header = renderHeader({ onListChats: undefined });

    expect(header.queryByTestId('chat-history-dropdown-button')).toBeNull();
    fireEvent.click(header.getByTestId('delete-chat-button'));

    await waitFor(() => expect(header.onNewChat).toHaveBeenCalledTimes(1));
    expect(header.onDeleteChat.mock.calls).toEqual([['open']]);
  });

  test('deletes nothing when the confirmation is declined', async () => {
    confirmDelete.mockImplementation(() => false);
    const header = renderHeader();
    const menu = await openHistory(header);

    await act(async () => {
      fireEvent.click(row(menu, 'Last week').getByTestId('delete-chat-button'));
    });

    expect(confirmDelete).toHaveBeenCalledWith(defaultStrings.header.deleteConfirm);
    expect(header.onDeleteChat).not.toHaveBeenCalled();
  });

  test('has no delete button on the open chat while it is empty', async () => {
    const menu = await openHistory(renderHeader({ messages: [] }));

    expect(row(menu, 'Open chat').queryByTestId('delete-chat-button')).toBeNull();
    expect(row(menu, 'Last week').getByTestId('delete-chat-button')).toBeInTheDocument();
  });

  test('starts a new chat from the history', async () => {
    const header = renderHeader();
    await openHistory(header);

    fireEvent.click(header.getByTestId('chat-history-new-chat-button'));

    await waitFor(() => expect(header.queryByTestId('chat-history-menu')).toBeNull());
    expect(header.onNewChat).toHaveBeenCalledTimes(1);
  });

  test('keeps the agent picker', () => {
    const onAgentChange = mock((_agentId: string | null) => {});
    const { getByTestId, getAllByTestId } = renderHeader({
      availableAgents: [{ id: 'a', name: 'Agent A' }, { id: 'b', name: 'Agent B' }],
      defaultAgent: 'a',
      onAgentChange,
    });

    fireEvent.click(getByTestId('agent-selector'));
    fireEvent.click(getAllByTestId('agent-option')[1]);

    expect(onAgentChange.mock.calls).toEqual([['b']]);
  });

  test('keeps the group headings in an app that overrides `chatHistory`', async () => {
    const strings = { ...defaultStrings, chatHistory: { noChatHistory: 'Nothing', active: 'Open now' } };
    const { getByTestId, findByTestId } = render(
      <StringsContext.Provider value={strings}>
        <DefaultHeader
          connected
          messages={[]}
          currentChatId="open"
          availableAgents={[]}
          defaultAgent={null}
          selectedAgent={null}
          onListChats={async () => [listed('open', 'Open chat', new Date())]}
        />
      </StringsContext.Provider>
    );

    fireEvent.click(getByTestId('chat-history-dropdown-button'));

    expect(await findByTestId('chat-history-group')).toHaveTextContent('TodayOpen chatOpen now');
  });
});
