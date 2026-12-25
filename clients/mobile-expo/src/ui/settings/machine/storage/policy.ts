import type { ConfigurationItem } from "../shell/items";

// Type aliases, because an interface does not count as a JSON object.
/** Windows are whole days or hours; `null` never cleans up. */
export type StoragePolicy = {
  readonly chats: boolean;
  readonly idleTaskDays: number | null;
  readonly archivedChatHours: number | null;
};
export type SnapshotPolicy = {
  readonly quietChatDays: 7 | 30 | 90 | null;
};

type Fields = Readonly<Record<string, unknown>>;

/** `value` when it is an object with no key outside `known`. */
function fieldsOf(value: unknown, known: readonly string[]): Fields | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const fields = Object.fromEntries(Object.entries(value));
  return Object.keys(fields).every((key) => known.includes(key))
    ? fields
    : null;
}

function isWindow(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === "number" && Number.isInteger(value) && value > 0)
  );
}

/** `artifacts` is retired: it is still accepted, and a save never writes it back. */
function readStorage(value: unknown): StoragePolicy | null {
  const fields = fieldsOf(value, [
    "chats",
    "artifacts",
    "idleTaskDays",
    "archivedChatHours",
  ]);
  if (fields === null) return null;
  const { chats, artifacts, idleTaskDays, archivedChatHours } = fields;
  return typeof chats === "boolean" &&
    (artifacts === undefined || typeof artifacts === "boolean") &&
    isWindow(idleTaskDays) &&
    isWindow(archivedChatHours)
    ? { chats, idleTaskDays, archivedChatHours }
    : null;
}

function readSnapshots(value: unknown): SnapshotPolicy | null {
  const days = fieldsOf(value, ["quietChatDays"])?.quietChatDays;
  return days === null || days === 7 || days === 30 || days === 90
    ? { quietChatDays: days }
    : null;
}

export const storageItem = {
  kind: "storage_policy",
  key: "storage",
  os: null,
} as const;
export const snapshotItem = {
  kind: "snapshot_policy",
  key: "snapshots",
  os: null,
} as const;

/** The defaults hosts apply with no item, and nothing cleaned up for one they cannot read. */
export function storagePolicy(item: ConfigurationItem | null): StoragePolicy {
  if (item === null)
    return { chats: true, idleTaskDays: null, archivedChatHours: 4 };
  return (
    readStorage(item.value) ?? {
      chats: false,
      idleTaskDays: null,
      archivedChatHours: null,
    }
  );
}

export function snapshotPolicy(item: ConfigurationItem | null): SnapshotPolicy {
  if (item === null) return { quietChatDays: 7 };
  return readSnapshots(item.value) ?? { quietChatDays: null };
}

export function afterDays(days: number): string {
  return days === 1 ? "After 1 day" : `After ${days} days`;
}

/** Whole days when the window is a whole number of them. */
export function afterHours(hours: number): string {
  if (hours >= 24 && hours % 24 === 0) return afterDays(hours / 24);
  return hours === 1 ? "After 1 hour" : `After ${hours} hours`;
}

/** The windows to offer, with the one in force among them even if it is no preset. */
export function windowChoices(
  presets: readonly number[],
  current: number | null,
): readonly number[] {
  return current === null || presets.includes(current)
    ? presets
    : [...presets, current].toSorted((left, right) => left - right);
}
