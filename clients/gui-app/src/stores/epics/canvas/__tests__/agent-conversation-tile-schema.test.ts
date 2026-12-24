import { describe, expect, it } from "vitest";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import {
  agentConversationTileId,
  makeAgentConversationTileRef,
} from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";

describe("agent conversation tile schema", () => {
  it("uses one sorted id whichever side opens the conversation", () => {
    const launch = makeAgentConversationTileRef({
      epicId: "epic one",
      fromChatId: "launch",
      toChatId: "changelog",
      name: "Launch ⇄ Changelog",
    });
    const changelog = makeAgentConversationTileRef({
      epicId: "epic one",
      fromChatId: "changelog",
      toChatId: "launch",
      name: "Changelog ⇄ Launch",
    });

    expect(launch.id).toBe(changelog.id);
    expect(launch.id).toBe(
      agentConversationTileId("epic one", ["changelog", "launch"]),
    );
  });

  it("round trips through the registered serializer and repairs a stored id", () => {
    const ref = makeAgentConversationTileRef({
      epicId: "epic",
      fromChatId: "launch",
      toChatId: "changelog",
      name: "Launch ⇄ Changelog",
    });
    const serialized = serializeTileRef(ref);
    expect(parseTileRef(serialized)).toEqual(ref);

    const restored = parseTileRef({ ...ref, id: "foreign-id" });
    expect(restored?.id).toBe(ref.id);
  });

  it("drops a persisted conversation ref when either chat id is missing", () => {
    const ref = makeAgentConversationTileRef({
      epicId: "epic",
      fromChatId: "launch",
      toChatId: "changelog",
      name: "Launch ⇄ Changelog",
    });
    const missingFrom = { ...ref };
    Reflect.deleteProperty(missingFrom, "fromChatId");
    const missingTo = { ...ref };
    Reflect.deleteProperty(missingTo, "toChatId");

    expect(parseTileRef(missingFrom)).toBeNull();
    expect(parseTileRef(missingTo)).toBeNull();
  });
});
