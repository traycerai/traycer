import type {
  ChatBackupHaltCause,
  ChatBackupStatusRow,
} from "@traycer/protocol/host/epic/chat-backup-status";
import { formatRelativeTimestamp } from "@/lib/relative-time";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";

export interface BackupWords {
  readonly severity: "activity" | "warning";
  readonly sentence: string;
}

/** How long a quiet chat may be behind before that is worth a warning. */
const IDLE_ALARM_MS = 45 * 60_000;

export interface BackupEvidence {
  readonly working: ReadonlySet<string>;
  readonly chatsById: ChatsSlice["byId"];
  readonly now: number;
}

/** Whether a chat is behind only because it is being written right now. */
function settling(
  { chatId, lastPublishedAt }: ChatBackupStatusRow,
  { working, chatsById, now }: BackupEvidence,
): boolean {
  if (working.has(chatId)) return true;
  const touchedAt = Math.max(
    Object.hasOwn(chatsById, chatId) ? chatsById[chatId].updatedAt : 0,
    lastPublishedAt ?? 0,
  );
  return touchedAt !== 0 && now - touchedAt < IDLE_ALARM_MS;
}

function haltWords(causes: readonly ChatBackupHaltCause[]): string {
  const any = (...wanted: readonly ChatBackupHaltCause[]) =>
    causes.some((cause) => wanted.includes(cause));
  if (any("conflict", "escalation")) return "Agent backup failing";
  if (any("too-large")) return "Agent backup stopped: agent too large";
  if (any("quarantined", "repair-pending", "forked-lineage"))
    return "Agent backup paused on a fork decision";
  return "Agent backup paused by plan";
}

/** What to say of the task's chats that are not backed up, or null. */
export function backupWords(
  chats: readonly ChatBackupStatusRow[],
  evidence: BackupEvidence,
): BackupWords | null {
  const causes = chats.flatMap(({ halted }) =>
    halted === null ? [] : [halted.cause],
  );
  const behind = chats.filter(({ status }) => status === "behind");
  if (causes.length === 0 && behind.length === 0) return null;
  const stale = behind.filter(
    (chat) => chat.halted !== null || !settling(chat, evidence),
  );
  if (causes.length === 0 && stale.length === 0)
    return { severity: "activity", sentence: "Backing up agents" };
  const label = causes.length === 0 ? "Agent backup behind" : haltWords(causes);
  if (stale.length === 0) return { severity: "warning", sentence: label };
  const last = Math.max(
    ...stale.map(({ lastPublishedAt }) => lastPublishedAt ?? 0),
  );
  const count =
    stale.length === 1
      ? "1 agent not backed up"
      : `${stale.length} agents not backed up`;
  const when =
    last === 0
      ? "never backed up"
      : `last backup ${formatRelativeTimestamp(last, evidence.now).toLowerCase()}`;
  return { severity: "warning", sentence: `${label} · ${count} · ${when}` };
}
