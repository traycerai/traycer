import { describe, expect, it } from "vitest";
import type { ChatRecordRemovalReason } from "@traycer/protocol/host/epic/chat-records";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";

// A named owner, and a live record whose owner was not retracted, are held
// through `useEpicChatRetraction` in `chat-records-stream-mount.test.tsx`.
describe("chatRetractionReason for a tab that names no owner", () => {
  it.each<{
    readonly when: string;
    readonly liveOwner: string | null;
    readonly byOwner: Readonly<Record<string, ChatRecordRemovalReason>>;
    readonly hostId: string;
    readonly reason: ChatRecordRemovalReason | null;
  }>([
    {
      when: "the owner of the live record on that computer decides",
      liveOwner: "user-b",
      byOwner: { "user-a": "revoked", "user-b": "deleted" },
      hostId: "host-a",
      reason: "deleted",
    },
    {
      when: "with no live record, what every owner's retraction says stands",
      liveOwner: null,
      byOwner: { "user-a": "deleted", "user-b": "deleted" },
      hostId: "host-a",
      reason: "deleted",
    },
    {
      when: "with no live record, owners that disagree say nothing",
      liveOwner: null,
      byOwner: { "user-a": "revoked", "user-b": "deleted" },
      hostId: "host-a",
      reason: null,
    },
    {
      when: "a retraction on another computer says nothing",
      liveOwner: null,
      byOwner: { "user-a": "deleted" },
      hostId: "host-b",
      reason: null,
    },
  ])("$when", ({ liveOwner, byOwner, hostId, reason }) => {
    const live =
      liveOwner === null
        ? []
        : [chatProjection("chat", { userId: liveOwner, hostId: "host-a" })];

    expect(
      chatRetractionReason(
        {
          chats: {
            allIds: live.map((chat) => chat.id),
            byId: Object.fromEntries(live.map((chat) => [chat.id, chat])),
          },
          chatRetractions: { chat: { "host-a": byOwner } },
        },
        { chatId: "chat", hostId, ownerUserId: null },
      ),
    ).toBe(reason);
  });
});
