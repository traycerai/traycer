import { describe, expect, it } from "vitest";
import { resolveChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const RECORD_PLANE_HOST = "host-record-plane";

function chat(id: string, docResident: boolean | null): ChatProjection {
  return {
    id,
    title: id,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    hostId: RECORD_PLANE_HOST,
    isTitleEditedByUser: false,
    docResident,
    pendingMove: false,
    settings: null,
    archivedAt: null,
    ownedByViewer: true,
  };
}

describe("resolveChatWriteRoute", () => {
  it.each([
    { docResident: true, route: "unavailable" },
    { docResident: null, route: "unavailable" },
    { docResident: false, route: "registry-rpc" },
  ])(
    "routes a listed chat with docResident=$docResident to $route",
    ({ docResident, route }) => {
      expect(
        resolveChatWriteRoute({
          chatsById: { "chat-1": chat("chat-1", docResident) },
          isChatRow: true,
          nodeId: "chat-1",
        }),
      ).toBe(route);
    },
  );

  it("leaves artifact mutations available without a chat row", () => {
    expect(
      resolveChatWriteRoute({
        chatsById: {},
        isChatRow: false,
        nodeId: "artifact-1",
      }),
    ).toBe("registry-rpc");
  });

  it("blocks chat mutations until the row has been listed", () => {
    expect(
      resolveChatWriteRoute({
        chatsById: {},
        isChatRow: true,
        nodeId: "chat-1",
      }),
    ).toBe("unavailable");
  });
});
