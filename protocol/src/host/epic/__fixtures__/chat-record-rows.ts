/**
 * A list stamp and a list row for tests of `epic.listChatRecords` schemas. The
 * row is the `@1.7` row; `@1.8` and later add `publicId`, which a test of
 * those minors states itself.
 */
export const recordListStampFixture = {
  epoch: "epoch-1",
  revision: 3,
  touchRevision: 1,
} as const;

export const chatRecordRowFixture = {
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
