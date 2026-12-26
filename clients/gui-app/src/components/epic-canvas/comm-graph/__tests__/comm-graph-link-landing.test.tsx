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
import { useGraph } from "./comm-graph-link-landing-graph";

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";

describe("which tab a graph link moves", () => {
  const graph = mountGraphCanvas();
  const { canvas } = graph;
  const { OWNER_NODE, TASK_ID } = canvas;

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

  describe.each([
    { created: "another computer", hostId: "host-origin" },
    { created: "the chat's computer", hostId: OWNER_NODE.hostId },
  ])("with the creation recorded on $created", ({ hostId }) => {
    const others = {
      ...OWNER_NODE,
      ownerUserId: "u-2",
      instanceId: "others-tab",
    };

    /** The task holds the chat as its owner's, and its creation from `hostId`. */
    function recordOwnersChat(): void {
      canvas.createCanvasAuthority("ready");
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
      useGraph.setState({ events: [{ ...created(1), hostId }] });
    }

    it("moves nothing in another owner's tab, the only one on the chat", async () => {
      recordOwnersChat();
      canvas.openCanvasChat(others);
      await graph.renderTask();
      await canvas.waitForCanvasHandle(others, "owner");
      graph.deliverRows(canvas.canvasStreamCallbacks[0], [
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
      recordOwnersChat();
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
