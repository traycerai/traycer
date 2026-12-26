import {
  COPY_ROW,
  expectHighlighted,
  FIRST_ROW,
  follow,
  MESSAGE_LINK,
  mountGraphCanvas,
  offlineRow,
  received,
  tileOf,
  watchHighlights,
} from "./comm-graph-link-landing-test-support";
import { useGraph } from "./comm-graph-link-landing-graph";
import {
  environments,
  fixtureState,
  mockUseChatReplicaRead,
  replicaAbsent,
  LEGACY_TEAM_SANDBOX_HOST_ID,
  realDirectory,
} from "@/components/epic-canvas/renderers/__tests__/published-chat-tile-test-support";

import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import { mountReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/__tests__/ready-session-fixture";
import { chatSubscribeV18 } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/** What a tab says of a chat's computer it cannot reach at all. */
const GONE_SENTENCE = "is no longer available";
/** The rest of the sentence a tab says of a chat with no copy. */
const NEVER_PUBLISHED =
  "has not been published to the cloud. It will appear here once the device that owns it syncs.";

describe("where a graph link lands when the chat's computer cannot serve it", () => {
  const graph = mountGraphCanvas();
  const { canvas } = graph;
  const { OWNER_NODE } = canvas;

  /** Neither the cloud nor the reading computer has a copy of the chat. */
  function publishNothing(): void {
    fixtureState.cloudResolverDeferred = {
      promise: Promise.resolve({
        chat: null,
        outcome: { status: "missing" },
      }),
      resolve: () => undefined,
    };
    mockUseChatReplicaRead.mockReturnValue(replicaAbsent());
  }

  /** Every tab and pane there was is as it was; one tab joined the front one. */
  function expectOneTabAdded(before: EpicCanvasState): void {
    const after = graph.canvasState();
    const added = graph.frontTab();
    expect(before.tilesByInstanceId[added]).toBeUndefined();
    expect(after.tilesByInstanceId).toMatchObject(before.tilesByInstanceId);
    expect(Object.keys(after.tilesByInstanceId)).toHaveLength(
      Object.keys(before.tilesByInstanceId).length + 1,
    );
    if (before.root === null || after.root === null) {
      throw new Error("expected the canvas panes");
    }
    const panes = collectPanes(after.root);
    expect(panes.map((pane) => pane.id)).toEqual(
      collectPanes(before.root).map((pane) => pane.id),
    );
    for (const pane of collectPanes(before.root)) {
      const now = panes.find((candidate) => candidate.id === pane.id);
      if (pane.id !== after.activePaneId) {
        expect(now).toEqual(pane);
        continue;
      }
      expect(now?.tabInstanceIds.filter((id) => id !== added)).toEqual(
        pane.tabInstanceIds,
      );
    }
    expect(after.sizesByGroupId).toEqual(before.sizesByGroupId);
  }

  /**
   * The chat's computer listed offline, without a pool: its link is followed
   * to the tab it opens. The real reachability hook reads the handed-in row.
   */
  async function followToComputerListedOffline(): Promise<EpicCanvasTileRef> {
    const listed = offlineRow(
      fixtureState.accountBinding?.directory.findById(OWNER_NODE.hostId) ??
        null,
    );
    realDirectory.entries = [listed];
    graph.goOffline();
    useGraph.setState({ events: [received(1, FIRST_ROW.messageId)] });
    await graph.renderTask();

    await follow(MESSAGE_LINK);
    const node = graph.frontTile();
    expect(node).toMatchObject({ type: "chat", hostId: OWNER_NODE.hostId });
    return node;
  }

  it("lands in the live tab of a computer listed offline that a ready session reaches", async () => {
    canvas.createCanvasAuthority("ready");
    environments.pool = false;
    const session = await mountReadyRemoteSession({
      entry: {
        ...canvas.currentPoolDirectoryEntry(),
        hostId: OWNER_NODE.hostId,
      },
      ...canvas.currentPoolCredentials(),
      chatSubscribeVersion: chatSubscribeV18.schemaVersion,
    });
    onTestFinished(() => session.close());

    const node = await followToComputerListedOffline();
    await canvas.waitForCanvasHandle(node, "owner");
    graph.deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW]);

    await expectHighlighted(node.instanceId, FIRST_ROW.text);
    expect(tileOf(node.instanceId).textContent).not.toContain(GONE_SENTENCE);
  });

  it("opens a tab that says the computer is gone when no session reaches it", async () => {
    canvas.createCanvasAuthority("ready");
    environments.pool = false;

    const node = await followToComputerListedOffline();

    await settleLegendList();
    expect(tileOf(node.instanceId).textContent).toContain(GONE_SENTENCE);
  });

  it("lands in the published tab of a recorded chat whose computer is known to refuse the task", async () => {
    graph.readTaskElsewhere();
    graph.refuseOwnerStore();
    // The record is there; no published head of it is known.
    act(() => {
      canvas.session.store.setState({ chatRecordHeads: {} });
    });
    useGraph.setState({ events: [received(1, COPY_ROW.messageId)] });
    await graph.renderTask();

    await follow(MESSAGE_LINK);

    expect(graph.frontTile()).toMatchObject({
      type: "published-chat",
      ownerHostId: OWNER_NODE.hostId,
      ownerUserId: "u-1",
    });
    await expectHighlighted(graph.frontTab(), COPY_ROW.text);
  });

  it("lands in the published copy of an agent known by its card, without a pool", async () => {
    graph.readTaskElsewhere();
    environments.pool = false;
    graph.knowOnlyByCard("u-1");
    graph.goOffline();
    useGraph.setState({ events: [received(1, COPY_ROW.messageId)] });
    await graph.renderTask();

    await follow(MESSAGE_LINK);

    expect(graph.frontTile()).toMatchObject({ type: "published-chat" });
    await expectHighlighted(graph.frontTab(), COPY_ROW.text);
  });

  it("lands in the chat's own tab reading from the pool, for an agent known by its card", async () => {
    canvas.createCanvasAuthority("dead");
    graph.knowOnlyByCard("u-1");
    graph.goOffline();
    useGraph.setState({ events: [received(1, FIRST_ROW.messageId)] });
    await graph.renderTask();

    await follow(MESSAGE_LINK);

    const node = graph.frontTile();
    expect(node).toMatchObject({
      type: "chat",
      hostId: OWNER_NODE.hostId,
      ownerUserId: "u-1",
    });
    await canvas.waitForCanvasHandle(node, "pool");
    graph.deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW]);
    await expectHighlighted(node.instanceId, FIRST_ROW.text);
  });

  it("says there is no published copy when an agent known by its card has none", async () => {
    graph.readTaskElsewhere();
    environments.pool = false;
    canvas.openCanvasChat(
      graph.otherOwnersCopy("u-2", LEGACY_TEAM_SANDBOX_HOST_ID),
    );
    graph.knowOnlyByCard("u-1");
    graph.goOffline();
    useGraph.setState({ events: [received(1, COPY_ROW.messageId)] });
    await graph.renderTask();
    await screen.findByText(COPY_ROW.text);
    publishNothing();
    const before = graph.canvasState();
    const highlights = watchHighlights();

    await follow(MESSAGE_LINK);

    // The copy's read is given time to come back with its answer.
    await advanceLegendListTime(5_000);
    expect(tileOf(graph.frontTab()).textContent).toContain(NEVER_PUBLISHED);
    await settleLegendList();
    expect(highlights).toEqual([]);
    expectOneTabAdded(before);
  });

  it.each(["a published copy", "no published copy"] as const)(
    "keeps the link of a computer gone offline, opening the chat's tab with %s and scrolling nothing",
    async (published) => {
      graph.readTaskElsewhere();
      environments.pool = false;
      graph.openSideBySide(
        graph.otherOwnersCopy("u-2", LEGACY_TEAM_SANDBOX_HOST_ID),
        graph.otherOwnersCopy("u-3", LEGACY_TEAM_SANDBOX_HOST_ID),
      );
      useGraph.setState({ events: [received(1, COPY_ROW.messageId)] });
      await graph.renderTask();
      await waitFor(() =>
        expect(screen.getAllByText(COPY_ROW.text)).toHaveLength(2),
      );
      if (published === "no published copy") {
        act(() => {
          canvas.session.store.setState({ chatRecordHeads: {} });
        });
        publishNothing();
      }

      graph.goOffline();
      const before = graph.canvasState();
      const highlights = watchHighlights();
      await follow(MESSAGE_LINK);

      expect(graph.frontTile()).toMatchObject({
        type: "chat",
        id: OWNER_NODE.id,
        hostId: OWNER_NODE.hostId,
      });
      // The read behind the tab is given time to answer.
      await advanceLegendListTime(5_000);
      await settleLegendList();
      expect(tileOf(graph.frontTab()).textContent).toContain(
        published === "a published copy" ? COPY_ROW.text : NEVER_PUBLISHED,
      );
      expect(highlights).toEqual([]);
      expectOneTabAdded(before);
    },
  );
});
