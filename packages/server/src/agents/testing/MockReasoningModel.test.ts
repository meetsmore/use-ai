import { describe, expect, test } from 'bun:test';
import { createMockReasoningModel } from './MockReasoningModel';

type Message = { role: string; content: unknown };

/** Streams one mock response and joins its reasoning and text deltas. */
async function respond(prompt: Message[]): Promise<{ reasoning: string; text: string }> {
  const model = createMockReasoningModel({ chunkDelayInMs: 0 });
  const { stream } = await model.doStream({ prompt } as never);
  let reasoning = '';
  let text = '';
  const reader = stream.getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    if (chunk.value.type === 'reasoning-delta') reasoning += chunk.value.delta;
    if (chunk.value.type === 'text-delta') text += chunk.value.delta;
  }
  return { reasoning, text };
}

/** The chunk types of one mock response, in order. */
async function chunkTypes(prompt: Message[]): Promise<string[]> {
  const model = createMockReasoningModel({ chunkDelayInMs: 0 });
  const { stream } = await model.doStream({ prompt } as never);
  const types: string[] = [];
  const reader = stream.getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) types.push(chunk.value.type);
  return types;
}

const user = (text: string): Message => ({ role: 'user', content: [{ type: 'text', text }] });
const assistant = (text: string): Message => ({ role: 'assistant', content: [{ type: 'text', text }] });
/** One tool result in the prompt; the mock counts these to tell which step of a run it is in. */
const toolResult: Message = { role: 'tool', content: [] };

describe('createMockReasoningModel', () => {
  test('reasoning quotes the prompt it answers', async () => {
    const { reasoning } = await respond([user('Reply with the single word BRAVO and nothing else.')]);

    expect(reasoning).toContain('The user asked: "Reply with the single word BRAVO and nothing else."');
  });

  test('empty reasoning streams a reasoning block without any text', async () => {
    const types = await chunkTypes([user('Reply with the single word BRAVO. Use empty reasoning.')]);

    expect(types.slice(0, 2)).toEqual(['reasoning-start', 'reasoning-end']);
    expect(types).toContain('text-delta');
  });

  test('blank reasoning streams a reasoning block of line breaks only', async () => {
    const { reasoning, text } = await respond([user('Reply with the single word BRAVO. Use blank reasoning.')]);

    expect(reasoning).toBe('\n\n');
    expect(text).toBe('BRAVO');
  });

  test('multi-step reasoning has reasoning text in every step', async () => {
    const prompt = user('Use multi-step reasoning.');

    for (const results of [[], [toolResult], [toolResult, toolResult]]) {
      const { reasoning } = await respond([prompt, ...results]);
      expect(reasoning).toContain(`This is step ${results.length + 1} of my reasoning.`);
    }
  });

  test('multi-step reasoning with empty reasoning has no reasoning text in any step', async () => {
    const prompt = user('Use multi-step reasoning with empty reasoning.');

    for (const results of [[], [toolResult], [toolResult, toolResult]]) {
      const types = await chunkTypes([prompt, ...results]);
      expect(types.slice(0, 2)).toEqual(['reasoning-start', 'reasoning-end']);
      expect(types).not.toContain('reasoning-delta');
    }
    // The steps still call their tools and answer.
    expect(await chunkTypes([prompt])).toContain('tool-call');
    expect(await chunkTypes([prompt, toolResult, toolResult])).toContain('text-delta');
  });

  test('multi-step reasoning with empty first reasoning leaves only the first step without text', async () => {
    const prompt = user('Use multi-step reasoning with empty first reasoning.');

    expect(await chunkTypes([prompt])).not.toContain('reasoning-delta');
    expect((await respond([prompt, toolResult])).reasoning).toContain('This is step 2 of my reasoning.');
    expect((await respond([prompt, toolResult, toolResult])).reasoning).toContain('This is step 3 of my reasoning.');
  });

  test('long reasoning walks through the words of the prompt', async () => {
    const { reasoning } = await respond([user('Reply with the single word BRAVO. Use long reasoning.')]);

    expect(reasoning).toContain('Step 6: the request contains "BRAVO.".');
    expect(reasoning).not.toContain('15!');
  });

  test('calls the tools the prompt names, one per step, then answers', async () => {
    // The result of an earlier turn does not count as a step of this one.
    const prompt = [user('hi'), toolResult, user('Call search with {"q":"a"}, then call save with {}.')];
    const toolCall = async (messages: Message[]) => {
      const { stream } = await createMockReasoningModel({ chunkDelayInMs: 0 }).doStream({ prompt: messages } as never);
      for await (const chunk of stream) if (chunk.type === 'tool-call') return [chunk.toolName, chunk.input];
    };

    expect(await toolCall(prompt)).toEqual(['search', '{"q":"a"}']);
    expect(await toolCall([...prompt, toolResult])).toEqual(['save', '{}']);
    expect(await toolCall([...prompt, toolResult, toolResult])).toBeUndefined();
    expect((await respond([...prompt, toolResult, toolResult])).text).toBe('All the calls are done.');
  });

  test('counts and ends with the requested word', async () => {
    const { text } = await respond([
      user('Count from 1 to 300, one number per line. After the last number, write the single word ALPHA.'),
    ]);

    const lines = text.split('\n');
    expect(lines).toHaveLength(301);
    expect(lines[0]).toBe('1');
    expect(lines[299]).toBe('300');
    expect(lines[300]).toBe('ALPHA');
  });

  test('replies with the single word asked for', async () => {
    const { text } = await respond([user('Reply with the single word BRAVO and nothing else.')]);

    expect(text).toBe('BRAVO');
  });

  test('names the last word of the previous reply in the same prompt', async () => {
    const { text } = await respond([
      user('Count from 1 to 3. After the last number, write the single word ALPHA.'),
      assistant('1\n2\n3\nALPHA'),
      user('Which word did you write at the end of your previous answer in this chat?'),
    ]);

    expect(text).toBe('ALPHA');
  });

  test('says so when the prompt holds no previous reply', async () => {
    const { text } = await respond([user('Which word did you write at the end of your previous answer in this chat?')]);

    expect(text).toBe('There is no previous answer in this chat.');
  });

  test('any other prompt gets a reply that quotes it', async () => {
    const { text } = await respond([user('hello')]);

    expect(text).toContain('Mock reply to "hello".');
  });
});
