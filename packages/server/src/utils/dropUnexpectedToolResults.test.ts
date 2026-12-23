import { describe, test, expect } from 'bun:test';
import type { Message } from '@meetsmore-oss/use-ai-core';
import { dropUnexpectedToolResults } from './dropUnexpectedToolResults';

const call = (...ids: string[]) => ({
  id: 'a',
  role: 'assistant',
  content: '',
  toolCalls: ids.map((id) => ({ id, type: 'function', function: { name: 'save_form', arguments: '{}' } })),
}) as Message;
const result = (toolCallId: string, content = '') => ({ id: 'r', role: 'tool', content, toolCallId }) as Message;
const user = { id: 'u', role: 'user', content: 'Go on' } as Message;

describe('dropUnexpectedToolResults', () => {
  test('returns the same messages when every result answers a call', () => {
    const messages = [user, call('c1', 'c2'), result('c2'), result('c1'), user];
    expect(dropUnexpectedToolResults(messages).messages).toBe(messages);
  });

  test('keeps the first result of a call', () => {
    const first = result('c1', 'first');
    const messages = [call('c1'), first, call('c2'), result('c1', 'second'), result('c2')];
    expect(dropUnexpectedToolResults(messages)).toEqual({
      messages: [call('c1'), first, call('c2'), result('c2')],
      dropped: 1,
    });
  });

  test('drops a result of no call', () => {
    const messages = [call('c1'), result('c1-approval-1'), result('c1')];
    expect(dropUnexpectedToolResults(messages)).toEqual({ messages: [call('c1'), result('c1')], dropped: 1 });
  });

  test('keeps the result of each call when two calls share an id', () => {
    const messages = [call('call_0'), result('call_0'), call('call_0'), result('call_0')];
    expect(dropUnexpectedToolResults(messages).dropped).toBe(0);
  });

  test('reads tool_call_id too', () => {
    const snakeCase = { id: 'r', role: 'tool', content: '', tool_call_id: 'c1' } as unknown as Message;
    expect(dropUnexpectedToolResults([call('c1'), snakeCase, snakeCase]).dropped).toBe(1);
  });
});
