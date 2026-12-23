import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { useOpenAgentConversation } from "@/components/agent-conversation/use-open-agent-conversation";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

const navigation = vi.hoisted(() => ({ intents: [] as Array<TileOpenIntent> }));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => navigation.intents.push(intent),
  }),
}));

const EPIC_ID = "conversation-opener";

function openedRef(index: number): TileOpenIntent["node"] {
  const intent = navigation.intents[index];
  return intent.node;
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  navigation.intents = [];
  useAgentConversationFocus.setState({ targets: {} });
});

describe("useOpenAgentConversation", () => {
  it("uses the same tab id from either side and courier names", () => {
    warmEpic(EPIC_ID, [
      chatProjection("launch", { title: "Launch lead", chatKind: "bot" }),
      chatProjection("reserved-bot", { title: "Traycer", chatKind: "bot" }),
      chatProjection("reserved-peer", {
        title: "Feed history",
        chatKind: "bot",
      }),
    ]);
    if (__getOpenEpicRegistryForTests().peek(EPIC_ID) === null) {
      throw new Error("task missing");
    }
    const { result } = renderHook(() => useOpenAgentConversation());

    result.current({
      epicId: EPIC_ID,
      from: "launch",
      to: "reserved-bot",
      messageId: "from-launch",
    });
    result.current({
      epicId: EPIC_ID,
      from: "reserved-bot",
      to: "launch",
      messageId: "from-bot-thread",
    });

    expect(openedRef(0).id).toBe(openedRef(1).id);
    expect(openedRef(0).name).not.toContain("Traycer");
    expect(openedRef(0).name).toContain("reserved…");
    expect(
      useAgentConversationFocus.getState().targets[openedRef(0).id]?.messageId,
    ).toBe("from-bot-thread");
  });
});
