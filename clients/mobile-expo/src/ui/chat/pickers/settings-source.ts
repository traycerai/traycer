import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";

/** The chat whose settings a chat nobody has written to starts with, or null. */
export function settingsSource(
  rows: readonly TaskChatRow[],
  chatId: string | null,
  hostId: string | null,
  /** The task or this computer already has a last run to start from. */
  remembered: boolean,
): {
  readonly id: string;
  readonly hostId: string | null;
  readonly isThread: boolean;
} | null {
  const botId = rows.find((row) => row.id === chatId)?.threadOf ?? null;
  if (botId !== null)
    return {
      id: botId,
      hostId: rows.find((row) => row.id === botId)?.hostId ?? null,
      isThread: true,
    };
  if (remembered) return null;
  const others = rows.filter((row) => row.id !== chatId);
  const newest =
    newestOf(
      others.filter((row) => row.hostId === null || row.hostId === hostId),
    ) ?? newestOf(others);
  return newest && { id: newest.id, hostId: newest.hostId, isThread: false };
}

function newestOf(rows: readonly TaskChatRow[]): TaskChatRow | null {
  return rows.reduce<TaskChatRow | null>(
    (newest, row) =>
      newest === null ||
      row.createdAt > newest.createdAt ||
      (row.createdAt === newest.createdAt && row.id > newest.id)
        ? row
        : newest,
    null,
  );
}
