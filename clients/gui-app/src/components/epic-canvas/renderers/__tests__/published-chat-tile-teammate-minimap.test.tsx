/** The tile tells the minimap whose chat it is: an unloaded message there is its owner's. */
import {
  fixtureState,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
} from "./published-chat-tile-test-support";
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PUBLISH,
  publishCloudChat,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { jsonObjectSchema } from "@traycer/protocol/persistence/chat-sync/json";
import type { ChatTurnMinimapProps } from "@/components/chat/chat-turn-minimap";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  botSend,
  opening,
} from "@/components/epic-canvas/__tests__/chat-tile-courier-reactions-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";

const minimap = vi.hoisted((): { teammateChat: boolean | null } => ({
  teammateChat: null,
}));

vi.mock("@/components/chat/chat-turn-minimap", () => ({
  ChatTurnMinimap: (props: ChatTurnMinimapProps) => {
    minimap.teammateChat = props.teammateChat;
    return null;
  },
}));

installPublishedChatTileHooks(() => ({
  seedOwnerRecord: false,
  setDetailedChoice: false,
}));

const TRANSCRIPT = [opening(), botSend()].map((message) =>
  jsonObjectSchema.parse(JSON.parse(JSON.stringify(message))),
);

describe("the minimap of a published copy", () => {
  const { openCanvasChat, publishedCanvasChat, renderCanvas } =
    mountPublishedChatCanvas();
  const chat = publishedCanvasChat(POOL_HOST_ID);

  beforeEach(() => {
    minimap.teammateChat = null;
  });

  it.each([
    { viewer: "teammate", teammateChat: true },
    { viewer: chat.ownerUserId, teammateChat: false },
  ])(
    "opened by $viewer: teammateChat $teammateChat",
    async ({ viewer, teammateChat }) => {
      useAuthStore.setState({
        profile: {
          userId: viewer,
          userName: "Viewer",
          email: "viewer@example.test",
        },
        contextMetadata: { userId: viewer, username: "Viewer" },
      });
      const published = await publishCloudChat({
        ...DEFAULT_PUBLISH,
        cohorts: [TRANSCRIPT],
      });
      fixtureState.cloudResolverFixture = {
        ...published,
        summary: {
          ...published.summary,
          chatKind: "bot",
          parentChatId: null,
          isOwnedByViewer: !teammateChat,
          oldHistory: { version: 1, state: "new" },
        },
      };
      openCanvasChat(chat);
      renderCanvas();
      await advanceLegendListTime(0);
      await screen.findAllByText("Can you check the notes?");
      await advanceLegendListTime(0);

      expect(minimap.teammateChat).toBe(teammateChat);
    },
  );
});
