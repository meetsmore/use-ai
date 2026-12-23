export type ChatDateGroupName = 'today' | 'past7Days' | 'older';

export interface ChatDateGroup<T> {
  name: ChatDateGroupName;
  chats: T[];
}

/**
 * Splits chats by the calendar day of `updatedAt`, in the user's time zone.
 * Empty groups are left out, and each group keeps the order it was given.
 */
export function groupChatsByDate<T extends { updatedAt: Date }>(
  chats: T[],
  now: Date = new Date()
): Array<ChatDateGroup<T>> {
  // Built from date parts rather than by subtracting milliseconds, so a day with a
  // daylight-saving change does not move the boundary.
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfPast7Days = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();

  const groups: Record<ChatDateGroupName, T[]> = { today: [], past7Days: [], older: [] };
  for (const chat of chats) {
    // `new Date()` because a custom repository may hand over the string it got from JSON.
    const time = new Date(chat.updatedAt).getTime();
    if (time >= startOfToday) groups.today.push(chat);
    else if (time >= startOfPast7Days) groups.past7Days.push(chat);
    else groups.older.push(chat);
  }

  return (['today', 'past7Days', 'older'] as const)
    .map((name) => ({ name, chats: groups[name] }))
    .filter((group) => group.chats.length > 0);
}
