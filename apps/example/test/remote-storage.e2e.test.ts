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

/**
 * Puts a finished chat into the simulated API, as if it had been saved in an earlier session,
 * `ageMs` ago: the chat with the smallest age is the latest one.
 */
async function seedChat(page: Page, account: 'alice' | 'bob', id: string, question: string, answer: string, ageMs = 60_000): Promise<void> {
  await page.evaluate(({ key, id, question, answer, ageMs }) => {
    const chats = JSON.parse(localStorage.getItem(key) ?? '{}');
    const at = new Date(Date.now() - ageMs).toISOString();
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
  }, { key: `demo-remote:${account}`, id, question, answer, ageMs });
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

/** With other agents configured the mock has to be picked; alone it is the default. */
async function pickMockAgent(page: Page): Promise<void> {
  const agentSelector = page.getByTestId('remote-chat').getByTestId('agent-selector');
  if (await agentSelector.isVisible()) {
    await agentSelector.click();
    await page.getByTestId('agent-option').filter({ hasText: 'Mock' }).click();
  }
}

async function openReadyPage(page: Page): Promise<void> {
  await openPage(page);
  await expect(page.getByTestId('remote-chat-status')).toHaveText('ready', { timeout: 10000 });
  await pickMockAgent(page);
}

/** The text of the user's messages, without the time shown next to each. */
const userMessages = (page: Page) =>
  page.getByTestId('remote-chat').getByTestId('chat-message-user').getByTestId('chat-message-content');
const answers = (page: Page) => page.getByTestId('remote-chat').getByTestId('chat-message-assistant');
const chatInput = (page: Page) => page.getByTestId('remote-chat').getByTestId('chat-input');
const sendButton = (page: Page) => page.getByTestId('remote-chat').getByTestId('chat-send-button');
const stopButton = (page: Page) => page.getByTestId('remote-chat').getByTestId('chat-stop-button');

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

  test('the stop button ends the run at once with a notice, and the next message is answered', async ({ page }) => {
    await startFresh(page, { delayMs: 100, initialChat: 'new' });
    await openReadyPage(page);

    // A long answer, so the run is still streaming when it is stopped.
    await chatInput(page).fill('count from 1 to 300');
    await chatInput(page).press('Enter');
    await expect(stopButton(page)).toBeVisible({ timeout: 10000 });
    await stopButton(page).click();

    // The run is over on the page without waiting for the server.
    await expect(sendButton(page)).toBeVisible({ timeout: 1000 });
    await expect(stopButton(page)).toHaveCount(0);
    const notice = page.getByTestId('remote-chat').getByTestId('chat-message-info');
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText('Generation stopped');
    await expect(userMessages(page)).toHaveText(['count from 1 to 300']);

    // The stopped run does not hold the next one back, and its answer is not the old run's.
    await chatInput(page).fill('reply with the single word grape');
    await chatInput(page).press('Enter');
    await expect(answers(page).last()).toContainText('grape', { timeout: 30000 });
    await expect(sendButton(page)).toBeVisible({ timeout: 10000 });
    await expect(notice).toHaveCount(1);
    await expect(page.getByTestId('remote-save-status')).toHaveText('saved', { timeout: 15000 });

    // What the stopped run had answered, the notice and the next turn are stored, in order.
    const [chat] = await storedChats(page, 'alice');
    const stored = chat.messages as Array<StoredMessage & { displayMode?: string }>;
    expect(stored[0].content).toBe('count from 1 to 300');
    const noticeAt = stored.findIndex(message => message.displayMode === 'info');
    const nextAt = stored.findIndex(message => message.content === 'reply with the single word grape');
    expect(noticeAt).toBeGreaterThan(0);
    expect(nextAt).toBe(noticeAt + 1);
    expect(stored.at(-1)!.role).toBe('assistant');
    expect(String(stored.at(-1)!.content)).toContain('grape');
  });

  test('a start that fails is reported with a retry button, and the retry opens the chat', async ({ page }) => {
    await startFresh(page, { delayMs: 100, failLoads: true }, () =>
      seedChat(page, 'alice', 'alice-earlier', 'an earlier question', 'an earlier answer'));
    await openPage(page);

    await expect(page.getByTestId('remote-chat-status')).toHaveText('error', { timeout: 10000 });
    await expect(page.getByTestId('chat-load-error')).toBeVisible();
    await expect(userMessages(page)).toHaveCount(0);
    // No chat is open: a message has nowhere to go.
    await expect(chatInput(page)).toBeDisabled();

    await page.getByTestId('remote-fail-loads').uncheck();
    await page.getByTestId('chat-load-error-retry').click();

    await expect(page.getByTestId('remote-chat-status')).toHaveText('ready', { timeout: 10000 });
    await expect(page.getByTestId('chat-load-error')).toHaveCount(0);
    await expect(page.getByTestId('remote-current-id')).toHaveText('alice-earlier');
    await expect(userMessages(page)).toHaveText(['an earlier question']);
    await expect(chatInput(page)).toBeEnabled();

    await pickMockAgent(page);
    await ask(page, 'reply with the single word lemon', 2);
    await expect(page.getByTestId('remote-save-status')).toHaveText('saved', { timeout: 15000 });
    const [chat] = await storedChats(page, 'alice');
    expect(contents(chat).slice(0, 3)).toEqual(['an earlier question', 'an earlier answer', 'reply with the single word lemon']);
  });

  test('the input is disabled while another chat is being opened, and a message then goes to that chat', async ({ page }) => {
    // Slow enough to look at the page while the chat is read.
    await startFresh(page, { delayMs: 1500 }, async () => {
      await seedChat(page, 'alice', 'alice-older', 'the older question', 'the older answer', 120_000);
      await seedChat(page, 'alice', 'alice-newer', 'the newer question', 'the newer answer', 60_000);
    });
    await openReadyPage(page);
    await expect(page.getByTestId('remote-current-id')).toHaveText('alice-newer');
    await expect(chatInput(page)).toBeEnabled();

    await page.getByTestId('remote-chat').getByTestId('chat-history-dropdown-button').click();
    await page.getByTestId('chat-history-item').filter({ hasText: 'the older question' }).click({ timeout: 10000 });

    // The chat on screen is not the one the user asked for anymore: it takes no message.
    await expect(chatInput(page)).toBeDisabled();
    await expect(page.getByTestId('remote-current-id')).toHaveText('alice-newer');

    await expect(page.getByTestId('remote-current-id')).toHaveText('alice-older', { timeout: 10000 });
    await expect(userMessages(page)).toHaveText(['the older question']);
    await expect(chatInput(page)).toBeEnabled();

    await ask(page, 'reply with the single word fig', 2);
    await expect(page.getByTestId('remote-save-status')).toHaveText('saved', { timeout: 15000 });
    const chats = await storedChats(page, 'alice');
    const older = chats.find(chat => chat.id === 'alice-older')!;
    const newer = chats.find(chat => chat.id === 'alice-newer')!;
    expect(contents(older).slice(0, 3)).toEqual(['the older question', 'the older answer', 'reply with the single word fig']);
    expect(contents(newer)).toEqual(['the newer question', 'the newer answer']);
  });
});
