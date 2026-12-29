import {
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
} from "./published-chat-tile-test-support";

import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { courierLocalDay } from "@/components/courier/courier-transcript-projection";
import { activityId } from "@/components/courier/outside-fold-open";
import {
  call,
  outsideRow,
  priya,
  posted,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import type { ToolCallBlock } from "@traycer/protocol/persistence/epic/content-blocks";
import { event } from "@/components/courier/__tests__/courier-webhook-folds-support";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";

/**
 * The activity tab's own tile, live on its host: a shell card in its thread is
 * compared with that host, whatever the task's record of the chat says.
 */

installPublishedChatTileHooks(undefined);

const TILE_HOST = "host-1";
const AT = Date.UTC(2026, 5, 1, 12);

function shellStart(
  commandId: string,
  description: string,
  hostId: string,
): ToolCallBlock {
  return {
    ...call(commandId, AT + 2),
    toolName: "traycer_run_shell",
    managedCommand: {
      event: "started",
      commandId,
      description,
      monitoring: true,
      cwd: "/work/repo",
      hostId,
    },
  };
}

describe("shell cards in the activity tile", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    createCanvasAuthority,
    openCanvasChat,
    OWNER_NODE,
    renderCanvas,
    TASK_ID,
  } = canvas;

  /** One thread: a Slack message and the turn that ran two shells on it. */
  async function showThread(): Promise<void> {
    createCanvasAuthority("ready");
    openCanvasChat(
      makeOutsideActivityTileRef({
        epicId: TASK_ID,
        chatId: OWNER_NODE.id,
        hostId: TILE_HOST,
        ownerUserId: undefined,
        courier: false,
        filter: "all",
        name: "Activity",
        lineId: activityId(courierLocalDay(AT), ""),
        day: courierLocalDay(AT),
        place: null,
      }),
    );
    renderCanvas();
    await advanceLegendListTime(0);
    const callbacks = canvas.canvasStreamCallbacks.at(-1);
    if (callbacks === undefined) throw new Error("expected a live stream");
    act(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onSnapshot({
        kind: "snapshot",
        hasBinaryPayload: false,
        epicId: TASK_ID,
        chatId: OWNER_NODE.id,
        snapshot: {
          chat: {
            id: OWNER_NODE.id,
            parentId: null,
            userId: "u-1",
            hostId: TILE_HOST,
            title: "Chat",
            createdAt: 1,
            updatedAt: 1,
            isTitleEditedByUser: false,
            settings: null,
            activeSessionChain: null,
            claudePendingWakes: [],
            messages: [
              outsideRow(priya("m-in", AT)),
              turn("m-turn", AT + 1, [
                shellStart("cmd-here", "local watcher", TILE_HOST),
                shellStart("cmd-there", "remote watcher", OWNER_NODE.hostId),
                posted("answer", AT + 3, "m-in"),
              ]),
            ],
            events: [
              event("turn.started", "m-turn", "m-in", AT + 1),
              event("turn.completed", "m-turn", "m-in", AT + 4),
            ],
            archivedAt: null,
            pinnedUserProviderHandle: null,
          },
          access: { role: "owner", ownerUserId: "u-1", canAct: true },
          queue: { status: "idle", items: [] },
          runStatus: "idle",
          activeTurn: null,
          turnInProgress: false,
          pendingApprovals: [],
          pendingInterviews: [],
          pendingRequests: [],
          worktreeBinding: null,
          missingWorktreePaths: [],
          pendingFileEditApprovals: [],
          accumulatedFileChanges: [],
          backgroundItems: [],
          managedCommands: [],
          heldUpdates: [],
          portForwards: [],
        },
      });
    });
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByRole("button", { name: /Priya Shah/ }));
    await advanceLegendListTime(500);
  }

  /**
   * A shell card only shows in the activity tab of a worker, so the task's
   * record makes this chat one. The harness's record of the chat names another
   * host than the tile's.
   */
  function recordWorker(): void {
    const record = canvas.session.store.getState().chats.byId[OWNER_NODE.id];
    canvas.session.store.setState({
      chats: {
        allIds: ["chat-parent", OWNER_NODE.id],
        byId: {
          "chat-parent": { ...record, id: "chat-parent" },
          [OWNER_NODE.id]: { ...record, parentId: "chat-parent" },
        },
      },
    });
  }

  it("labels only the shell that ran off the tile's host, whatever the chat's record says", async () => {
    recordWorker();
    await showThread();

    expect(screen.getByText("local watcher", { exact: false })).not.toBeNull();
    expect(screen.getByText("remote watcher", { exact: false })).not.toBeNull();
    expect(
      screen
        .queryAllByTestId(/^managed-command-host-pill-/)
        .map((pill) => pill.getAttribute("data-testid")),
    ).toEqual([`managed-command-host-pill-${OWNER_NODE.hostId}`]);
  });
});
