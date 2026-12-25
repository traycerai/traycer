import {
  chatTileSessionViewCalls,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
  transcriptQueryTestState,
} from "./published-chat-tile-test-support";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { POOL_HOST_ID as POOL_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import { effectiveChatAccessVerdict } from "@/stores/chats/chat-session-store";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

installPublishedChatTileHooks(undefined);

describe("PublishedChatTile T5 inapplicable access verdict", () => {
  const canvas = mountPublishedChatCanvas();

  it("exposes accessVerdict: inapplicable on publishedChatSessionState and allows no write on screen or through the store", async () => {
    canvas.createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    const publishedNode = {
      ...canvas.publishedCanvasChat(POOL_ID),
      instanceId: "published-inapplicable-verdict",
    };
    transcriptQueryTestState.useRealChatSessionView = true;
    canvas.openCanvasChat(publishedNode);
    canvas.renderCanvas();
    await advanceLegendListTime(0);

    await screen.findByText("here is the change");
    await waitFor(() => {
      expect(chatTileSessionViewCalls.length).toBeGreaterThan(0);
    });

    const latestCall = chatTileSessionViewCalls.at(-1);
    if (latestCall === undefined) {
      throw new Error("expected ChatTileSessionView handle call");
    }
    const { handle } = latestCall;
    const state = handle.store.getState();
    expect(state.accessVerdict).toEqual({ kind: "inapplicable" });
    expect(effectiveChatAccessVerdict(state)).toEqual({ kind: "inapplicable" });
    expect(state.publication).toEqual({ kind: "published" });

    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByTestId("composer-editor")).toBeNull();

    const content: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "nope" }] },
      ],
    };
    const sent = state.sendMessage({
      content: sendable(content),
      sender: { type: "user", userId: "u-1" },
      settings: {
        ultracode: false,
        harnessId: "claude",
        model: "claude-sonnet",
        permissionMode: "supervised",
        reasoningEffort: "medium",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      },
      attachments: buildAttachmentsFromJSONContent(content),
      deliveryPolicy: "auto",
      restore: { content, browserAnnotations: [] },
    });
    expect(sent).toBeNull();
    expect(state.pendingUserMessages).toEqual([]);
  });
});
