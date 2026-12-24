import { test, expect, type Page } from '@playwright/test';

/**
 * One row per tool call in the answer, where the call was made, the same while
 * the answer streams, once it is saved and after a reload.
 *
 * Uses the mock agent, which calls the tools a prompt names with
 * `call T with {...}`. No provider key is needed.
 *
 * Run with:
 *   USE_AI_ENABLE_MOCK_AGENT=true bunx playwright test -c playwright.mock.config.ts test/tool-call-rows.e2e.test.ts
 */

const rows = (page: Page) => page.getByTestId('tool-call-rows-chat').getByTestId('tool-call-row');

async function openPage(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Tool Call Rows' }).click();
  await expect(page.getByTestId('chat-input')).toBeEnabled({ timeout: 10000 });
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('chat-input').fill(text);
  await page.getByTestId('chat-input').press('Enter');
}

test.describe('Tool call rows', () => {
  test.beforeEach(async ({ page }) => {
    if (!process.env.USE_AI_ENABLE_MOCK_AGENT) {
      console.log('Skipping mock agent test: USE_AI_ENABLE_MOCK_AGENT not set');
      test.skip();
    }
    await page.goto('/');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await openPage(page);
  });

  test('every status gets its row, also after a reload', async ({ page }) => {
    await send(page, [
      'call searchJobs with {"purpose":"Search open jobs"}',
      'call archiveJob with {"purpose":"Archive the kitchen repair"}',
      'call askUser with {"text":"Delete it instead?"}',
      'call deleteJob with {}',
      'call refresh with {}',
      'call addNumbers with {"a":1,"b":2}',
    ].join(', '));

    // As shown: the spinner has a <style> in its text content.
    await expect(rows(page)).toHaveText(['Search open jobs...'], { useInnerText: true });
    await expect(rows(page).first()).toHaveAttribute('data-status', 'running');

    // The question draws its own card and has no row.
    await page.getByTestId('question-card').getByRole('button', { name: 'Yes' }).click({ timeout: 15000 });
    await expect(rows(page)).toHaveCount(3);
    await page.getByTestId('reject-tool-button').click({ timeout: 15000 });

    const expected = [
      'Search open jobs',
      'Archive the kitchen repair (failed)',
      'Delete the job (denied)',
      'Run an action',
      'Add two numbers',
    ];
    const answer = page.getByTestId('chat-message-assistant');
    await expect(answer).toContainText('All the calls are done.', { timeout: 15000 });
    await expect(rows(page)).toHaveText(expected);
    // Each call sits between the texts of its step and the next one.
    const lines = await answer.locator('p, [data-testid="tool-call-row"]').allInnerTexts();
    expect(lines.slice(0, 4)).toEqual(['Step 1 of 6.', expected[0], 'Step 2 of 6.', expected[1]]);

    await page.reload();
    await openPage(page);
    await expect(rows(page)).toHaveText(expected);
  });

  test('a stopped run marks the call it stopped', async ({ page }) => {
    await send(page, 'call searchJobs with {"purpose":"Search open jobs"}');
    await expect(rows(page).first()).toHaveAttribute('data-status', 'running');
    await page.getByTestId('chat-stop-button').click();

    await expect(rows(page)).toHaveText(['Search open jobs (stopped)']);
  });
});
