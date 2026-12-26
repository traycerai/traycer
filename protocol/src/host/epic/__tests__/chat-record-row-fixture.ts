/** A chat row and a list stamp as the newest list minors take them. */
export const stamp = {
  epoch: "epoch-1",
  revision: 3,
  touchRevision: 0,
} as const;

export const row = {
  chatId: "chat-1",
  ownerUserId: "user-1",
  originHostId: "host-1",
  title: "A chat",
  isTitleEditedByUser: false,
  parentChatId: null,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  archivedAt: null,
  runSettingsSummary: "claude",
  revision: 7,
  visibility: "private",
  origin: "own",
  head: null,
  starterUserId: "user-1",
  pendingMove: false,
  initialPermissionMode: null,
  publicId: null,
  ownerEpoch: 0,
  docResident: false,
  evicted: false,
  parentKind: "none",
} as const;
