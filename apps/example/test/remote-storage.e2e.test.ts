import { test, expect, type Page } from '@playwright/test';

/**
 * A chat repository backed by an API is slow and can fail. These tests use the Remote Chat
 * Storage page, whose repository waits before every call and can be told to fail saves, and
 * check what the user sees and what is stored.
 *
 * Uses the mock agent: "reply with the single word W" is answered with W. No provider key is needed.
 *
 * Run with:
 *   bunx playwright test -c playwright.mock.config.ts test/remote-storage.e2e.test.ts
 */

type StoredMessage = { role: string; content: unknown };
type StoredChat = { id: string; messages: StoredMessage[]; metadata?: Record<string, unknown>; updatedAt: string };
type Settings = { delayMs?: number; failSaves?: boolean; failLoads?: boolean; initialChat?: 'latest' | 'new' };

/** The chats the simulated API holds for an account, most recently updated first. */
async function storedChats(page: Page, account: 'alice' | 'bob'): Promise<StoredChat[]> {
  return page.evaluate((key) => {
    const chats: Record<string, { updatedAt: string }> = JSON.parse(localStorage.getItem(key) ?? '{}');
    return Object.values(chats).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, `demo-remote:${account}`) as Promise<StoredChat[]>;
}

const contents = (chat: StoredChat) => chat.messages.map(message => message.content);

/** Puts a finished chat into the simulated API, as if it had been saved in an earlier session. */
async function seedChat(page: Page, account: 'alice' | 'bob', id: string, question: string, answer: string): Promise<void> {
  await page.evaluate(({ key, id, question, answer }) => {
    const chats = JSON.parse(localStorage.getItem(key) ?? '{}');
    const at = new Date(Date.now() - 60_000).toISOString();
    chats[id] = {
      id,
      title: question,
      createdAt: at,
      updatedAt: at,
      messages: [
        { id: `${id}-q`, role: 'user', content: question, createdAt: at },
        { id: `${id}-a`, role: 'assistant', content: answer, createdAt: at },
      ],
    };
    localStorage.setItem(key, JSON.stringify(chats));
  }, { key: `demo-remote:${account}`, id, question, answer });
}

/** Loads the app with empty storage and the given settings of the simulated API. */
async function startFresh(page: Page, settings: Settings, seed?: () => Promise<void>): Promise<void> {
  await page.goto('/');
  await page.evaluate((value) => {
    localStorage.clear();
    localStorage.setItem('demo-remote:settings', JSON.stringify(value));
  }, settings);
  await seed?.();
  await page.reload();
}

async function openPage(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Remote Chat Storage' }).click();
  await expect(page.getByTestId('remote-connected')).toHaveText('true', { timeout: 10000 });
}

async function openReadyPage(page: Page): Promise<void> {
  await openPage(page);
  await expect(page.getByTestId('remote-chat-status')).toHaveText('ready', { timeout: 10000 });

  // With other agents configured the mock has to be picked; alone it is the default.
  const agentSelector = page.getByTestId('remote-chat').getByTestId('agent-selector');
  if (await agentSelector.isVisible()) {
    await agentSelector.click();
    await page.getByTestId('agent-option').filter({ hasText: 'Mock' }).click();
  }
}

/** The text of the user's messages, without the time shown next to each. */
const userMessages = (page: Page) =>
  page.getByTestId('remote-chat').getByTestId('chat-message-user').getByTestId('chat-message-content');
const answers = (page: Page) => page.getByTestId('remote-chat').getByTestId('chat-message-assistant');

/** Waits until the chat shows `count` finished answers and the run has ended. */
async function expectAnswers(page: Page, count: number): Promise<void> {
  await expect(answers(page)).toHaveCount(count, { timeout: 30000 });
  await expect(page.getByTestId('remote-chat').getByTestId('chat-send-button')).toBeVisible({ timeout: 10000 });
}

async function ask(page: Page, text: string, expectedAnswers: number): Promise<void> {
  const input = page.getByTestId('remote-chat').getByTestId('chat-input');
  await input.fill(text);
  await input.press('Enter');
  await expectAnswers(page, expectedAnswers);
}

test.describe('Remote chat storage', () => {
  test.setTimeout(60000);

  test('keeps the answer on screen and shows a notice when the save fails, and saves it on retry', async ({ page }) => {
    await startFresh(page, { delayMs: 100, failSaves: true });
    await openReadyPage(page);

    await ask(page, 'reply with the single word apple', 1);

    await expect(userMessages(page)).toHaveText(['reply with the single word apple']);
    await expect(answers(page).first()).toContainText('apple');
    await expect(page.getByTestId('chat-save-error')).toBeVisible();
    await expect(page.getByTestId('remote-save-status')).toHaveText('error');
    // Nothing reached the API.
    expect(await storedChats(page, 'alice')).toEqual([]);

    await page.getByTestId('remote-fail-saves').uncheck();
    await page.getByTestId('chat-save-error-retry').click();

    await expect(page.getByTestId('chat-save-error')).toHaveCount(0);
    await expect(page.getByTestId('remote-save-status')).toHaveText('saved');
    await expect(answers(page).first()).toContainText('apple');

    // After a reload the chat comes from the API.
    await page.reload();
    await openReadyPage(page);
    await expect(userMessages(page)).toHaveText(['reply with the single word apple']);
    await expect(answers(page).first()).toContainText('apple');
  });

  test('keeps the answer and the metadata when they are saved right after each other', async ({ page }) => {
    // Slow enough that the save of the answer is still running when the metadata is updated.
    await startFresh(page, { delayMs: 600 });
    await openReadyPage(page);

    await ask(page, 'reply with the single word pear', 1);
    await page.getByTestId('remote-update-metadata').click();
    await ask(page, 'reply with the single word plum', 2);
    await expect(page.getByTestId('remote-save-status')).toHaveText('saved', { timeout: 15000 });

    const [chat] = await storedChats(page, 'alice');
    expect(chat.messages.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(chat.messages[0].content).toBe('reply with the single word pear');
    expect(chat.messages[2].content).toBe('reply with the single word plum');
    expect(chat.metadata).toEqual({ reviewed: true });

    await page.reload();
    await openReadyPage(page);
    await expect(userMessages(page)).toHaveText([
      'reply with the single word pear',
      'reply with the single word plum',
    ]);
    await expect(answers(page)).toHaveCount(2);
    expect((await storedChats(page, 'alice'))[0].metadata).toEqual({ reviewed: true });
  });

  test('starts with a new chat when asked to, and reports when the chat is ready', async ({ page }) => {
    await startFresh(page, { delayMs: 500, initialChat: 'new' }, () =>
      seedChat(page, 'alice', 'alice-earlier', 'an earlier question', 'an earlier answer'));
    await openPage(page);

    // A new chat needs nothing from the repository: it is ready without waiting for it.
    await expect(page.getByTestId('remote-chat-status')).toHaveText('ready', { timeout: 400 });
    await expect(userMessages(page)).toHaveCount(0);

    await ask(page, 'reply with the single word kiwi', 1);
    await expect(page.getByTestId('remote-save-status')).toHaveText('saved', { timeout: 15000 });

    const chats = await storedChats(page, 'alice');
    const earlier = chats.find(chat => chat.id === 'alice-earlier')!;
    const created = chats.find(chat => chat.id !== 'alice-earlier')!;
    expect(contents(earlier)).toEqual(['an earlier question', 'an earlier answer']);
    expect(created.messages[0].content).toBe('reply with the single word kiwi');
  });

  test('a message sent from a timer right after chat.create() goes to the created chat', async ({ page }) => {
    await startFresh(page, { delayMs: 100 }, () =>
      seedChat(page, 'alice', 'alice-earlier', 'an earlier question', 'an earlier answer'));
    await openReadyPage(page);
    await expect(page.getByTestId('remote-current-id')).toHaveText('alice-earlier');

    await page.getByTestId('remote-create-then-send').click();

    // First the new chat with the message: the chat shown before also had one answer.
    await expect(userMessages(page)).toHaveText(['reply with the single word created']);
    await expectAnswers(page, 1);
    await expect(page.getByTestId('remote-save-status')).toHaveText('saved', { timeout: 15000 });

    const chats = await storedChats(page, 'alice');
    const earlier = chats.find(chat => chat.id === 'alice-earlier')!;
    const created = chats.find(chat => chat.id !== 'alice-earlier')!;
    expect(contents(earlier)).toEqual(['an earlier question', 'an earlier answer']);
    expect(created.messages[0].content).toBe('reply with the single word created');
    expect(created.messages.length).toBe(2);
    expect(created.metadata).toEqual({ source: 'remote-storage-page' });
    await expect(page.getByTestId('remote-current-id')).toHaveText(created.id);
  });

  test('changing the repository shows its chats only, sends to it, and keeps what was typed on the page', async ({ page }) => {
    await startFresh(page, { delayMs: 300 }, async () => {
      await seedChat(page, 'alice', 'alice-earlier', 'a question from alice', 'an answer for alice');
      await seedChat(page, 'bob', 'bob-earlier', 'a question from bob', 'an answer for bob');
    });
    await openReadyPage(page);
    await expect(userMessages(page)).toHaveText(['a question from alice']);
    await page.getByTestId('remote-notes').fill('half-written note');

    await page.getByTestId('remote-account-bob').click();

    // Alice's chat is gone at once, before Bob's has arrived.
    await expect(page.getByTestId('remote-chat-status')).toHaveText('initializing');
    await expect(userMessages(page)).toHaveCount(0);
    await expect(page.getByTestId('remote-chat-status')).toHaveText('ready', { timeout: 10000 });
    await expect(userMessages(page)).toHaveText(['a question from bob']);
    await expect(page.getByTestId('remote-chat')).not.toContainText('alice');
    await expect(page.getByTestId('remote-notes')).toHaveValue('half-written note');

    await ask(page, 'reply with the single word melon', 2);
    await expect(page.getByTestId('remote-save-status')).toHaveText('saved', { timeout: 15000 });

    const [bobChat] = await storedChats(page, 'bob');
    expect(contents(bobChat).slice(0, 3)).toEqual([
      'a question from bob',
      'an answer for bob',
      'reply with the single word melon',
    ]);
    const [aliceChat] = await storedChats(page, 'alice');
    expect(contents(aliceChat)).toEqual(['a question from alice', 'an answer for alice']);
  });

  test('changing the repository during a run does not put the run\'s answer into the other repository', async ({ page }) => {
    await startFresh(page, { delayMs: 100 }, async () => {
      await seedChat(page, 'alice', 'alice-earlier', 'a question from alice', 'an answer for alice');
      await seedChat(page, 'bob', 'bob-earlier', 'a question from bob', 'an answer for bob');
    });
    await openReadyPage(page);

    // A long answer, so the run is still streaming when the account changes.
    const input = page.getByTestId('remote-chat').getByTestId('chat-input');
    await input.fill('count from 1 to 300');
    await input.press('Enter');
    await expect(page.getByTestId('remote-chat').getByTestId('chat-stop-button')).toBeVisible({ timeout: 10000 });

    await page.getByTestId('remote-account-bob').click();
    await expect(page.getByTestId('remote-chat-status')).toHaveText('ready', { timeout: 10000 });
    await expect(page.getByTestId('remote-chat').getByTestId('chat-send-button')).toBeVisible({ timeout: 15000 });

    await expect(userMessages(page)).toHaveText(['a question from bob']);
    await expect(answers(page)).toHaveCount(1);
    const [bobChat] = await storedChats(page, 'bob');
    expect(contents(bobChat)).toEqual(['a question from bob', 'an answer for bob']);
    // The question was Alice's and stays in her chat.
    const [aliceChat] = await storedChats(page, 'alice');
    expect(contents(aliceChat)).toEqual(['a question from alice', 'an answer for alice', 'count from 1 to 300']);
  });
});
