import React from 'react';
import { describe, test, expect, mock } from 'bun:test';
import { fireEvent, render } from '@testing-library/react';
import { StringsContext, ThemeContext, defaultStrings, defaultTheme } from '../../theme';
import { DefaultEmptyState } from './DefaultEmptyState';
import type { ChatEmptyStateSlotProps } from './types';

function renderEmptyState(overrides: Partial<ChatEmptyStateSlotProps> = {}) {
  const onSelectSuggestion = mock((_suggestion: string) => {});
  const result = render(
    <DefaultEmptyState
      suggestions={['First', 'Second']}
      connected
      loading={false}
      onSelectSuggestion={onSelectSuggestion}
      {...overrides}
    />
  );
  return { ...result, onSelectSuggestion };
}

describe('DefaultEmptyState', () => {
  test('shows one heading, without the emoji and the help text', () => {
    const { container, getByTestId } = renderEmptyState({ suggestions: [] });

    expect(getByTestId('chat-empty-heading')).toHaveTextContent(defaultStrings.emptyChat.startConversation);
    expect(container.textContent).toBe(defaultStrings.emptyChat.startConversation);
  });

  test('takes the heading from strings and the colors from the theme', () => {
    const { getByTestId, getAllByTestId } = render(
      <ThemeContext.Provider value={{ ...defaultTheme, textColor: 'rgb(1, 2, 3)', borderColor: 'rgb(4, 5, 6)' }}>
        <StringsContext.Provider
          value={{ ...defaultStrings, emptyChat: { ...defaultStrings.emptyChat, startConversation: 'How can I help?' } }}
        >
          <DefaultEmptyState suggestions={['First']} connected loading={false} onSelectSuggestion={() => {}} />
        </StringsContext.Provider>
      </ThemeContext.Provider>
    );

    expect(getByTestId('chat-empty-heading')).toHaveTextContent('How can I help?');
    expect(getByTestId('chat-empty-heading').style.color).toBe('rgb(1, 2, 3)');
    expect(getAllByTestId('chat-suggestion-button')[0].style.borderColor).toBe('rgb(4, 5, 6)');
  });

  test('selects the clicked suggestion', () => {
    const { getAllByTestId, onSelectSuggestion } = renderEmptyState();

    fireEvent.click(getAllByTestId('chat-suggestion-button')[1]);

    expect(onSelectSuggestion.mock.calls).toEqual([['Second']]);
  });

  test.each([
    ['disconnected', { connected: false }],
    ['loading', { loading: true }],
  ])('disables the suggestions while %s', (_name, props) => {
    const { getAllByTestId, onSelectSuggestion } = renderEmptyState(props);

    const button = getAllByTestId('chat-suggestion-button')[0];
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onSelectSuggestion).not.toHaveBeenCalled();
  });
});
