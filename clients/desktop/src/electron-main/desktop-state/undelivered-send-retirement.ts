import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  undeliveredSendRecordKey,
  undeliveredSendRecordPrefix,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { isRecord } from "../browser-view/guards";

const [INITIAL, STAGED, PENDING] = UNDELIVERED_SEND_STORE_NAMES;
const INITIAL_PREFIX = undeliveredSendRecordPrefix(INITIAL);
const STAGED_PREFIX = undeliveredSendRecordPrefix(STAGED);
const PENDING_STAGE = "pending-send:";
const PENDING_PREFIX = undeliveredSendRecordPrefix(PENDING);
const RETRY = "retry-request:";
const FAILED_HANDOFF_LIFETIME_MS = 24 * 60 * 60 * 1_000;

function readSendEntry(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function decodedRecordId(key: string, prefix: string): string | null {
  if (!key.startsWith(prefix)) return null;
  try {
    return decodeURIComponent(key.slice(prefix.length));
  } catch {
    return null;
  }
}

export function sendEntryOwnedBy(
  key: string,
  value: string,
  hash: string,
): boolean {
  const record = readSendEntry(value);
  const retry = record?.retryRequest;
  const userId = record?.userId ?? (isRecord(retry) ? retry.userId : null);
  if (typeof userId === "string" && credentialAccountHash(userId) === hash)
    return true;
  // Initial-chat tombstones still name the account in the key.
  const id = decodedRecordId(key, INITIAL_PREFIX);
  const owner = id?.split("\x1f")[0];
  return (
    owner !== undefined && id !== owner && credentialAccountHash(owner) === hash
  );
}

export function accountSendKeys(
  entries: ReadonlyMap<string, string>,
  hashes: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>();
  if (hashes.size === 0) return keys;
  for (const [key, value] of entries) {
    const owned = [...hashes].some((hash) =>
      sendEntryOwnedBy(key, value, hash),
    );
    const stageId = decodedRecordId(key, STAGED_PREFIX);
    if (
      stageId?.startsWith(PENDING_STAGE) &&
      typeof readSendEntry(value)?.userId !== "string"
    ) {
      // Older writers could crash after moving the stage but before naming
      // its account in the send. Keep stages with a surviving parent.
      const parent = undeliveredSendRecordKey(
        PENDING,
        stageId.slice(PENDING_STAGE.length),
      );
      if (readSendEntry(entries.get(parent) ?? "null") === null) {
        keys.add(key);
        keys.add(undeliveredSendRecordKey(STAGED, RETRY + stageId));
      }
    }
    if (!owned) continue;
    keys.add(key);
    const id = decodedRecordId(key, PENDING_PREFIX);
    if (id === null || id.startsWith(RETRY)) continue;
    const pendingStageId = PENDING_STAGE + id;
    keys.add(undeliveredSendRecordKey(PENDING, RETRY + id));
    keys.add(undeliveredSendRecordKey(STAGED, pendingStageId));
    keys.add(undeliveredSendRecordKey(STAGED, RETRY + pendingStageId));
  }
  return keys;
}

export function failedHandoffExpiresAt(
  key: string,
  value: string,
): number | null {
  if (!key.startsWith(INITIAL_PREFIX)) return null;
  const handoff = readSendEntry(value);
  if (handoff?.status !== "failed") return null;
  return typeof handoff.updatedAt === "number" &&
    Number.isFinite(handoff.updatedAt)
    ? handoff.updatedAt + FAILED_HANDOFF_LIFETIME_MS
    : 0;
}
