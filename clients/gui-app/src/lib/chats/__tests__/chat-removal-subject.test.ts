import { describe, expect, it } from "vitest";
import { chatRemovalSubjectOfTile } from "@/lib/chats/chat-removal-fact";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

function chatTile(ownerUserId: string | undefined): EpicCanvasTileRef {
  return {
    id: "chat-1",
    instanceId: "inst-chat-1",
    type: "chat",
    name: "Chat",
    hostId: "host-b",
    ...(ownerUserId === undefined ? {} : { ownerUserId }),
  };
}

describe("chatRemovalSubjectOfTile", () => {
  it("takes the confirmed owner for a tile with no owner", () => {
    expect(chatRemovalSubjectOfTile(chatTile(undefined), "owner-u")).toEqual({
      chatId: "chat-1",
      ownerUserId: "owner-u",
      hostId: "host-b",
    });
  });

  it("keeps a tile's own owner over a different confirmed one", () => {
    expect(
      chatRemovalSubjectOfTile(chatTile("someone-else"), "owner-u").ownerUserId,
    ).toBe("someone-else");
  });

  it("leaves the owner unknown when nothing confirms one", () => {
    expect(
      chatRemovalSubjectOfTile(chatTile(undefined), null).ownerUserId,
    ).toBeNull();
  });
});
