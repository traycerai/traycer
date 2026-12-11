import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  LANDING_SEND_CREATE_FAILED,
  type LandingSendStamp,
} from "@traycer-clients/shared/landing-send-operations";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  legacySendHeader,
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

function sendAccountHashes(key: string, value: string): readonly string[] {
  const record = readSendEntry(value);
  const retry = record?.retryRequest;
  const userId = record?.userId ?? (isRecord(retry) ? retry.userId : null);
  const hashes =
    typeof userId === "string" ? [credentialAccountHash(userId)] : [];
  // Initial-chat tombstones still name the account in the key.
  const id = decodedRecordId(key, INITIAL_PREFIX);
  const owner = id?.split("\x1f")[0];
  if (owner !== undefined && id !== owner && owner !== userId)
    hashes.push(credentialAccountHash(owner));
  return hashes;
}

/** Older Chromium snapshots put the whole map in the header. Existing rows win a fold. */
export function normalizeLegacySendHeaders(
  entries: Map<string, string>,
): readonly string[] {
  const changed: string[] = [];
  for (const [key, value] of entries) {
    const header = legacySendHeader(key, value);
    if (header === null) continue;
    if (header.recordStorage && Object.keys(header.records).length === 0)
      continue;
    for (const [id, record] of Object.entries(header.records)) {
      const recordKey = undeliveredSendRecordKey(key, id);
      if (!entries.has(recordKey))
        entries.set(recordKey, JSON.stringify(record));
    }
    entries.set(
      key,
      JSON.stringify({
        state: { [header.field]: {} },
        version: header.version,
        recordStorage: true,
      }),
    );
    changed.push(key);
  }
  return changed;
}

/** Identify 1.5.x sends which predate the desktop landing-send stamps. */
export function markImportedInitialChatDeadline(
  key: string,
  value: string,
): string {
  if (!key.startsWith(INITIAL_PREFIX)) return value;
  const record = readSendEntry(value);
  if (record?.status !== "pending" || typeof record.createdAt !== "number")
    return value;
  return JSON.stringify({ ...record, importedPending: true });
}

export function sendEntryOwnedBy(
  key: string,
  value: string,
  hash: string,
): boolean {
  return undeliveredSendAccountHashes([[key, value]]).has(hash);
}

function undeliveredSendAccountHashes(
  entries: Iterable<readonly [string, string | null]>,
): ReadonlySet<string> {
  const hashes = new Set<string>();
  for (const [key, value] of entries) {
    for (const hash of sendAccountHashes(key, value ?? "null"))
      hashes.add(hash);
    const header = legacySendHeader(key, value);
    if (header === null) continue;
    for (const [id, record] of Object.entries(header.records)) {
      for (const hash of sendAccountHashes(
        undeliveredSendRecordKey(key, id),
        JSON.stringify(record),
      ))
        hashes.add(hash);
    }
  }
  return hashes;
}

export function accountSendKeys(
  entries: ReadonlyMap<string, string>,
  hashes: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>();
  if (hashes.size === 0) return keys;
  for (const [key, value] of entries) {
    if (sendAccountHashes(key, value).some((hash) => hashes.has(hash)))
      keys.add(key);
  }
  return keys;
}

export function addSurvivingSendParents(
  parents: Set<string>,
  entries: ReadonlyMap<string, string>,
  retiring: ReadonlySet<string>,
): void {
  for (const [key, value] of entries) {
    const id = decodedRecordId(key, PENDING_PREFIX);
    if (id === null || id.startsWith(RETRY)) continue;
    const owner = readSendEntry(value)?.userId;
    if (
      typeof owner === "string" &&
      !retiring.has(credentialAccountHash(owner))
    )
      parents.add(id);
  }
}

/** Early writers could save the pick before naming its owner on the stage. */
export function orphanedSendKeys(
  entries: ReadonlyMap<string, string>,
  survivingParents: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>();
  for (const [key, value] of entries) {
    const stageId = decodedRecordId(key, STAGED_PREFIX);
    const pendingId = decodedRecordId(key, PENDING_PREFIX);
    const surface = stageId?.startsWith(RETRY)
      ? stageId.slice(RETRY.length)
      : stageId;
    const parent = surface?.startsWith(PENDING_STAGE)
      ? surface.slice(PENDING_STAGE.length)
      : pendingId?.startsWith(RETRY)
        ? pendingId.slice(RETRY.length)
        : null;
    if (
      parent !== null &&
      !survivingParents.has(parent) &&
      sendAccountHashes(key, value).length === 0
    )
      keys.add(key);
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

export function failedLandingHandoff(
  value: string,
  stamp: LandingSendStamp,
  now: number,
): string | null {
  const handoff = readSendEntry(value);
  if (
    handoff === null ||
    handoff.importedPending === true ||
    handoff.userId !== stamp.accountId ||
    handoff.epicId !== stamp.epicId ||
    handoff.hostId !== stamp.hostId ||
    handoff.createdAt !== stamp.sentAt
  )
    return null;
  if (
    handoff.status === "failed" &&
    handoff.failureReason === LANDING_SEND_CREATE_FAILED
  )
    return value;
  return JSON.stringify({
    ...handoff,
    status: "failed",
    failureReason: LANDING_SEND_CREATE_FAILED,
    updatedAt: now,
  });
}

export function sameLandingHandoffAttempt(
  left: string,
  right: string,
): boolean {
  const original = readSendEntry(left);
  const current = readSendEntry(right);
  return (
    original !== null &&
    current !== null &&
    original.userId === current.userId &&
    original.epicId === current.epicId &&
    original.hostId === current.hostId &&
    original.chatId === current.chatId &&
    original.clientActionId === current.clientActionId &&
    original.messageId === current.messageId &&
    original.createdAt === current.createdAt
  );
}
