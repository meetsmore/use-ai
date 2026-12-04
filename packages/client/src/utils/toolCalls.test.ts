import { describe, it, expect } from 'bun:test';
import { getToolCallStatus, getTurnParts } from './toolCalls';
import type { PersistedMessage } from '../providers/chatRepository/types';

describe('getToolCallStatus', () => {
  it.each([
    ['{"aborted":true,"reason":"Cancelled by user before tool finished"}', 'aborted'],
    ['{"rejected":true,"reason":"No"}', 'rejected'],
    ['{"error":"Not found"}', 'error'],
    ['{"error":true,"message":"MCP confirmation execution failed"}', 'error'],
    ['{"success":false}', 'error'],
    ['{"data":[1],"error":null}', 'done'],
    ['{"error":false}', 'done'],
    ['{"success":true}', 'done'],
    ['"hi"', 'done'],
    ['[1,2]', 'done'],
    ['not json', 'done'],
  ])('reads %s as %s', (result, status) => {
    expect(getToolCallStatus(result)).toBe(status as ReturnType<typeof getToolCallStatus>);
  });
});

describe('getTurnParts', () => {
  const at = new Date(0);
  const call = (id: string, name: string, args: string) => ({ id, type: 'function' as const, function: { name, arguments: args } });

  it('rebuilds a turn in the order the run streamed it, with each call\'s status and result', () => {
    const turn: PersistedMessage[] = [
      {
        id: 'a1', role: 'assistant', content: 'Checking.', createdAt: at,
        reasoningParts: [{ text: 'Need the time.' }],
        toolCalls: [call('tc1', 'getTime', '{}'), call('tc2', 'deleteAll', '{}')],
      },
      { id: 't1', role: 'tool', content: '{"time":"noon"}', toolCallId: 'tc1', createdAt: at },
      { id: 't2', role: 'tool', content: '{"rejected":true}', toolCallId: 'tc2', createdAt: at },
      { id: 'a2', role: 'assistant', content: 'It is noon.', createdAt: at },
    ];

    expect(getTurnParts(turn)).toEqual([
      { kind: 'reasoning', text: 'Need the time.' },
      { kind: 'text', text: 'Checking.', messageId: 'a1' },
      { kind: 'tool_call', toolCallId: 'tc1', name: 'getTime', args: '{}', status: 'done', result: '{"time":"noon"}' },
      { kind: 'tool_call', toolCallId: 'tc2', name: 'deleteAll', args: '{}', status: 'rejected', result: '{"rejected":true}' },
      { kind: 'text', text: 'It is noon.', messageId: 'a2' },
    ]);
  });

  it('skips reasoning stored without text (kept only for its encrypted value)', () => {
    const turn: PersistedMessage[] = [
      {
        id: 'a1', role: 'assistant', content: 'It is noon.', createdAt: at,
        reasoningParts: [{ text: '', encryptedValue: '{}' }, { text: '\n\n' }, { text: 'Need the time.' }],
      },
    ];

    expect(getTurnParts(turn)).toEqual([
      { kind: 'reasoning', text: 'Need the time.' },
      { kind: 'text', text: 'It is noon.', messageId: 'a1' },
    ]);
  });

  it('skips empty reasoning in any step and keeps the order of the rest', () => {
    const turn: PersistedMessage[] = [
      {
        id: 'a1', role: 'assistant', content: '', createdAt: at,
        reasoningParts: [{ text: '', encryptedValue: '{}' }],
        toolCalls: [call('tc1', 'getTime', '{}')],
      },
      { id: 't1', role: 'tool', content: '{"time":"noon"}', toolCallId: 'tc1', createdAt: at },
      {
        id: 'a2', role: 'assistant', content: 'Adding.', createdAt: at,
        reasoningParts: [{ text: 'Now the sum.' }, { text: ' ', encryptedValue: '{}' }],
        toolCalls: [call('tc2', 'add', '{}')],
      },
      { id: 't2', role: 'tool', content: '{"sum":3}', toolCallId: 'tc2', createdAt: at },
      { id: 'a3', role: 'assistant', content: 'It is noon.', createdAt: at, reasoningParts: [{ text: '' }] },
    ];

    expect(getTurnParts(turn).map(part => part.kind === 'tool_call' ? part.toolCallId : `${part.kind}:${part.text}`)).toEqual([
      'tc1',
      'reasoning:Now the sum.',
      'text:Adding.',
      'tc2',
      'text:It is noon.',
    ]);
  });

  it('gives no reasoning part for a turn whose reasoning is all empty', () => {
    const turn: PersistedMessage[] = [
      { id: 'a1', role: 'assistant', content: 'It is noon.', createdAt: at, reasoningParts: [{ text: '' }, { text: '\n\n' }, { text: ' \t' }] },
    ];

    expect(getTurnParts(turn)).toEqual([{ kind: 'text', text: 'It is noon.', messageId: 'a1' }]);
  });

  it('reads a saved result without content (chats saved before null was recorded) as an empty result', () => {
    const turn = [
      { id: 'a1', role: 'assistant', content: '', createdAt: at, toolCalls: [call('tc1', 'logout', '{}')] },
      { id: 't1', role: 'tool', toolCallId: 'tc1', createdAt: at },
    ] as unknown as PersistedMessage[];
    expect(getTurnParts(turn)).toEqual([
      { kind: 'tool_call', toolCallId: 'tc1', name: 'logout', args: '{}', status: 'done', result: '' },
    ]);
  });

  it('reads a call with no result as aborted', () => {
    const turn: PersistedMessage[] = [
      { id: 'a1', role: 'assistant', content: '', createdAt: at, toolCalls: [call('tc1', 'ask', '{}')] },
    ];
    expect(getTurnParts(turn)).toEqual([
      { kind: 'tool_call', toolCallId: 'tc1', name: 'ask', args: '{}', status: 'aborted' },
    ]);
  });
});
