import type { HostNotificationsCloudFeedRowV111 } from "@traycer/protocol/host/notifications/contracts";

export function collabInviteRow(input: {
  readonly entryId: string;
  readonly epicId: string;
  readonly readAt: number | null;
}): HostNotificationsCloudFeedRowV111 {
  return {
    entryId: input.entryId,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: `collab:access:${input.epicId}`,
    entry: {
      id: input.entryId,
      updatedAt: 20,
      readAt: input.readAt,
      kind: "collab.invited",
      sourceRef: null,
      severity: "needs_action",
      outcome: "completed",
      epicId: input.epicId,
      chatId: null,
      payload: {
        kind: "collab_invited",
        epicId: input.epicId,
        actorName: "Alice",
      },
    },
    presentation: { epicTitle: "Roadmap", chatTitle: null },
  };
}
