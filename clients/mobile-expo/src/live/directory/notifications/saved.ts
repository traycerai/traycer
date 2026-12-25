import { servesCloudNotificationPartition } from "@/lib/notifications/notification-feed-mode";
import {
  useCloudNotificationsStore,
  type CloudNotificationsState,
} from "@/stores/notifications/cloud-notifications-store";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  hostNotificationsCloudFeedRowSchemaV114,
  hostNotificationsCloudFeedSummarySchema,
  type HostNotificationsCloudFeedRowV114,
} from "@traycer/protocol/host/notifications/contracts";
import { onAccountLeft } from "../../../ui/auth/account-scope";

const SAVED_KEY = "traycer:notices";
const SAVED_ROWS = 100;
const SAVE_AFTER_MS = 2_000;

/** The account's feed as this phone last received it. */
interface SavedNotices {
  readonly userId: string;
  /** What served it, which says whether its rows are the account's alone. */
  readonly feedVersion: SchemaVersion;
  readonly copyVersion: number;
  readonly rows: readonly unknown[];
  readonly summary: unknown;
}

onAccountLeft(() => localStorage.removeItem(SAVED_KEY));

function isSaved(value: unknown): value is SavedNotices {
  return (
    typeof value === "object" &&
    value !== null &&
    "userId" in value &&
    "feedVersion" in value &&
    "copyVersion" in value &&
    typeof value.copyVersion === "number" &&
    "rows" in value &&
    Array.isArray(value.rows) &&
    "summary" in value
  );
}

function savedNotices(userId: string): SavedNotices | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "");
    return isSaved(saved) && saved.userId === userId ? saved : null;
  } catch {
    return null;
  }
}

/** Whether a copy can stand in for the account's feed before it answers. */
export function hasSavedNotices(userId: string): boolean {
  const saved = savedNotices(userId);
  return saved !== null && servesCloudNotificationPartition(saved.feedVersion);
}

/** Shows the copy until the account's feed arrives. */
export function showSavedNotices(userId: string): void {
  const store = useCloudNotificationsStore.getState();
  if (store.paintedFrom !== "none") return;
  const saved = savedNotices(userId);
  if (saved === null) return;
  const summary = hostNotificationsCloudFeedSummarySchema.safeParse(
    saved.summary,
  );
  if (!summary.success) return;
  store.seedFromReplica({
    accountId: userId,
    rows: saved.rows.flatMap((row) => {
      const parsed = hostNotificationsCloudFeedRowSchemaV114.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    }),
    summary: summary.data,
    sourceGeneration: saved.copyVersion,
  });
}

function newest(
  rows: CloudNotificationsState["rows"],
): readonly HostNotificationsCloudFeedRowV114[] {
  return Object.values(rows)
    .flatMap((row) => (row === undefined ? [] : [row]))
    .sort((a, b) => b.entry.updatedAt - a.entry.updatedAt)
    .slice(0, SAVED_ROWS);
}

/** Keeps the copy current with the feed until the returned end. */
export function saveNotices(
  userId: string,
  feedVersion: () => SchemaVersion | null,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;

  function save(): void {
    timer = null;
    const { accountId, copyVersion, paintedFrom, rows, summary } =
      useCloudNotificationsStore.getState();
    const version = feedVersion();
    if (
      accountId !== userId ||
      paintedFrom !== "live" ||
      copyVersion === null ||
      version === null
    )
      return;
    const saved: SavedNotices = {
      userId,
      feedVersion: version,
      copyVersion,
      rows: newest(rows),
      summary,
    };
    localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
  }

  const stop = useCloudNotificationsStore.subscribe((next, last) => {
    if (next.rows !== last.rows || next.copyVersion !== last.copyVersion)
      timer ??= setTimeout(save, SAVE_AFTER_MS);
  });
  return () => {
    stop();
    if (timer !== null) clearTimeout(timer);
  };
}
