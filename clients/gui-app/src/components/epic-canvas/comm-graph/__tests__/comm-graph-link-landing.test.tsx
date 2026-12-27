import {
  COPY_ROW,
  created,
  expectHighlighted,
  FIRST_ROW,
  follow,
  highlightedIn,
  MESSAGE_LINK,
  mountGraphCanvas,
  received,
  SECOND_ROW,
  shownIn,
  START_LINK,
  tileOf,
  watchHighlights,
} from "./comm-graph-link-landing-test-support";
import { SENDER_ID, useGraph } from "./comm-graph-link-landing-graph";

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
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
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import { EAGER_TAIL_ROW_COUNT } from "@/stores/chats/transcript-window";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";

describe("which tab a graph link moves", () => {
  const graph = mountGraphCanvas();
  const { canvas } = graph;
  const { OWNER_NODE, TAB_ID, TASK_ID } = canvas;

  it.each(["agent", "pair"] as const)(
    "lands in the chat's tab from a row of the %s panel",
    async (panel) => {
      canvas.createCanvasAuthority("ready");
      useGraph.setState({
        panel,
        events: [received(1, FIRST_ROW.messageId)],
      });
      await graph.renderTask();

      await follow(MESSAGE_LINK);
      const node = graph.frontTile();
      expect(node).toMatchObject({ type: "chat", id: OWNER_NODE.id });
      await canvas.waitForCanvasHandle(node, "owner");
      graph.deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW]);

      await expectHighlighted(node.instanceId, FIRST_ROW.text);
    },
  );

  it("opens the chat from the panel's header and highlights nothing", async () => {
    canvas.createCanvasAuthority("ready");
    useGraph.setState({ events: [received(1, FIRST_ROW.messageId)] });
    await graph.renderTask();
    const highlights = watchHighlights();

    fireEvent.click(screen.getByTestId("comm-graph-agent-panel-open"));
    await advanceLegendListTime(0);
    const node = graph.frontTile();
    expect(node).toMatchObject({ type: "chat", id: OWNER_NODE.id });
    await canvas.waitForCanvasHandle(node, "owner");
    graph.deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW]);
    await settleLegendList();
    expect(highlights).toEqual([]);

    await follow(MESSAGE_LINK);
    await expectHighlighted(node.instanceId, FIRST_ROW.text);
  });

  it("moves only the tab it opened, of two live tabs on the chat", async () => {
    canvas.createCanvasAuthority("ready");
    // The canvas keeps one tab of a chat per owner it was opened with, so the
    // first is a tab saved before tabs recorded one.
    const first = {
      ...OWNER_NODE,
      instanceId: "first-tab",
      ownerUserId: undefined,
    };
    const second = { ...OWNER_NODE, instanceId: "second-tab" };
    graph.openSideBySide(first, second);
    useGraph.setState({ events: [received(1, FIRST_ROW.messageId)] });
    await graph.renderTask();
    await canvas.waitForCanvasHandle(first, "owner");
    for (const callbacks of canvas.canvasStreamCallbacks) {
      graph.deliverRows(callbacks, [FIRST_ROW]);
    }
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(tileOf(first.instanceId).textContent).toContain(FIRST_ROW.text);
      expect(tileOf(second.instanceId).textContent).toContain(FIRST_ROW.text);
    });

    await follow(MESSAGE_LINK);

    const opened = graph.frontTab();
    expect([first.instanceId, second.instanceId]).toContain(opened);
    const other =
      opened === first.instanceId ? second.instanceId : first.instanceId;
    await expectHighlighted(opened, FIRST_ROW.text);
    expect(highlightedIn(other)).toBeNull();
  });

  it.each(["live tab", "published copy"] as const)(
    "takes the tab opened first and moves no other, with the %s opened first",
    async (opensFirst) => {
      canvas.createCanvasAuthority("ready");
      const live = { ...OWNER_NODE, instanceId: "live-tab" };
      const copy = canvas.publishedCanvasChat(OWNER_NODE.hostId);
      const [first, second] =
        opensFirst === "live tab" ? [live, copy] : [copy, live];
      graph.openSideBySide(first, second);
      const liveRow = { messageId: COPY_ROW.messageId, text: "live change" };
      useGraph.setState({ events: [received(1, COPY_ROW.messageId)] });
      await graph.renderTask();
      await canvas.waitForCanvasHandle(live, "owner");
      graph.deliverRows(canvas.canvasStreamCallbacks[0], [liveRow]);
      await shownIn(copy.instanceId, COPY_ROW.text);
      await shownIn(live.instanceId, liveRow.text);
      const highlights = watchHighlights();

      await follow(MESSAGE_LINK);

      expect(graph.frontTab()).toBe(first.instanceId);
      const [own, others] =
        opensFirst === "live tab"
          ? [liveRow.text, COPY_ROW.text]
          : [COPY_ROW.text, liveRow.text];
      await expectHighlighted(first.instanceId, own);
      expect(highlights.filter((text) => text.includes(others))).toEqual([]);
    },
  );

  it("leaves another owner's copy still while the chat loads, and lands in the chat", async () => {
    canvas.createCanvasAuthority("ready");
    const fork = graph.otherOwnersCopy("u-2", OWNER_NODE.hostId);
    graph.openSideBySide(OWNER_NODE, fork);
    useGraph.setState({ events: [created(1)] });
    await graph.renderTask();
    await canvas.waitForCanvasHandle(OWNER_NODE, "owner");
    await shownIn(fork.instanceId, COPY_ROW.text);
    const highlights = watchHighlights();

    await follow(START_LINK);
    await settleLegendList();
    expect(highlights).toEqual([]);

    graph.deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW, SECOND_ROW]);
    await expectHighlighted(OWNER_NODE.instanceId, FIRST_ROW.text);
    expect(highlights.filter((text) => !text.includes(FIRST_ROW.text))).toEqual(
      [],
    );
  });

  const others = {
    ...OWNER_NODE,
    ownerUserId: "u-2",
    instanceId: "others-tab",
  };

  /** The task holds the chat as its owner's, and its creation from `hostId`. */
  function recordOwnersChat(hostId: string): void {
    act(() => {
      canvas.session.store.getState().applyChatRecords(
        [
          {
            ...chatListRow(OWNER_NODE.id, OWNER_NODE.name, 1),
            ownerUserId: "u-1",
            originHostId: OWNER_NODE.hostId,
          },
        ],
        null,
      );
    });
    act(() => useGraph.setState({ events: [{ ...created(1), hostId }] }));
  }

  describe.each([
    { created: "another computer", hostId: "host-origin" },
    { created: "the chat's computer", hostId: OWNER_NODE.hostId },
  ])("with the creation recorded on $created", ({ hostId }) => {
    it("moves nothing in another owner's tab, the only one on the chat", async () => {
      canvas.createCanvasAuthority("ready");
      recordOwnersChat(hostId);
      canvas.openCanvasChat(others);
      await graph.renderTask();
      await canvas.waitForCanvasHandle(others, "owner");
      graph.deliverOwnersRows("u-2", canvas.canvasStreamCallbacks[0], [
        FIRST_ROW,
        SECOND_ROW,
      ]);
      await shownIn(others.instanceId, FIRST_ROW.text);
      const highlights = watchHighlights();

      await follow(START_LINK);
      await settleLegendList();

      expect(graph.frontTab()).toBe(others.instanceId);
      expect(highlights).toEqual([]);
    });

    it("lands in the owner's own tab beside another owner's", async () => {
      canvas.createCanvasAuthority("ready");
      recordOwnersChat(hostId);
      const own = { ...OWNER_NODE, ownerUserId: "u-1", instanceId: "own-tab" };
      graph.openSideBySide(own, others);
      await graph.renderTask();
      await canvas.waitForCanvasHandle(own, "owner");
      for (const callbacks of canvas.canvasStreamCallbacks) {
        graph.deliverRows(callbacks, [FIRST_ROW, SECOND_ROW]);
      }
      await shownIn(own.instanceId, FIRST_ROW.text);
      await shownIn(others.instanceId, FIRST_ROW.text);

      await follow(START_LINK);

      expect(graph.frontTab()).toBe(own.instanceId);
      await expectHighlighted(own.instanceId, FIRST_ROW.text);
      expect(highlightedIn(others.instanceId)).toBeNull();
    });
  });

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

  it("moves neither the chat's tab showing its copy nor another owner's copy", async () => {
    canvas.createCanvasAuthority("ready");
    const fork = graph.otherOwnersCopy("u-2", OWNER_NODE.hostId);
    graph.openSideBySide(OWNER_NODE, fork);
    useGraph.setState({ events: [created(1)] });
    await graph.renderTask();
    await graph.refuseLiveStream(OWNER_NODE);
    await shownIn(fork.instanceId, COPY_ROW.text);
    await settleLegendList();
    const highlights = watchHighlights();

    await follow(START_LINK);
    await settleLegendList();

    expect(graph.frontTab()).toBe(OWNER_NODE.instanceId);
    expect(canvas.canvasChatNode(OWNER_NODE.id)?.type).toBe("chat");
    expect(highlights).toEqual([]);
  });

  it("leaves nothing to jump when no tab opens, and lands once one does", async () => {
    canvas.createCanvasAuthority("ready");
    // The canvas asks the app's open task whether the chat is moving.
    const task = newEmptyEpicSessionForUser(
      TASK_ID,
      OWNER_NODE.hostId,
      "u-1",
    ).handle;
    onTestFinished(() => __getOpenEpicRegistryForTests().disposeAll());
    const record = {
      ...chatListRow(OWNER_NODE.id, OWNER_NODE.name, 1),
      ownerUserId: "u-1",
      originHostId: OWNER_NODE.hostId,
    };
    task.store
      .getState()
      .applyChatRecords([{ ...record, pendingMove: true }], null);
    useGraph.setState({ events: [received(1, FIRST_ROW.messageId)] });
    await graph.renderTask();

    await follow(MESSAGE_LINK);
    expect(canvas.canvasChatNode(OWNER_NODE.id)).toBeNull();

    act(() => {
      task.store
        .getState()
        .applyChatRecords([{ ...record, revision: 2, updatedAt: 3 }], null);
      canvas.openCanvasChat(OWNER_NODE);
    });
    await canvas.waitForCanvasHandle(OWNER_NODE, "owner");
    graph.deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW]);
    await advanceLegendListTime(0);
    await waitFor(() =>
      expect(tileOf(OWNER_NODE.instanceId).textContent).toContain(
        FIRST_ROW.text,
      ),
    );
    await settleLegendList();
    expect(highlightedIn(OWNER_NODE.instanceId)).toBeNull();

    await follow(MESSAGE_LINK);
    await expectHighlighted(OWNER_NODE.instanceId, FIRST_ROW.text);
  });

  it("lands on the later of two links followed while the chat loads", async () => {
    canvas.createCanvasAuthority("ready");
    canvas.openCanvasChat(OWNER_NODE);
    useGraph.setState({
      events: [
        received(1, FIRST_ROW.messageId),
        received(2, SECOND_ROW.messageId),
      ],
    });
    await graph.renderTask();
    await canvas.waitForCanvasHandle(OWNER_NODE, "owner");
    const highlights = watchHighlights();
    // Both rows offer the same link; the panel lists them in the order sent.
    const links = screen.queryAllByRole("button", { name: MESSAGE_LINK });
    expect(links).toHaveLength(2);

    fireEvent.click(links[0]);
    await advanceLegendListTime(0);
    fireEvent.click(links[1]);
    await advanceLegendListTime(0);
    graph.deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW, SECOND_ROW]);

    await expectHighlighted(OWNER_NODE.instanceId, SECOND_ROW.text);
    expect(highlights.filter((text) => text.includes(FIRST_ROW.text))).toEqual(
      [],
    );
  });
});
