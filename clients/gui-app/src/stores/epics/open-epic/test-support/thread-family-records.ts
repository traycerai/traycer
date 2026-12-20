import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { HeldChatRecordRow } from "../types";

export type ThreadFamilyChatKind = "agent" | "bot" | "thread";

export type ThreadFamilyWireRecord = CompatibleChatRecordSummary & {
  readonly threadOf: string | undefined;
  readonly chatKind: ThreadFamilyChatKind;
};

export function makeThreadFamilyWireRecord(
  chatId: string,
  parentChatId: string | null,
  threadOf: string | undefined,
  chatKind: ThreadFamilyChatKind,
): ThreadFamilyWireRecord {
  return {
    ...chatListRow(chatId, chatId, 1),
    chatId,
    parentChatId,
    ownerEpoch: 0,
    pendingMove: false,
    docResident: false,
    threadOf,
    chatKind,
  };
}

export const THREAD_FAMILY_WIRE_RECORDS = [
  makeThreadFamilyWireRecord("B", null, undefined, "bot"),
  makeThreadFamilyWireRecord("X", "B", "B", "thread"),
  makeThreadFamilyWireRecord("Y", "X", "B", "thread"),
  makeThreadFamilyWireRecord("worker-B", "B", undefined, "agent"),
  makeThreadFamilyWireRecord("worker-X", "X", undefined, "agent"),
  makeThreadFamilyWireRecord("worker-Y", "Y", undefined, "agent"),
] as const satisfies readonly ThreadFamilyWireRecord[];

function heldThreadFamilyRecord(
  row: ThreadFamilyWireRecord,
): HeldChatRecordRow {
  const { evicted: _evicted, ...heldRow } = row;
  return { ...heldRow, ownerEpoch: 0 };
}

export const THREAD_FAMILY_RECORDS: readonly HeldChatRecordRow[] =
  THREAD_FAMILY_WIRE_RECORDS.map(heldThreadFamilyRecord);

export function makeThreadFamilyRecord(
  chatId: string,
  parentChatId: string | null,
  threadOf: string | undefined,
  chatKind: ThreadFamilyChatKind,
): HeldChatRecordRow {
  return heldThreadFamilyRecord(
    makeThreadFamilyWireRecord(chatId, parentChatId, threadOf, chatKind),
  );
}
