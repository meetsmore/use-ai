import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { defineTool, type ToolsDefinition } from '../defineTool';
import type { ChatStreamingPart, ChatToolCallPart } from '../hooks/useServerEvents';
import { defaultStrings } from '../theme';
import { getAnswerSegments, getToolCallText } from './toolCallRows';

const searchJobs = defineTool(
  'Search jobs',
  z.object({ purpose: z.string() }),
  () => {},
  { callLabel: (input) => input.purpose },
);

function call(overrides: Partial<ChatToolCallPart> = {}): ChatToolCallPart {
  return { kind: 'tool_call', toolCallId: 'tc1', name: 'searchJobs', args: '{"purpose":"Search open jobs"}', status: 'done', ...overrides };
}

const textOf = (part: ChatToolCallPart, tools: ToolsDefinition = { searchJobs }) =>
  getToolCallText(part, tools, defaultStrings);

describe('getToolCallText', () => {
  it.each([
    ['receiving-args', 'Search open jobs...'],
    ['awaiting-approval', 'Search open jobs...'],
    ['running', 'Search open jobs...'],
    ['done', 'Search open jobs'],
    ['error', 'Search open jobs (failed)'],
    ['rejected', 'Search open jobs (denied)'],
    ['aborted', 'Search open jobs (stopped)'],
  ] as const)('puts the phrase from the arguments into the text for %s', (status, text) => {
    expect(textOf(call({ status }))).toBe(text);
  });

  it('lets a language put the phrase anywhere in the sentence', () => {
    const strings = {
      ...defaultStrings,
      toolCall: { ...defaultStrings.toolCall, running: '{label}しています', error: '「{label}」できませんでした' },
    };
    const args = '{"purpose":"仕事を検索"}';
    expect(getToolCallText(call({ status: 'running', args }), { searchJobs }, strings)).toBe('仕事を検索しています');
    expect(getToolCallText(call({ status: 'error', args }), { searchJobs }, strings)).toBe('「仕事を検索」できませんでした');
  });

  it('finds a tool registered with a useAI id under its prefixed name', () => {
    expect(textOf(call({ name: 'Row 1_searchJobs' }), { 'Row 1_searchJobs': searchJobs })).toBe('Search open jobs');
  });

  it.each([
    ['still arriving', '{"purpose":"Search op'],
    ['empty', ''],
    ['of an older shape', '{"query":"open"}'],
    ['a blank phrase', '{"purpose":"  "}'],
  ])('uses the fallback for arguments that are %s', (_name, args) => {
    expect(textOf(call({ args }))).toBe('Run an action');
  });

  it('uses the fallback when the label throws or is not text', () => {
    const throws = defineTool('T', () => {}, { callLabel: () => { throw new Error('app bug'); } });
    const notText = defineTool('T', () => {}, { callLabel: () => 42 as unknown as string });
    expect(textOf(call({ args: '{}' }), { searchJobs: throws })).toBe('Run an action');
    expect(textOf(call({ args: '{}' }), { searchJobs: notText })).toBe('Run an action');
  });

  it('uses the title of the tool, or the one the server sent with the call', () => {
    const titled = defineTool('T', () => {}, { annotations: { title: 'Search jobs' } });
    expect(textOf(call(), { searchJobs: titled })).toBe('Search jobs');
    expect(textOf(call({ title: 'Look up docs', status: 'error' }), {})).toBe('Look up docs (failed)');
  });

  it('keeps the title the call was made with when another tool now has the name', () => {
    const other = defineTool('T', () => {}, { annotations: { title: 'Save customer' } });
    expect(textOf(call({ name: 'save', title: 'Save invoice' }), { save: other })).toBe('Save invoice');
  });

  it('never shows the name of a tool it knows nothing about', () => {
    for (const name of ['mcp_internal_lookup', 'constructor']) {
      expect(textOf(call({ name }), {})).toBe('Run an action');
    }
  });

  it('keeps "$" in the phrase as it is', () => {
    expect(textOf(call({ args: '{"purpose":"Find $& under $100"}' }))).toBe('Find $& under $100');
  });
});

describe('getAnswerSegments', () => {
  const shape = (parts: ChatStreamingPart[], tools: ToolsDefinition = {}) =>
    getAnswerSegments(parts, tools).map((segment) => [segment.key, segment.kind === 'text' ? segment.text : segment.part.name]);

  it('keeps text and calls in the order they happened, one row per call', () => {
    expect(shape([
      { kind: 'text', text: 'First.' },
      call({ toolCallId: 'a' }),
      call({ toolCallId: 'b' }),
      { kind: 'reasoning', text: 'Hmm.' },
      { kind: 'text', text: 'Then.' },
      call({ toolCallId: 'c' }),
    ])).toEqual([
      ['text-0', 'First.'],
      ['tool-a', 'searchJobs'],
      ['tool-b', 'searchJobs'],
      ['text-1', 'Then.'],
      ['tool-c', 'searchJobs'],
    ]);
  });

  it('skips a text part that has not received anything yet', () => {
    expect(shape([{ kind: 'text', text: '' }, call(), { kind: 'text', text: 'A' }])).toEqual([
      ['tool-tc1', 'searchJobs'],
      ['text-0', 'A'],
    ]);
  });

  it('does not cut the text at a call without a row', () => {
    const hidden = defineTool('Ask', () => {}, { callLabel: false });
    expect(shape([{ kind: 'text', text: 'A' }, call(), { kind: 'text', text: 'B' }], { searchJobs: hidden }))
      .toEqual([['text-0', 'A\n\nB']]);
  });
});
