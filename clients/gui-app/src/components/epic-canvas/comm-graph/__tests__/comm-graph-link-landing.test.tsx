import {
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
  fixtureState,
  LEGACY_TEAM_SANDBOX_HOST_ID,
  poolWindowSkeleton,
  poolWindowSnapshot,
} from "@/components/epic-canvas/renderers/__tests__/published-chat-tile-test-support";

import type { ReactNode } from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  clearHostOlderThanDataRefusal,
  readHostOlderThanDataRefusalClose,
  recordHostOlderThanDataRefusal,
} from "@/lib/chats/host-older-than-data-refusals";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * The canvas body this suite draws in place of the harness's one pane. It is
 * handed to the mock from here: what a mock's factory imports itself loads
 * before the harness's other mocks apply.
 */
const canvasBody = vi.hoisted(
  (): {
    draw: ((epicId: string, tabId: string) => ReactNode) | null;
  } => ({ draw: null }),
);

vi.mock(
  "@/components/epic-canvas/renderers/__tests__/published-chat-tile-canvas-body",
  () => ({
    PoolCanvasBody: (props: {
      readonly epicId: string;
      readonly tabId: string;
    }) => canvasBody.draw?.(props.epicId, props.tabId) ?? null,
  }),
);

/** The graph the canvas body draws links for. */
const graph: { agents: CommGraphAgentNode[]; events: CommGraphEvent[] } = {
  agents: [],
  events: [],
};

function GraphLinks(props: { readonly epicId: string }) {
  const links = useCommGraphJump(props.epicId, graph.agents);
  return (
    <>
      {graph.events.map((event) => (
        <button key={event.id} type="button" onClick={() => links.jump(event)}>
          graph link {event.id}
        </button>
      ))}
    </>
  );
}

/** Every pane of the tab, with the graph's links beside them. */
function CanvasWithGraphLinks(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const root = useEpicCanvasStore(
    (state) => state.canvasByTabId[props.tabId]?.root ?? null,
  );
  return (
    <>
      <GraphLinks epicId={props.epicId} />
      {/* An empty pane offers the command palette, which this has none of. */}
      {(root === null ? [] : collectPanes(root))
        .filter((pane) => pane.tabInstanceIds.length > 0)
        .map((pane) => (
          <TabGroupView
            key={pane.id}
            epicId={props.epicId}
            tabId={props.tabId}
            pane={pane}
          />
        ))}
      <StableTileSurfaceHost renderRecordBody={renderHostedChatSurfaceBody} />
    </>
  );
}

canvasBody.draw = (epicId, tabId) => (
  <CanvasWithGraphLinks epicId={epicId} tabId={tabId} />
);

installPublishedChatTileHooks(undefined);

const HIGHLIGHTED = '[data-navigation-highlighted="true"]';
/**
 * The computer the task is read from, where it is not the chat's own: the
 * harness's directory has to list it, or a copy read there cannot be sent to.
 */
const TASK_HOST_ID = LEGACY_TEAM_SANDBOX_HOST_ID;
/** The one row of the published copy that is the agent's. */
const COPY_ROW = { messageId: "m-assistant", text: "here is the change" };
const FIRST_ROW = { messageId: "pool-window-row", text: "First question" };
const SECOND_ROW = { messageId: "second-row", text: "Second question" };

/** A message the agent received in `messageId` of its chat, as link `id`. */
function received(id: number, messageId: string): CommGraphEvent {
  return {
    id,
    timestamp: 10,
    hostId: "host-origin",
    kind: "a2a_message",
    senderAgentId: "agent-sender",
    receiverAgentId: "chat-1",
    responseId: `response-${id}`,
    inReplyTo: null,
    expectReply: false,
    messageText: "hello",
    noticeReason: null,
    originKind: "gui_message",
    originChatId: "chat-1",
    originRefId: messageId,
    peerEpicId: null,
  };
}

/** The tile of the tab `instanceId`, hosted over the canvas or drawn in it. */
function tileOf(instanceId: string): Element {
  const tile =
    screen.queryByTestId(`stable-tile-surface-record-${instanceId}`) ??
    document.querySelector(`[data-tab-instance-id="${instanceId}"]`);
  if (tile === null) throw new Error(`no tile for ${instanceId}`);
  return tile;
}

function highlightedIn(instanceId: string): string | null {
  return tileOf(instanceId).querySelector(HIGHLIGHTED)?.textContent ?? null;
}

/** The text of every row highlighted from here on. */
function watchHighlights(): ReadonlyArray<string> {
  const seen: string[] = [];
  const read = (): void => {
    for (const row of document.querySelectorAll(HIGHLIGHTED)) {
      seen.push(row.textContent);
    }
  };
  const observer = new MutationObserver(read);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-navigation-highlighted"],
  });
  onTestFinished(() => observer.disconnect());
  return seen;
}

describe("where a graph link lands", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    canvasChatNode,
    createCanvasAuthority,
    FATAL_OWNER_STORE_REFUSAL,
    openCanvasChat,
    OWNER_NODE,
    renderCanvas,
    TAB_ID,
    TASK_ID,
    waitForCanvasHandle,
  } = canvas;

  const AGENT: CommGraphAgentNode = {
    id: OWNER_NODE.id,
    kind: "chat",
    name: OWNER_NODE.name,
    hostId: OWNER_NODE.hostId,
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  };

  beforeEach(() => {
    graph.agents = [AGENT];
    graph.events = [];
    const binding = fixtureState.accountBinding;
    if (binding === null) throw new Error("expected the host binding");
    // Where a chat opens is read from the connection registry.
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => binding.directory.findById(hostId),
        onDirectoryChanged: (listener) => binding.directory.onChange(listener),
      },
      leases: null,
    });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
  });

  /** The task is read from a computer that is not the chat's. */
  function readTaskElsewhere(): void {
    createCanvasAuthority("ready");
    handleHostIds.set(canvas.session, TASK_HOST_ID);
  }

  function refuseOwnerStore(): void {
    const refusal = { hostId: OWNER_NODE.hostId, epicId: TASK_ID };
    const directory = fixtureState.accountBinding?.directory;
    recordHostOlderThanDataRefusal({
      ...refusal,
      hostVersion: directory?.findById(OWNER_NODE.hostId)?.version ?? null,
      now: Date.now(),
    });
    onTestFinished(() => clearHostOlderThanDataRefusal(refusal));
  }

  async function renderTask(): Promise<void> {
    renderCanvas();
    await advanceLegendListTime(0);
  }

  async function follow(id: number): Promise<void> {
    fireEvent.click(screen.getByRole("button", { name: `graph link ${id}` }));
    await advanceLegendListTime(0);
  }

  /** A live window of the chat holding `rows`, in that order. */
  function deliverRows(
    callbacks: ChatStreamCallbacks,
    rows: ReadonlyArray<{
      readonly messageId: string;
      readonly text: string;
    }>,
  ): void {
    const frame = poolWindowSnapshot("u-1", "", OWNER_NODE.hostId);
    const messages = rows.map((row, index): OpenMessage => ({
      role: "user",
      messageId: row.messageId,
      sender: { type: "user", userId: "u-1" },
      message: {
        kind: "user",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: row.text }],
            },
          ],
        },
        browserAnnotations: [],
      },
      timestamp: index + 1,
      sessionAnchor: null,
    }));
    const snapshot = {
      ...frame,
      snapshot: {
        ...frame.snapshot,
        rowCount: messages.length,
        tail: { fromOrdinal: 0, messages, events: [] },
      },
    };
    act(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(snapshot);
      callbacks.onSkeletonChunk(poolWindowSkeleton(snapshot));
    });
  }

  /** The tab the canvas has in front, in the pane in front. */
  function frontTab(): string {
    const state = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    if (state?.root === null || state?.root === undefined) {
      throw new Error("expected the canvas");
    }
    const pane = collectPanes(state.root).find(
      (candidate) => candidate.id === state.activePaneId,
    );
    const front = pane?.activeTabId;
    if (front === null || front === undefined) {
      throw new Error("expected a tab in front");
    }
    return front;
  }

  function openedChatTab(): EpicCanvasTileRef {
    const node = canvasChatNode(OWNER_NODE.id);
    if (node === null) throw new Error("expected the chat's tab");
    return node;
  }

  /** The owner's stream closes for good, and its copy takes over the tab. */
  async function refuseLiveStream(node: EpicCanvasTileRef): Promise<void> {
    // The tile records the refusal, which would keep later cases off the owner.
    const address = { hostId: OWNER_NODE.hostId, epicId: TASK_ID };
    onTestFinished(() =>
      clearHostOlderThanDataRefusal({
        ...address,
        fatalClose: readHostOlderThanDataRefusalClose(address),
      }),
    );
    await waitForCanvasHandle(node, "owner");
    const callbacks = canvas.canvasStreamCallbacks[0];
    act(() => {
      callbacks.onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    await screen.findByText(COPY_ROW.text);
  }

  async function expectHighlighted(
    instanceId: string,
    text: string,
  ): Promise<void> {
    await settleLegendList();
    expect(highlightedIn(instanceId)).toContain(text);
  }

  it("moves only the tab it opened, of two on the chat", async () => {
    createCanvasAuthority("ready");
    // The canvas keeps one tab of a chat per owner it was opened with, so the
    // first is a tab saved before tabs recorded one.
    const first = {
      ...OWNER_NODE,
      instanceId: "first-tab",
      ownerUserId: undefined,
    };
    const second = { ...OWNER_NODE, instanceId: "second-tab" };
    const paneId = openCanvasChat(first);
    useEpicCanvasStore
      .getState()
      .splitPaneWithNode(TAB_ID, paneId, "right", second);
    graph.events = [received(1, FIRST_ROW.messageId)];
    await renderTask();
    await waitForCanvasHandle(first, "owner");
    for (const callbacks of canvas.canvasStreamCallbacks) {
      deliverRows(callbacks, [FIRST_ROW]);
    }
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(tileOf(first.instanceId).textContent).toContain(FIRST_ROW.text);
      expect(tileOf(second.instanceId).textContent).toContain(FIRST_ROW.text);
    });

    await follow(1);

    const opened = frontTab();
    expect([first.instanceId, second.instanceId]).toContain(opened);
    const other =
      opened === first.instanceId ? second.instanceId : first.instanceId;
    await expectHighlighted(opened, FIRST_ROW.text);
    expect(highlightedIn(other)).toBeNull();
  });

  it("lands in the published copy's own tab", async () => {
    readTaskElsewhere();
    refuseOwnerStore();
    // The task holds no record of the agent; its card names the owner.
    act(() => {
      canvas.session.store.setState({
        chats: { allIds: [], byId: {} },
        chatRecordHeads: {},
      });
    });
    graph.agents = [{ ...AGENT, card: { kind: "agent", ownerUserId: "u-1" } }];
    graph.events = [received(1, COPY_ROW.messageId)];
    await renderTask();

    await follow(1);

    const opened = frontTab();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId[
        opened
      ]?.type,
    ).toBe("published-chat");
    await expectHighlighted(opened, COPY_ROW.text);
  });

  it("lands in the copy a chat's own tab is showing", async () => {
    readTaskElsewhere();
    openCanvasChat(OWNER_NODE);
    graph.events = [received(1, COPY_ROW.messageId)];
    await renderTask();
    await refuseLiveStream(OWNER_NODE);

    await follow(1);

    expect(frontTab()).toBe(OWNER_NODE.instanceId);
    expect(canvasChatNode(OWNER_NODE.id)?.type).toBe("chat");
    await expectHighlighted(OWNER_NODE.instanceId, COPY_ROW.text);
  });

  it("lands in the copy once the tab the link opened shows it", async () => {
    readTaskElsewhere();
    refuseOwnerStore();
    graph.events = [received(1, COPY_ROW.messageId)];
    await renderTask();

    await follow(1);
    const node = openedChatTab();
    // The copy is still being read: the link has nowhere to land yet.
    expect(screen.queryByText(COPY_ROW.text)).toBeNull();
    await screen.findByText(COPY_ROW.text);

    await expectHighlighted(node.instanceId, COPY_ROW.text);
  });

  it("leaves nothing to jump when no tab opens, and lands once one does", async () => {
    createCanvasAuthority("ready");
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
    graph.events = [received(1, FIRST_ROW.messageId)];
    await renderTask();

    await follow(1);
    expect(canvasChatNode(OWNER_NODE.id)).toBeNull();

    act(() => {
      task.store
        .getState()
        .applyChatRecords([{ ...record, revision: 2, updatedAt: 3 }], null);
      openCanvasChat(OWNER_NODE);
    });
    await waitForCanvasHandle(OWNER_NODE, "owner");
    deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW]);
    await advanceLegendListTime(0);
    await waitFor(() =>
      expect(tileOf(OWNER_NODE.instanceId).textContent).toContain(
        FIRST_ROW.text,
      ),
    );
    await settleLegendList();
    expect(highlightedIn(OWNER_NODE.instanceId)).toBeNull();

    await follow(1);
    await expectHighlighted(OWNER_NODE.instanceId, FIRST_ROW.text);
  });

  it("lands on the later of two links followed while the chat loads", async () => {
    createCanvasAuthority("ready");
    openCanvasChat(OWNER_NODE);
    graph.events = [
      received(1, FIRST_ROW.messageId),
      received(2, SECOND_ROW.messageId),
    ];
    await renderTask();
    await waitForCanvasHandle(OWNER_NODE, "owner");
    const highlights = watchHighlights();

    await follow(1);
    await follow(2);
    deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW, SECOND_ROW]);

    await expectHighlighted(OWNER_NODE.instanceId, SECOND_ROW.text);
    expect(highlights.some((text) => text.includes(FIRST_ROW.text))).toBe(
      false,
    );
  });
});
