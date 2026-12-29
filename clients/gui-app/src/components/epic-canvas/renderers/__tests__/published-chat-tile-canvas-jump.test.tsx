import {
  fixtureState,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
  poolWindowSkeleton,
  poolWindowSnapshot,
} from "./published-chat-tile-test-support";
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { lookupRow } from "@/lib/chats/__tests__/chat-lookup-fixture";
import { queryClient } from "@/lib/query-client";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";

installPublishedChatTileHooks(undefined);

describe("Transcript jumps in published chat tiles", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    createCanvasAuthority,
    FATAL_OWNER_STORE_REFUSAL,
    openCanvasChat,
    OWNER_NODE,
    renderCanvas,
    restoreCanvasOwner,
    TASK_ID,
    waitForCanvasHandle,
  } = canvas;

  it.each(["before", "after", "accepted by the old list"] as const)(
    "jump store contract: a canvas jump %s substitution lands in the copy",
    async (when) => {
      const authority = createCanvasAuthority("dead");
      const node = { ...OWNER_NODE, instanceId: "copy-in-a-live-tab" };
      const jumps = useChatTranscriptJumpStore.getState();
      const accepted = when === "accepted by the old list";
      const target = {
        kind: "message",
        messageId: accepted ? "m-user" : "m-assistant",
      } as const;
      const ask = () =>
        act(() => {
          jumps.requestJump({
            tileInstanceId: node.instanceId,
            chatId: node.id,
            publicId: null,
            target,
          });
        });
      openCanvasChat(node);
      renderCanvas();
      await advanceLegendListTime(0);
      await waitForCanvasHandle(node, "pool");
      act(() => {
        canvas.canvasStreamCallbacks[0].onConnectionStatus(
          "open",
          null,
          null,
          null,
        );
      });
      act(() => restoreCanvasOwner(authority));
      await waitFor(() => expect(canvas.canvasStreamCallbacks).toHaveLength(2));
      await waitForCanvasHandle(node, "owner");
      if (when === "before") ask();
      if (accepted) {
        const snapshot = poolWindowSnapshot("u-1", "The live row", node.hostId);
        const tail = snapshot.snapshot.tail;
        const sameRow = {
          ...snapshot,
          snapshot: {
            ...snapshot.snapshot,
            tail: {
              ...tail,
              messages: tail.messages.map((message) => ({
                ...message,
                messageId: target.messageId,
              })),
            },
          },
        };
        act(() => {
          canvas.canvasStreamCallbacks[1].onConnectionStatus(
            "open",
            null,
            null,
            null,
          );
          canvas.canvasStreamCallbacks[1].onWindowedSnapshot(sameRow);
          canvas.canvasStreamCallbacks[1].onSkeletonChunk(
            poolWindowSkeleton(sameRow),
          );
        });
        expect(await screen.findByText("The live row")).not.toBeNull();
        ask();
        await advanceLegendListTime(0);
        expect(
          document.querySelector('[data-navigation-highlighted="true"]'),
        ).not.toBeNull();
        expect(
          useChatTranscriptJumpStore.getState().requestsByTileId[
            node.instanceId
          ],
        ).toBeDefined();
      }
      act(() => {
        canvas.canvasStreamCallbacks[1].onConnectionStatus(
          "closed",
          FATAL_OWNER_STORE_REFUSAL,
          null,
          null,
        );
      });
      expect(await screen.findByText("here is the change")).not.toBeNull();
      if (when === "after") ask();
      await advanceLegendListTime(0);
      expect(
        document.querySelector('[data-navigation-highlighted="true"]'),
      ).not.toBeNull();
    },
  );

  it.each(["record", "cloud list"])(
    "uses the %s to reject a namesake’s jump in a published copy",
    async (source) => {
      const authority = createCanvasAuthority("dead");
      const node = { ...OWNER_NODE, instanceId: "copy-with-stated-public-id" };
      openCanvasChat(node);
      renderCanvas();
      await advanceLegendListTime(0);
      await waitForCanvasHandle(node, "pool");
      act(() => {
        canvas.canvasStreamCallbacks[0].onConnectionStatus(
          "open",
          null,
          null,
          null,
        );
      });
      act(() => restoreCanvasOwner(authority));
      await waitFor(() => expect(canvas.canvasStreamCallbacks).toHaveLength(2));
      await waitForCanvasHandle(node, "owner");
      act(() => {
        canvas.canvasStreamCallbacks[1].onConnectionStatus(
          "closed",
          FATAL_OWNER_STORE_REFUSAL,
          null,
          null,
        );
      });
      expect(await screen.findByText("here is the change")).not.toBeNull();

      const publicId = "agt-published-copy";
      if (source === "record") {
        act(() => {
          canvas.session.store.getState().applyChatRecordRefs(
            [
              lookupRow(node.id, {
                publicId,
                ownerUserId: "u-1",
                originHostId: node.hostId,
                docResident: true,
              }),
            ],
            null,
            true,
            "u-1",
          );
        });
      } else {
        const entry = fixtureState.cloudResolverFixture;
        if (entry === null) throw new Error("expected the published chat");
        const queryKey = cloudChatListQueryKey({
          taskId: TASK_ID,
          viewerUserId: "u-1",
          hostId: node.hostId,
        });
        queryClient.setQueryData(queryKey, {
          chats: [
            {
              ...entry.summary,
              identity: {
                taskId: TASK_ID,
                chatId: node.id,
                ownerUserId: "u-1",
              },
              ownerHostId: node.hostId,
              publicId,
            },
          ],
        });
        onTestFinished(() =>
          queryClient.removeQueries({ queryKey, exact: true }),
        );
      }

      const ask = (id: string) =>
        act(() => {
          useChatTranscriptJumpStore.getState().requestJump({
            tileInstanceId: node.instanceId,
            chatId: node.id,
            publicId: id,
            target: { kind: "message", messageId: "m-assistant" },
          });
        });
      ask("agt-namesake");
      await advanceLegendListTime(0);
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[node.instanceId],
      ).toBeUndefined();
      expect(
        document.querySelector('[data-navigation-highlighted="true"]'),
      ).toBeNull();

      ask(publicId);
      await advanceLegendListTime(0);
      expect(
        document.querySelector('[data-navigation-highlighted="true"]'),
      ).not.toBeNull();
    },
  );
});
