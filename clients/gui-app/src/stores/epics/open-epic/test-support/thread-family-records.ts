import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import type { HeldChatRecordRow } from "../types";

export type ThreadFamilyChatKind = "agent" | "bot" | "thread";

export function makeThreadFamilyRecord(
  chatId: string,
  parentChatId: string | null,
  threadOf: string | undefined,
  chatKind: ThreadFamilyChatKind,
): HeldChatRecordRow {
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

export const THREAD_FAMILY_RECORDS = [
  makeThreadFamilyRecord("B", null, undefined, "bot"),
  makeThreadFamilyRecord("X", "B", "B", "thread"),
  makeThreadFamilyRecord("Y", "X", "B", "thread"),
  makeThreadFamilyRecord("worker-B", "B", undefined, "agent"),
  makeThreadFamilyRecord("worker-X", "X", undefined, "agent"),
  makeThreadFamilyRecord("worker-Y", "Y", undefined, "agent"),
] as const satisfies readonly HeldChatRecordRow[];
