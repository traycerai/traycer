import {
  FIRST_ROW,
  follow,
  mountGraphCanvas,
  SECOND_ROW,
  shownIn,
  START_LINK,
  watchHighlights,
} from "./comm-graph-link-landing-test-support";
import { SENDER_ID } from "./comm-graph-link-landing-graph";

import { act } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  __resetChatOpenExpectationsForTests,
  chatPlacementAuthority,
  installChatOpenExpectation,
  placeChatOpenTile,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { readChatTileSurfaceOwner } from "@/lib/chats/chat-tile-surface-owner";
import { EAGER_TAIL_ROW_COUNT } from "@/stores/chats/transcript-window";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

describe("which tab a graph link moves", () => {
  const graph = mountGraphCanvas();
  const { canvas, othersTab: others, recordOwnersChat } = graph;
  const { OWNER_NODE, TAB_ID, TASK_ID } = canvas;

  describe("with a tab at the chat's address that may be another owner's", () => {
    const address = {
      epicId: TASK_ID,
      chatId: OWNER_NODE.id,
      hostId: OWNER_NODE.hostId,
    };
    const unnamed = { ...others, ownerUserId: undefined };
    /** A tab on another chat, in front until the link is pressed. */
    const elsewhere = {
      ...OWNER_NODE,
      id: SENDER_ID,
      instanceId: "elsewhere-tab",
    };

    function openPlainly(): EpicCanvasTileRef {
      canvas.openCanvasChat(unnamed);
      return graph.frontTile();
    }

    function openByName(): EpicCanvasTileRef {
      canvas.openCanvasChat(others);
      return graph.frontTile();
    }

    /**
     * Opens the tab as a link to `u-2`'s agent does: their name is held for
     * the address, and the tab placed for it names nobody.
     */
    function openByAddress(): EpicCanvasTileRef {
      const expected = { ownerUserId: "u-2", publicId: null };
      const filing = installChatOpenExpectation(address, expected, "Fork");
      if (filing.kind !== "filed") throw new Error("expected a fresh filing");
      onTestFinished(() => act(__resetChatOpenExpectationsForTests));
      const store = useEpicCanvasStore.getState();
      store.ensureEmptyPaneInTab(TAB_ID);
      const paneId = graph.canvasState().activePaneId;
      if (paneId === null) throw new Error("expected a pane in front");
      placeChatOpenTile(filing, () =>
        store.placeTileInPaneFromSource(TAB_ID, paneId, unnamed, {
          mode: "permanent",
          index: null,
          source: "direct_ui",
          authority: chatPlacementAuthority({
            address,
            token: filing.token,
            ownerUserId: expected.ownerUserId,
            focusOnly: false,
            checkDestination: () => true,
          }),
        }),
      );
      return graph.frontTile();
    }

    async function showRowsOf(
      ownerUserId: string,
      tab: EpicCanvasTileRef,
    ): Promise<void> {
      await canvas.waitForCanvasHandle(tab, "owner");
      for (const callbacks of canvas.canvasStreamCallbacks) {
        graph.deliverOwnersRows(ownerUserId, callbacks, [
          FIRST_ROW,
          SECOND_ROW,
        ]);
      }
      await shownIn(tab.instanceId, FIRST_ROW.text);
    }

    /** Whose tab it is, by each place that can say so. */
    function ownersKnown(instanceId: string) {
      const tile = graph.canvasState().tilesByInstanceId[instanceId];
      if (tile?.type !== "chat") throw new Error("expected a chat tab");
      return {
        named: tile.ownerUserId ?? null,
        shown: readChatTileSurfaceOwner({
          ...address,
          instanceId,
          ownerUserId: tile.ownerUserId,
        }),
        awaited: readChatOpenExpectation(address)?.expected.ownerUserId ?? null,
      };
    }

    it.each([
      {
        opened: "by its owner's address",
        open: openByAddress,
        shows: "u-2",
        known: { named: null, shown: "u-2", awaited: "u-2" },
      },
      {
        // The task's record of the chat puts its own owner's name on the tab.
        opened: "before the task named the chat's owner",
        open: openPlainly,
        shows: "u-2",
        known: { named: "u-1", shown: "u-2", awaited: null },
      },
      {
        opened: "under another owner's name, showing the owner's chat",
        open: openByName,
        shows: "u-1",
        known: { named: "u-2", shown: "u-1", awaited: null },
      },
    ])("moves nothing in the tab, opened $opened", async (tabCase) => {
      const { open, shows, known } = tabCase;
      canvas.createCanvasAuthority("ready");
      const tab = open();
      const paneId = graph.canvasState().activePaneId;
      if (paneId === null) throw new Error("expected a pane in front");
      useEpicCanvasStore
        .getState()
        .splitPaneWithNode(TAB_ID, paneId, "right", elsewhere);
      await graph.renderTask();
      await showRowsOf(shows, tab);
      recordOwnersChat("host-origin");
      await advanceLegendListTime(0);
      expect(ownersKnown(tab.instanceId)).toEqual(known);
      expect(graph.frontTab()).toBe(elsewhere.instanceId);
      const highlights = watchHighlights();

      await follow(START_LINK);
      await settleLegendList();

      expect(graph.frontTab()).toBe(tab.instanceId);
      expect(highlights).toEqual([]);
    });

    it.each([
      {
        opened: "by its owner's address",
        open: openByAddress,
        known: { named: null, shown: null, awaited: "u-2" },
      },
      {
        opened: "under its owner's name",
        open: openByName,
        known: { named: "u-2", shown: null, awaited: null },
      },
    ])(
      "moves nothing in the tab, opened $opened and not shown yet",
      async ({ open, known }) => {
        canvas.createCanvasAuthority("ready");
        const tab = open();
        canvas.openCanvasChat(elsewhere);
        recordOwnersChat("host-origin");
        await graph.renderTask();
        expect(ownersKnown(tab.instanceId)).toEqual(known);
        expect(graph.frontTab()).toBe(elsewhere.instanceId);
        const highlights = watchHighlights();

        await follow(START_LINK);
        expect(graph.frontTab()).toBe(tab.instanceId);
        await showRowsOf("u-2", tab);
        await settleLegendList();

        expect(highlights).toEqual([]);
      },
    );

    it("moves nothing in a tab that changes to another owner's copy before the chat's first row loads", async () => {
      const authority = canvas.createCanvasAuthority("ready");
      recordOwnersChat("host-origin");
      const tab = openByName();
      await graph.renderTask();
      const handle = await canvas.waitForCanvasHandle(tab, "owner");
      const [ownStream] = canvas.canvasStreamCallbacks;
      // Hold the opening screen while the first row stays outside the tail.
      const last = { messageId: "last-row", text: "Latest question" };
      const tail = [
        ...Array.from({ length: EAGER_TAIL_ROW_COUNT }, (_, index) => ({
          messageId: `question-${index}`,
          text: `Question ${index}`,
        })),
        last,
      ];
      graph.deliverWindow("u-1", ownStream, [FIRST_ROW, ...tail], 1);
      await shownIn(tab.instanceId, last.text);
      expect(
        handle.store.getState().messages.map((row) => row.messageId),
      ).not.toContain(FIRST_ROW.messageId);
      expect(ownersKnown(tab.instanceId)).toEqual({
        named: "u-2",
        shown: "u-1",
        awaited: null,
      });
      const highlights = watchHighlights();

      await follow(START_LINK);
      act(() => canvas.markCanvasOwnerDead(authority));
      await canvas.waitForCanvasHandle(tab, "pool");
      const others = { messageId: "others-row", text: "Another question" };
      graph.deliverOwnersRows("u-2", canvas.canvasStreamCallbacks[1], [others]);
      await shownIn(tab.instanceId, others.text);
      await settleLegendList();

      expect(highlights).toEqual([]);
    });
  });
});
