import React from 'react';
import { describe, test, expect } from 'bun:test';
import { render } from '@testing-library/react';
import { DefaultMessage } from './DefaultMessage';
import type { ReasoningPart } from '../../types';

function renderAnswer(reasoningParts: ReasoningPart[]) {
  return render(
    <DefaultMessage
      message={{ id: 'a', role: 'assistant', content: 'It is noon.', createdAt: new Date(0), reasoningParts }}
      index={0}
      isLast
      sourceMessages={[]}
      streaming={false}
      streamingParts={[]}
      feedbackEnabled={false}
    />
  );
}

describe('DefaultMessage reasoning', () => {
  test('shows the thinking toggle for a saved answer with reasoning text', () => {
    const { queryByTestId } = renderAnswer([{ text: 'Need the time.' }]);

    expect(queryByTestId('thinking-timeline')).not.toBeNull();
  });

  // A provider can return a reasoning block with only an encrypted value. It is
  // stored to replay the turn, but a toggle that opens onto nothing is noise.
  test('hides the thinking toggle when every saved reasoning block is empty', () => {
    const { queryByTestId } = renderAnswer([{ text: '', encryptedValue: '{}' }, { text: '\n\n' }]);

    expect(queryByTestId('thinking-timeline')).toBeNull();
  });

  test('shows the thinking toggle when an empty block comes with one that has text', () => {
    const { queryByTestId } = renderAnswer([{ text: '', encryptedValue: '{}' }, { text: 'Need the time.' }]);

    expect(queryByTestId('thinking-timeline')).not.toBeNull();
  });

  test('hides the thinking toggle while streaming reasoning that is only whitespace', () => {
    const { queryByTestId } = render(
      <DefaultMessage
        message={{ id: 'a', role: 'assistant', content: '', createdAt: new Date(0) }}
        index={0}
        isLast
        sourceMessages={[]}
        streaming
        streamingParts={[{ kind: 'reasoning', text: '\n\n' }, { kind: 'text', text: 'It is noon.' }]}
        feedbackEnabled={false}
      />
    );

    expect(queryByTestId('thinking-timeline')).toBeNull();
  });
});
