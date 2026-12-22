import type { ChatDraftSendScope } from "@traycer-clients/shared/landing-send-operations";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  deliveryRestoreAckKey,
  retiredDeliveryRestoreAckKeyPrefix,
} from "@/lib/persist";

/**
 * A withdrawn opening prompt this device already put back in a chat's composer,
 * whose acknowledgement (`messageDeliveryRestored`) the host has not yet
 * answered.
 *
 * It lives on the same device-local tier as the composer draft the prompt went
 * into, and for the same length of time the in-memory
 * `unacknowledgedDeliveryRestore` does, because a reload between the restore and
 * the acknowledgement loses only the second. The draft survives, the host's
 * record still reads unclaimed, and a new session store would take the prompt
 * again and merge a second copy in front of the first. With this record a
 * reloaded store knows the composer already holds the prompt, so it resends the
 * acknowledgement instead of taking it.
 */
export interface PersistedDeliveryRestoreAck {
  readonly messageId: string;
  readonly expectedRevision: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parsePersistedDeliveryRestoreAck(
  value: unknown,
): PersistedDeliveryRestoreAck | null {
  if (!isRecord(value)) return null;
  const { messageId, expectedRevision } = value;
  if (typeof messageId !== "string" || messageId.length === 0) return null;
  if (
    typeof expectedRevision !== "number" ||
    !Number.isInteger(expectedRevision) ||
    expectedRevision < 1
  ) {
    return null;
  }
  return { messageId, expectedRevision };
}

let retiredRecordsRemoved = false;

/**
 * Deletes every record kept under the retired per-chat key, once per launch.
 * Those name no task, so none can be placed under one. Its cost is a take
 * after a reload that falls between a restore and the host's answer during
 * the upgrade: the composer then holds that prompt twice, as it did before
 * the record existed (settled 30 Nov 2026). Retired keys are all an older
 * build reads, so it never sees the new ones.
 */
function removeRetiredRecords(storage: Storage): void {
  if (retiredRecordsRemoved) return;
  retiredRecordsRemoved = true;
  const prefix = retiredDeliveryRestoreAckKeyPrefix();
  const retired: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null && key.startsWith(prefix)) retired.push(key);
  }
  for (const key of retired) storage.removeItem(key);
}

/**
 * The acknowledgement still owed for the opening of the chat at `address`, or
 * `null` when none is, or when storage cannot be read. Unreadable storage
 * costs only what it did before this record existed: a take after a reload.
 */
export function readPersistedDeliveryRestoreAck(
  address: ChatDraftSendScope | null,
): PersistedDeliveryRestoreAck | null {
  if (address === null || typeof window === "undefined") return null;
  // Boundary: storage can be disabled, and the stored bytes are untrusted.
  try {
    removeRetiredRecords(window.localStorage);
    const raw = window.localStorage.getItem(deliveryRestoreAckKey(address));
    if (raw === null) return null;
    return parsePersistedDeliveryRestoreAck(JSON.parse(raw));
  } catch (error) {
    appLogger.warn("[delivery-restore-ack] persisted read failed", {
      error: describeLogError(error),
    });
    return null;
  }
}

/**
 * Records the acknowledgement the opening of the chat at `address` owes, or
 * clears it (`null`).
 */
export function writePersistedDeliveryRestoreAck(
  address: ChatDraftSendScope | null,
  ack: PersistedDeliveryRestoreAck | null,
): void {
  if (address === null || typeof window === "undefined") return;
  // Boundary: localStorage can throw when full or disabled in a hardened shell.
  try {
    removeRetiredRecords(window.localStorage);
    const key = deliveryRestoreAckKey(address);
    if (ack === null) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(
      key,
      JSON.stringify({
        messageId: ack.messageId,
        expectedRevision: ack.expectedRevision,
      }),
    );
  } catch (error) {
    appLogger.warn("[delivery-restore-ack] persisted write failed", {
      error: describeLogError(error),
    });
  }
}
