import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { isChatPendingMoveOnHost } from "@/stores/epics/open-epic/projection-helpers";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";

function slice(hostId: string | null, pendingMove: boolean): ChatsSlice {
  return {
    allIds: ["chat-1"],
    byId: { "chat-1": chatProjection("chat-1", { hostId, pendingMove }) },
  };
}

describe("isChatPendingMoveOnHost", () => {
  it.each([
    ["the record's own host", slice("host-a", true), "host-a", true],
    ["another host", slice("host-a", true), "host-b", false],
    ["no host asked", slice("host-a", true), null, true],
    ["a record with no host", slice(null, true), "host-b", true],
    ["a record that is not pending", slice("host-a", false), "host-a", false],
  ])("is decided for %s", (_name, chats, hostId, pending) => {
    expect(isChatPendingMoveOnHost(chats, "chat-1", hostId)).toBe(pending);
  });

  it("is false for an id with no record", () => {
    expect(
      isChatPendingMoveOnHost(slice("host-a", true), "chat-2", "host-a"),
    ).toBe(false);
  });
});
