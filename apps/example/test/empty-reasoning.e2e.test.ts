import { test, expect, type Page } from '@playwright/test';

/**
 * A provider can return a reasoning block that carries only its signature: the
 * thinking itself is withheld. The block is stored so the turn can be replayed,
 * but there is nothing to show, so the answer must not get a thinking toggle.
 *
 * Such a block can come alone, next to blocks that do have text, in any step of
 * a run with tool calls, and before or after other answers of the chat. Each
 * test below is one of those mixes.
 *
 * Uses the mock agent, whose "empty reasoning", "blank reasoning" and
 * "empty first reasoning" keywords stream such blocks. No provider key is needed.
 *
 * Run with:
 *   USE_AI_ENABLE_MOCK_AGENT=true bunx playwright test -c playwright.mock.config.ts test/empty-reasoning.e2e.test.ts
 */

type StoredReasoning = { text: string; encryptedValue?: string };

declare global {
  interface Window {
    /** How many times a thinking toggle was added to the page, for any length of time. */
    __thinkingToggles: number;
  }
}

/**
 * Counts every thinking toggle the page ever draws, so one shown only while streaming is caught too.
 * The count starts again at 0 on every load of the page, so after a reload it covers only what was drawn since.
 */
async function countThinkingToggles(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__thinkingToggles = 0;
    new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((node) => {
          if (!(node instanceof Element)) return;
          const selector = '[data-testid="thinking-timeline"], [data-testid="orbit-reasoning"]';
          window.__thinkingToggles += (node.matches(selector) ? 1 : 0) + node.querySelectorAll(selector).length;
        });
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

async function openChat(page: Page): Promise<void> {
  await page.getByTestId('ai-button').click();
  await expect(page.getByTestId('chat-input')).toBeVisible({ timeout: 5000 });

  // With other agents configured the mock has to be picked; alone it is the default.
  const agentSelector = page.getByTestId('agent-selector');
  if (await agentSelector.isVisible()) {
    await agentSelector.click();
    await page.getByTestId('agent-option').filter({ hasText: 'Mock' }).click();
  }
}

/** Sends `text` and waits until the chat holds `replies` finished answers. */
async function ask(page: Page, text: string, replies: number): Promise<void> {
  const input = page.getByTestId('chat-input');
  await input.fill(text);
  await input.press('Enter');
  await expect(page.getByTestId('chat-message-assistant')).toHaveCount(replies, { timeout: 30000 });
  await expect(page.getByTestId('chat-message-assistant-streaming')).toHaveCount(0);
  await expect(page.getByTestId('chat-send-button')).toBeVisible({ timeout: 10000 });
}

/** The reasoning blocks stored for the chat, in order, over every assistant message. */
async function storedReasoning(page: Page): Promise<StoredReasoning[]> {
  return page.evaluate(() => {
    const ids: string[] = JSON.parse(localStorage.getItem('use-ai:chat-index') ?? '[]');
    const chat = JSON.parse(localStorage.getItem(`use-ai:chat:${ids[0]}`) ?? '{"messages":[]}');
    return (chat.messages as Array<{ role: string; reasoningParts?: StoredReasoning[] }>)
      .filter((message) => message.role === 'assistant')
      .flatMap((message) => message.reasoningParts ?? []);
  });
}

/** Opens every thinking toggle and returns what each one shows. */
async function openThinking(page: Page): Promise<string[]> {
  const toggles = page.getByTestId('thinking-toggle');
  const count = await toggles.count();
  for (let index = 0; index < count; index++) await toggles.nth(index).click();
  // A toggle must never open onto nothing.
  await expect(page.getByTestId('thinking-content')).toHaveCount(count);
  return page.getByTestId('thinking-content').allTextContents();
}

test.describe('Empty reasoning block', () => {
  test.beforeEach(async ({ page }) => {
    if (!process.env.USE_AI_ENABLE_MOCK_AGENT) {
      console.log('Skipping mock agent test: USE_AI_ENABLE_MOCK_AGENT not set');
      test.skip();
    }

    await page.goto('/');
    await page.evaluate(() => {
      localStorage.clear();
    });
    await countThinkingToggles(page);
    await page.reload();
  });

  test('an answer whose reasoning has no text shows no thinking toggle, while streaming, once saved and after a reload', async ({ page }) => {
    await openChat(page);
    await ask(page, 'Reply with the single word BRAVO. Use empty reasoning.', 1);

    const answers = page.getByTestId('chat-message-assistant');
    await expect(answers.first()).toContainText('BRAVO');
    await expect(page.getByTestId('thinking-timeline')).toHaveCount(0);
    expect(await page.evaluate(() => window.__thinkingToggles)).toBe(0);

    // The block is still stored, with its signature, to replay the turn.
    const stored = await storedReasoning(page);
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toBe('');
    expect(stored[0].encryptedValue).toBeTruthy();

    // The saved chat is drawn from storage after a reload.
    await page.reload();
    await page.getByTestId('ai-button').click();
    await expect(answers).toHaveCount(1, { timeout: 10000 });
    await expect(answers.first()).toContainText('BRAVO');
    await expect(page.getByTestId('thinking-timeline')).toHaveCount(0);
    expect(await page.evaluate(() => window.__thinkingToggles)).toBe(0);
  });

  test('an answer whose reasoning is only line breaks shows no thinking toggle', async ({ page }) => {
    await openChat(page);
    await ask(page, 'Reply with the single word BRAVO. Use blank reasoning.', 1);

    await expect(page.getByTestId('chat-message-assistant').first()).toContainText('BRAVO');
    await expect(page.getByTestId('thinking-timeline')).toHaveCount(0);
    expect(await page.evaluate(() => window.__thinkingToggles)).toBe(0);

    // Stored as it came: the text is replayed to the provider byte for byte.
    const stored = await storedReasoning(page);
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toBe('\n\n');
  });

  test('a later answer that does reason gets its toggle, and only that one', async ({ page }) => {
    await openChat(page);
    await ask(page, 'Reply with the single word BRAVO. Use empty reasoning.', 1);
    await ask(page, 'Reply with the single word CHARLIE.', 2);

    const answers = page.getByTestId('chat-message-assistant');
    await expect(answers.nth(1)).toContainText('CHARLIE');
    await expect(page.getByTestId('thinking-timeline')).toHaveCount(1);
    await expect(answers.nth(0).getByTestId('thinking-timeline')).toHaveCount(0);
    await expect(answers.nth(1).getByTestId('thinking-timeline')).toBeVisible();
    expect(await openThinking(page)).toEqual([expect.stringContaining('Reply with the single word CHARLIE.')]);
  });

  test('an earlier answer keeps its toggle, and the chat goes on after the empty block is replayed', async ({ page }) => {
    await openChat(page);
    await ask(page, 'Reply with the single word ALPHA.', 1);
    await ask(page, 'Reply with the single word BRAVO. Use empty reasoning.', 2);
    // This run is sent the whole chat, the block without text included.
    await ask(page, 'Which word did you write at the end of your previous answer in this chat?', 3);

    const answers = page.getByTestId('chat-message-assistant');
    await expect(answers.nth(2)).toContainText('BRAVO');
    await expect(page.getByTestId('chat-message-info')).toHaveCount(0);
    await expect(answers.nth(0).getByTestId('thinking-timeline')).toBeVisible();
    await expect(answers.nth(1).getByTestId('thinking-timeline')).toHaveCount(0);
    await expect(answers.nth(2).getByTestId('thinking-timeline')).toBeVisible();

    const stored = await storedReasoning(page);
    expect(stored.map((block) => block.text === '')).toEqual([false, true, false]);
    expect(stored.every((block) => block.encryptedValue)).toBe(true);
  });

  test('a run with tool calls whose every reasoning block is empty shows no thinking toggle', async ({ page }) => {
    await openChat(page);
    await ask(page, 'Use multi-step reasoning with empty reasoning.', 1);

    await expect(page.getByTestId('chat-message-assistant').first()).toContainText('42 + 58 = 100');
    await expect(page.getByTestId('thinking-timeline')).toHaveCount(0);
    expect(await page.evaluate(() => window.__thinkingToggles)).toBe(0);

    // One block per step, all kept.
    const stored = await storedReasoning(page);
    expect(stored.map((block) => block.text)).toEqual(['', '', '']);
    expect(stored.every((block) => block.encryptedValue)).toBe(true);

    await page.reload();
    await page.getByTestId('ai-button').click();
    await expect(page.getByTestId('chat-message-assistant')).toHaveCount(1, { timeout: 10000 });
    await expect(page.getByTestId('thinking-timeline')).toHaveCount(0);
  });

  test('a run with tool calls whose first reasoning block is empty shows the reasoning of the other steps', async ({ page }) => {
    await openChat(page);
    await ask(page, 'Use multi-step reasoning with empty first reasoning.', 1);

    await expect(page.getByTestId('chat-message-assistant').first()).toContainText('42 + 58 = 100');
    await expect(page.getByTestId('thinking-timeline')).toHaveCount(1);

    const [thinking] = await openThinking(page);
    expect(thinking).not.toContain('This is step 1 of my reasoning.');
    expect(thinking.startsWith('This is step 2 of my reasoning.')).toBe(true);
    expect(thinking).toContain('This is step 3 of my reasoning.');

    const stored = await storedReasoning(page);
    expect(stored.map((block) => block.text === '')).toEqual([true, false, false]);

    // The same after the chat is drawn from storage.
    await page.reload();
    await page.getByTestId('ai-button').click();
    await expect(page.getByTestId('chat-message-assistant')).toHaveCount(1, { timeout: 10000 });
    await expect(page.getByTestId('thinking-timeline')).toHaveCount(1);
    expect(await openThinking(page)).toEqual([thinking]);
  });

  test('custom message slots get no empty reasoning part, while streaming or once saved', async ({ page }) => {
    await page.getByRole('button', { name: 'Component Slots Demo' }).click();
    await expect(page.getByTestId('custom-slots-demo-page')).toBeVisible();
    const composer = page.getByTestId('orbit-composer').locator('textarea');
    await expect(composer).toBeEnabled({ timeout: 10000 });

    const answers = page.getByTestId('orbit-chat').locator('.orbit-message:not(.is-user)[data-testid="orbit-message"]');

    await composer.fill('Reply with the single word BRAVO. Use empty reasoning.');
    await composer.press('Enter');
    await expect(answers).toHaveCount(1, { timeout: 30000 });
    await expect(answers.first()).toContainText('BRAVO');
    await expect(page.getByTestId('orbit-reasoning')).toHaveCount(0);
    expect(await page.evaluate(() => window.__thinkingToggles)).toBe(0);

    await composer.fill('Use multi-step reasoning with empty first reasoning.');
    await composer.press('Enter');
    await expect(answers).toHaveCount(2, { timeout: 30000 });
    await expect(answers.nth(1)).toContainText('42 + 58 = 100');
    // Steps 2 and 3 reasoned; step 1 did not.
    await expect(answers.nth(1).getByTestId('orbit-reasoning')).toHaveCount(2);
    await expect(answers.nth(1)).not.toContainText('This is step 1 of my reasoning.');
  });
});
