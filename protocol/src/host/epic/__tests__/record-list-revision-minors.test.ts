import { describe, expect, it } from "vitest";
import { epicListChatRecordsV17 } from "@traycer/protocol/host/epic/contracts";
import {
  chatRecordSummaryV17Schema,
  listChatRecordsResponseV17Schema,
} from "@traycer/protocol/host/epic/chat-records";

const stamp = { epoch: "epoch-1", revision: 3, touchRevision: 1 };
const row = {
  chatId: "chat-1",
  ownerUserId: "user-1",
  originHostId: "host-1",
  title: "Protocol layer",
  isTitleEditedByUser: true,
  parentChatId: null,
  createdAt: 1_753_000_000_000,
  updatedAt: 1_753_000_100_000,
  archived: false,
  archivedAt: null,
  runSettingsSummary: "claude",
  revision: 7,
  visibility: "private",
  origin: "own",
  docResident: false,
  evicted: false,
  starterUserId: "user-1",
  pendingMove: true,
  initialPermissionMode: "full_access",
} as const;

describe("pending chat-record protocol", () => {
  it("installs only list minor 7 and requires pendingMove on rows", () => {
    expect(epicListChatRecordsV17.schemaVersion).toEqual({
      major: 1,
      minor: 7,
    });
    expect(chatRecordSummaryV17Schema.parse(row)).toEqual(row);
    const { pendingMove: _pendingMove, ...missingPendingMove } = row;
    expect(
      chatRecordSummaryV17Schema.safeParse(missingPendingMove).success,
    ).toBe(false);
    expect(
      chatRecordSummaryV17Schema.parse({
        ...row,
        initialPermissionMode: null,
      }).initialPermissionMode,
    ).toBeNull();
    const { initialPermissionMode: _initialPermissionMode, ...withoutMode } =
      row;
    expect(chatRecordSummaryV17Schema.parse(withoutMode)).not.toHaveProperty(
      "initialPermissionMode",
    );
    expect(
      chatRecordSummaryV17Schema.safeParse({
        ...row,
        initialPermissionMode: "unknown-mode",
      }).success,
    ).toBe(false);
    expect(
      listChatRecordsResponseV17Schema.parse({
        kind: "snapshot",
        listStamp: stamp,
        chats: [row],
        publicationRedirectRevision: null,
      }).kind,
    ).toBe("snapshot");
  });
});
