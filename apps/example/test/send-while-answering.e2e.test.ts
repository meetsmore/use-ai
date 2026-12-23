import { test, expect, type Page } from '@playwright/test';

/**
 * Sending a message while an answer is in progress stops that answer and sends the message.
 *
 * Uses the mock agent, whose "count from N to M" streams a long answer and whose "previous answer"
 * replies with the last word of the answer it was given as history. No provider key is needed.
 *
 * Run with:
 *   USE_AI_ENABLE_MOCK_AGENT=true bunx playwright test -c playwright.mock.config.ts test/send-while-answering.e2e.test.ts
 */

const LONG_ANSWER = 'Count from 1 to 900';
const STOPPED = 'Generation stopped. You can continue the conversation.';

async function pickMockAgent(page: Page): Promise<void> {
  // With other agents configured the mock has to be picked; alone it is the default.
  const agentSelector = page.getByTestId('agent-selector');
  if (await agentSelector.isVisible()) {
    await agentSelector.click();
    await page.getByTestId('agent-option').filter({ hasText: 'Mock' }).click();
  }
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('chat-input').fill(text);
  await page.getByTestId('chat-input').press('Enter');
}

/** Waits until the answer in progress shows `text`. */
async function expectStreaming(page: Page, text: string): Promise<void> {
  await expect(page.getByTestId('chat-message-assistant-streaming')).toContainText(text, { timeout: 15000 });
}

/** The messages and notices of the chat in the order they are drawn, as "user: ...", "assistant: ..." and "info: ...". */
async function transcript(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid="chat-message-user"], [data-testid="chat-message-assistant"], [data-testid="chat-message-info"]')
    .evaluateAll((nodes) => nodes.map((node) =>
      `${node.getAttribute('data-testid')!.replace('chat-message-', '')}: ${node.textContent ?? ''}`));
}

async function expectStoppedThenAnswered(page: Page, next: string, answer: string): Promise<void> {
  const messages = await transcript(page);
  expect(messages).toHaveLength(5);
  expect(messages[0]).toContain(`user: ${LONG_ANSWER}`);
  expect(messages[1]).toContain('assistant: 1\n2\n3');
  expect(messages[2]).toContain(`info: ${STOPPED}`);
  expect(messages[3]).toContain(`user: ${next}`);
  expect(messages[4]).toContain(answer);
}

test.describe('Send while an answer is in progress', () => {
  test('Enter stops the answer, then sends the message', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('ai-button').click();
    await pickMockAgent(page);
    await send(page, LONG_ANSWER);
    await expectStreaming(page, '12');

    const next = 'Reply with the single word BRAVO';
    await page.getByTestId('chat-input').fill(next);
    // The draft does not replace the stop button.
    await expect(page.getByTestId('chat-stop-button')).toBeVisible();
    await expect(page.getByTestId('chat-send-button')).toHaveCount(0);

    // Enter that confirms an IME conversion (Japanese, for example) does not stop the answer.
    await page.getByTestId('chat-input').dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
    const soFar = Number((await page.getByTestId('chat-message-assistant-streaming').innerText()).trim().split(/\s+/).pop());
    await expectStreaming(page, String(soFar + 20));

    await page.getByTestId('chat-input').press('Enter');

    await expect(page.getByTestId('chat-message-assistant').last()).toContainText('BRAVO', { timeout: 15000 });
    await expect(page.getByTestId('chat-send-button')).toBeVisible();
    await expect(page.getByTestId('chat-input')).toHaveValue('');
    await expectStoppedThenAnswered(page, next, 'BRAVO');

    // The same from storage, and the chat goes on from there.
    await page.reload();
    await page.getByTestId('ai-button').click();
    await expect(page.getByTestId('chat-message-user')).toHaveCount(2);
    await expectStoppedThenAnswered(page, next, 'BRAVO');
    await send(page, 'What was the previous answer?');
    await expect(page.getByTestId('chat-message-user')).toHaveCount(3);
    await expect(page.getByTestId('chat-message-assistant').last()).toContainText('BRAVO', { timeout: 15000 });
  });

  test('the new answer streams and can be stopped as any other', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('ai-button').click();
    await pickMockAgent(page);
    await send(page, LONG_ANSWER);
    await expectStreaming(page, '12');
    await send(page, 'Count from 1000 to 1900');
    await expectStreaming(page, '1012');

    await page.getByTestId('chat-stop-button').click();
    await expect(page.getByTestId('chat-send-button')).toBeVisible();
    await expect(page.getByTestId('chat-message-assistant-streaming')).toHaveCount(0);
    await expect(page.getByText(STOPPED)).toHaveCount(2);
  });

  test("the send button is there to tap in 'mod-enter' mode", async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Submit Mode (Enter key)' }).click();
    await page.getByRole('button', { name: /mod-enter/ }).click();
    await pickMockAgent(page);
    await page.getByTestId('chat-input').fill(LONG_ANSWER);
    await page.getByTestId('chat-send-button').click();
    await expectStreaming(page, '12');
    await expect(page.getByTestId('chat-send-button')).toHaveCount(0);

    await page.getByTestId('chat-input').fill('Reply with the single word DELTA');
    await expect(page.getByTestId('chat-stop-button')).toBeVisible();
    await page.getByTestId('chat-send-button').click();
    await expect(page.getByTestId('chat-message-assistant').last()).toContainText('DELTA', { timeout: 15000 });
  });

  test('while attachments are processed: the draft stays, and the stop button works', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'File Transformers', exact: true }).click();
    await pickMockAgent(page);
    await page.getByTestId('file-input').setInputFiles({
      name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4'),
    });
    await send(page, LONG_ANSWER);
    await expect(page.getByText('Processing file...')).toBeVisible();

    // There is no answer to stop yet, so Enter does nothing.
    const next = 'Reply with the single word ECHO';
    await send(page, next);
    await expect(page.getByTestId('chat-input')).toHaveValue(next);

    await page.getByTestId('chat-stop-button').click();
    await expect(page.getByText(STOPPED)).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('chat-message-assistant')).toHaveCount(0);

    await page.getByTestId('chat-input').press('Enter');
    await expect(page.getByTestId('chat-message-assistant').last()).toContainText('ECHO', { timeout: 15000 });
    await expect(page.getByTestId('chat-message-user')).toHaveCount(2);
  });

  test('a run of another chat is not stopped', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('ai-button').click();
    await pickMockAgent(page);
    await send(page, 'Count from 1 to 120');
    await expectStreaming(page, '12');
    await page.getByTestId('new-chat-button').click();
    await expect(page.getByTestId('chat-message-user')).toHaveCount(0);

    await send(page, 'Reply with the single word GOLF');
    await expect(page.getByTestId('chat-stop-button')).toBeVisible();
    await expect(page.getByTestId('chat-input')).toHaveValue('Reply with the single word GOLF');
    await expect(page.getByTestId('chat-message-user')).toHaveCount(0);

    // Once that run is over, the kept text can be sent.
    await page.getByTestId('chat-send-button').click({ timeout: 30000 });
    await expect(page.getByTestId('chat-message-assistant').last()).toContainText('GOLF', { timeout: 15000 });
    await expect(page.getByText(STOPPED)).toHaveCount(0);
  });
});
