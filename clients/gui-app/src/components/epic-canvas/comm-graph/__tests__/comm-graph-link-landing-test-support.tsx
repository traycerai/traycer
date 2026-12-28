/**
 * The graph's panels beside the real chat tabs of the published-chat canvas
 * harness, for the suites of where a graph link lands. Import this before
 * anything else: its canvas body has to be mocked ahead of the harness.
 */
import {
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
  cloudResolverRequests,
  fixtureState,
  LEGACY_TEAM_SANDBOX_HOST_ID,
  mockUseHostReachability,
  poolWindowSkeleton,
  poolWindowSnapshot,
} from "@/components/epic-canvas/renderers/__tests__/published-chat-tile-test-support";

import { createHash } from "node:crypto";
import type { ReactNode } from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, vi } from "vitest";
import { servingBehaviour } from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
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
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { CanvasWithGraphPanel } from "./comm-graph-link-landing-canvas-body";
import { CHAT_ID, SENDER_ID, useGraph } from "./comm-graph-link-landing-graph";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/**
 * The canvas body these suites draw in place of the harness's one pane. It is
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

canvasBody.draw = (epicId, tabId) => (
  <CanvasWithGraphPanel epicId={epicId} tabId={tabId} />
);

installPublishedChatTileHooks(undefined);

const HIGHLIGHTED = '[data-navigation-highlighted="true"]';

interface ChatRow {
  readonly messageId: string;
  readonly text: string;
}

/** The row link that scrolls the chat to a message. */
export const MESSAGE_LINK = "Open Pool served chat and scroll to this message";
/** The row link that scrolls the created chat to its start. */
export const START_LINK = "Open Pool served chat and scroll to the start";

/** The one row of the published copy that is the agent's. */
export const COPY_ROW = {
  messageId: "m-assistant",
  text: "here is the change",
};
export const FIRST_ROW = {
  messageId: "pool-window-row",
  text: "First question",
};
export const SECOND_ROW = { messageId: "second-row", text: "Second question" };

/** A message the agent received in `messageId` of its chat, as row `id`. */
export function received(id: number, messageId: string): CommGraphEvent {
  return {
    id,
    timestamp: 10 + id,
    hostId: "host-origin",
    kind: "a2a_message",
    senderAgentId: SENDER_ID,
    receiverAgentId: CHAT_ID,
    responseId: `response-${id}`,
    inReplyTo: null,
    expectReply: false,
    messageText: `hello ${id}`,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: CHAT_ID,
    originRefId: messageId,
    peerEpicId: null,
  };
}

/** The row saying the sender created the agent. */
export function created(id: number): CommGraphEvent {
  return {
    ...received(id, "unused"),
    kind: "agent_created",
    responseId: null,
    messageText: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
  };
}

/** The tile of the tab `instanceId`, hosted over the canvas or drawn in it. */
export function tileOf(instanceId: string): Element {
  const tile =
    screen.queryByTestId(`stable-tile-surface-record-${instanceId}`) ??
    document.querySelector(`[data-tab-instance-id="${instanceId}"]`);
  if (tile === null) throw new Error(`no tile for ${instanceId}`);
  return tile;
}

export function highlightedIn(instanceId: string): string | null {
  return tileOf(instanceId).querySelector(HIGHLIGHTED)?.textContent ?? null;
}

/** The text of every row highlighted from here on. */
export function watchHighlights(): ReadonlyArray<string> {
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

export async function expectHighlighted(
  instanceId: string,
  text: string,
): Promise<void> {
  await settleLegendList();
  expect(highlightedIn(instanceId)).toContain(text);
}

/** Resolves once the tile of the tab `instanceId` shows `text`. */
export async function shownIn(instanceId: string, text: string): Promise<void> {
  await waitFor(() => expect(tileOf(instanceId).textContent).toContain(text));
}

/** Press a panel's link, which has to be there. */
export async function follow(name: string): Promise<void> {
  const link = screen.queryByRole("button", { name });
  expect(link, name).not.toBeNull();
  if (link === null) return;
  fireEvent.click(link);
  await advanceLegendListTime(0);
}

/** Computer `entry` as the directory lists it once it has gone offline. */
export function offlineRow(
  entry: HostDirectoryEntry | null,
): RemoteHostDirectoryEntry {
  if (entry === null || !isRemoteHostDirectoryEntry(entry)) {
    throw new Error("expected a remote computer's row");
  }
  return {
    ...entry,
    transportDialability: "not-dialable",
    remoteStatus: { ...entry.remoteStatus, connectivity: "offline" },
  };
}

/** Mounts the harness and the graph beside it; call it inside `describe`. */
export function mountGraphCanvas() {
  const canvas = mountPublishedChatCanvas();
  const { OWNER_NODE, TAB_ID, TASK_ID } = canvas;
  const offline = new Set<string>();
  let announceDirectory = (): void => undefined;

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
  const SENDER: CommGraphAgentNode = {
    ...AGENT,
    id: SENDER_ID,
    name: "Sender",
  };

  /**
   * The harness's cloud answers every request with its one chat, its owner's.
   * Here each owner asked about has that transcript published as their own,
   * from the computer the chat is on.
   */
  function publishForEveryOwner(): void {
    const published = fixtureState.cloudResolverFixture;
    if (published === null) throw new Error("expected the published chat");
    const chatHostId = OWNER_NODE.hostId;
    fixtureState.cloudResolverDeferred = {
      // Read by the handler as each request arrives, once it is recorded.
      get promise() {
        const answer = servingBehaviour(published).resolve();
        const identity = cloudResolverRequests.at(-1);
        if (
          answer.chat === null ||
          answer.outcome.status !== "ok" ||
          identity === undefined
        ) {
          throw new Error("expected a request for the published chat");
        }
        // The published head names its owner, and its digest covers that.
        const head = answer.outcome.head.replaceAll(
          JSON.stringify(published.summary.identity.ownerUserId),
          JSON.stringify(identity.ownerUserId),
        );
        const headSha256 = createHash("sha256").update(head).digest("hex");
        return Promise.resolve({
          chat: {
            ...answer.chat,
            identity,
            ownerHostId: chatHostId,
            headSha256,
          },
          outcome: { status: "ok" as const, head, headSha256 },
        });
      },
      resolve: () => undefined,
    };
  }

  /**
   * A published copy shows once its digests are checked, and the browser
   * computes those off this thread, in real time. The clock here is a fake
   * one: its frames can all pass before a digest is back on a busy machine.
   */
  function digestInTurn(): void {
    const digest = vi
      .spyOn(crypto.subtle, "digest")
      .mockImplementation((algorithm, data) => {
        if (algorithm !== "SHA-256") {
          throw new Error("expected a SHA-256 digest");
        }
        const bytes = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        const hash = createHash("sha256").update(bytes).digest();
        return Promise.resolve(new Uint8Array(hash).buffer);
      });
    onTestFinished(() => digest.mockRestore());
  }

  beforeEach(() => {
    // A jump no tab took stays parked, and the next case opens the same tab.
    useChatTranscriptJumpStore.setState(
      useChatTranscriptJumpStore.getInitialState(),
      true,
    );
    publishForEveryOwner();
    digestInTurn();
    useGraph.setState({ agents: [AGENT, SENDER], events: [], panel: "agent" });
    offline.clear();
    const binding = fixtureState.accountBinding;
    if (binding === null) throw new Error("expected the host binding");
    const source = binding.directory;
    type Listener = Parameters<typeof source.onChange>[0];
    const listeners = new Set<Listener>();
    announceDirectory = () => {
      const entries = source.snapshot();
      const local = entries.find((row) => row.kind === "local") ?? null;
      for (const listener of [...listeners]) listener(entries, local);
    };
    // The harness's directory, with computers a case can take offline.
    const directory = new Proxy(source, {
      get(target, property) {
        if (property === "findById") {
          return (hostId: string): HostDirectoryEntry | null =>
            offline.has(hostId)
              ? offlineRow(target.findById(hostId))
              : target.findById(hostId);
        }
        if (property === "onChange") {
          return (listener: Listener) => {
            const subscription = target.onChange(listener);
            listeners.add(listener);
            return {
              dispose: () => {
                listeners.delete(listener);
                subscription.dispose();
              },
            };
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    fixtureState.accountBinding = { ...binding, directory };
    // Where a chat opens is read from the connection registry.
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
  });

  /** The chat's computer goes away. */
  function goOffline(): void {
    offline.add(OWNER_NODE.hostId);
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Owner's computer",
    });
    act(() => announceDirectory());
  }

  /**
   * The task is read from a computer that is not the chat's. The harness's
   * directory has to list it, or nothing can be read there.
   */
  function readTaskElsewhere(): void {
    canvas.createCanvasAuthority("ready");
    handleHostIds.set(canvas.session, LEGACY_TEAM_SANDBOX_HOST_ID);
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
    canvas.renderCanvas();
    await advanceLegendListTime(0);
  }

  /** A live window of `ownerUserId`'s chat holding `rows`, in that order. */
  function deliverOwnersRows(
    ownerUserId: string,
    callbacks: ChatStreamCallbacks,
    rows: ReadonlyArray<ChatRow>,
  ): void {
    deliverWindow(ownerUserId, callbacks, rows, 0);
  }

  /** The same, with the rows before `fromOrdinal` known of and not loaded. */
  function deliverWindow(
    ownerUserId: string,
    callbacks: ChatStreamCallbacks,
    rows: ReadonlyArray<ChatRow>,
    fromOrdinal: number,
  ): void {
    const frame = poolWindowSnapshot(ownerUserId, "", OWNER_NODE.hostId);
    const messages = rows.map((row, index): OpenMessage => ({
      role: "user",
      messageId: row.messageId,
      sender: { type: "user", userId: ownerUserId },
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
      callbacks.onWindowedSnapshot({
        ...snapshot,
        snapshot: {
          ...snapshot.snapshot,
          tail: {
            fromOrdinal,
            messages: messages.slice(fromOrdinal),
            events: [],
          },
        },
      });
      callbacks.onSkeletonChunk(poolWindowSkeleton(snapshot));
    });
  }

  /** The same of the signed-in person's chat. */
  function deliverRows(
    callbacks: ChatStreamCallbacks,
    rows: ReadonlyArray<ChatRow>,
  ): void {
    deliverOwnersRows("u-1", callbacks, rows);
  }

  function canvasState(): EpicCanvasState {
    const state = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    if (state === undefined) throw new Error("expected the canvas");
    return state;
  }

  /** The tab the canvas has in front, in the pane in front. */
  function frontTab(): string {
    const state = canvasState();
    const pane =
      state.root === null
        ? undefined
        : collectPanes(state.root).find(
            (candidate) => candidate.id === state.activePaneId,
          );
    const front = pane?.activeTabId;
    if (front === null || front === undefined) {
      throw new Error("expected a tab in front");
    }
    return front;
  }

  function frontTile(): EpicCanvasTileRef {
    const tile = canvasState().tilesByInstanceId[frontTab()];
    if (tile === undefined) throw new Error("expected the tab in front");
    return tile;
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
    await canvas.waitForCanvasHandle(node, "owner");
    const callbacks = canvas.canvasStreamCallbacks[0];
    act(() => {
      callbacks.onConnectionStatus(
        "closed",
        canvas.FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    await shownIn(node.instanceId, COPY_ROW.text);
  }

  /** Another owner's chat under the same id, as its published copy's tab. */
  function otherOwnersCopy(
    ownerUserId: string,
    hostId: string,
  ): EpicCanvasTileRef {
    return makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId,
      ownerHostId: OWNER_NODE.hostId,
      name: "Fork",
      hostId,
    });
  }

  /** `second` in a pane of its own, to the right of `first`. */
  function openSideBySide(
    first: EpicCanvasTileRef,
    second: EpicCanvasTileRef,
  ): void {
    const paneId = canvas.openCanvasChat(first);
    useEpicCanvasStore
      .getState()
      .splitPaneWithNode(TAB_ID, paneId, "right", second);
  }

  /** A tab of the same chat that names another owner. */
  const othersTab = {
    ...canvas.OWNER_NODE,
    ownerUserId: "u-2",
    instanceId: "others-tab",
  };

  /** The task holds the chat as its owner's, and its creation from `hostId`. */
  function recordOwnersChat(hostId: string): void {
    act(() => {
      canvas.session.store.getState().applyChatRecords(
        [
          {
            ...chatListRow(canvas.OWNER_NODE.id, canvas.OWNER_NODE.name, 1),
            ownerUserId: "u-1",
            originHostId: canvas.OWNER_NODE.hostId,
          },
        ],
        null,
      );
    });
    act(() => useGraph.setState({ events: [{ ...created(1), hostId }] }));
  }

  return {
    canvas,
    AGENT,
    canvasState,
    deliverOwnersRows,
    deliverRows,
    deliverWindow,
    frontTab,
    frontTile,
    goOffline,
    openSideBySide,
    otherOwnersCopy,
    othersTab,
    readTaskElsewhere,
    recordOwnersChat,
    refuseLiveStream,
    refuseOwnerStore,
    renderTask,
  };
}
