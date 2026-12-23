import { describe, test, expect } from 'bun:test';
import { groupChatsByDate } from './chatDateGroups';

const now = new Date(2026, 2, 10, 9, 30);
const chat = (id: string, updatedAt: Date) => ({ id, updatedAt });
const idsByGroup = (chats: Array<{ id: string; updatedAt: Date }>) =>
  groupChatsByDate(chats, now).map((group) => [group.name, group.chats.map((c) => c.id)]);

describe('groupChatsByDate', () => {
  test('splits at the start of the day', () => {
    expect(idsByGroup([
      chat('now', now),
      chat('midnight', new Date(2026, 2, 10, 0, 0)),
      chat('last-night', new Date(2026, 2, 9, 23, 59)),
      chat('seven-days-ago', new Date(2026, 2, 3, 0, 0)),
      chat('eight-days-ago', new Date(2026, 2, 2, 23, 59)),
    ])).toEqual([
      ['today', ['now', 'midnight']],
      ['past7Days', ['last-night', 'seven-days-ago']],
      ['older', ['eight-days-ago']],
    ]);
  });

  test('leaves out empty groups', () => {
    expect(idsByGroup([])).toEqual([]);
    expect(idsByGroup([chat('old', new Date(2025, 0, 1))])).toEqual([['older', ['old']]]);
  });

  test('puts a date ahead of the local clock under today', () => {
    expect(idsByGroup([chat('ahead', new Date(2026, 2, 11))])).toEqual([['today', ['ahead']]]);
  });

  test('accepts dates that are still JSON strings', () => {
    const fromJson = { id: 'json', updatedAt: now.toISOString() as unknown as Date };
    expect(idsByGroup([fromJson])).toEqual([['today', ['json']]]);
  });
});
