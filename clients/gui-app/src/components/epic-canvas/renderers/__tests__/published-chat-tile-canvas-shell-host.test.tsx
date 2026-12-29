import {
  fixtureState,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
} from "./published-chat-tile-test-support";

import {
  assistantMessage,
  DEFAULT_PUBLISH,
  publishCloudChat,
  userMessage,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import type { JsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import type {
  ChatManagedCommand,
  HeldManagedCommandUpdate,
} from "@traycer/protocol/host/managed-command/unary-schemas";
import type { ChatPortForward } from "@traycer/protocol/host/port-forward";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { cardTitle } from "@/components/chat/segments/__tests__/managed-command-card-title";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
  type ManagedCommandChatSessionStub,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";

/**
 * A published copy runs on its owner's host and is read from another. A live
 * session there under the same id is another chat's.
 */

installPublishedChatTileHooks(undefined);

const SERVING_HOST = "host-1";
const COMMAND_ID = "cmd-1";
const DOOR_NAME = "Open in tab";

/** A shell's start or restart, as a published copy carries it. */
function shellCall(
  event: "started" | "restarted",
  stampedHostId: string | null,
): JsonObject {
  const stamp: JsonObject =
    stampedHostId === null ? {} : { hostId: stampedHostId };
  const managedCommand: JsonObject =
    event === "started"
      ? {
          event,
          commandId: COMMAND_ID,
          description: "deploy watcher",
          monitoring: true,
          cwd: "/work/repo",
          ...stamp,
        }
      : {
          event,
          commandId: COMMAND_ID,
          description: "deploy watcher",
          monitoring: true,
          effectiveCommand: "tail -f deploy.log",
          effectiveCwd: "/work/repo",
          commandChanged: false,
          cwdChanged: false,
          outcome: { state: "running", pid: 4410, startedAtMs: 10 },
          ...stamp,
        };
  return {
    type: "tool_call",
    blockId: `${event}-shell`,
    parentBlockId: null,
    status: "completed",
    timestamp: 10,
    toolName:
      event === "started" ? "traycer_run_shell" : "traycer_restart_shell",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand,
    sandbox: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    stopped: false,
    startedAt: 10,
    endedAt: 10,
    imageResults: [],
  };
}

/** A shell the serving host's session holds; it names no host of its own. */
function liveShell(description: string): ChatManagedCommand {
  return {
    id: COMMAND_ID,
    monitoring: true,
    description,
    command: "tail -f deploy.log",
    cwd: "/work/repo",
    cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
    status: { state: "running", pid: 4410, startedAtMs: 10 },
    chatId: "chat-1",
    relaunchOnHostRestart: false,
    createdAtMs: 10,
    updatedAtMs: 10,
  };
}

/** The same shell, ended: facts a card shows only if it reads this row. */
function endedShell(
  description: string,
  monitoring: boolean,
): ChatManagedCommand {
  return {
    ...liveShell(description),
    monitoring,
    status: { state: "exited", exitCode: 1, signal: null, exitedAtMs: 90 },
  };
}

describe("shell cards on a published copy", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    createCanvasAuthority,
    deliverWindow,
    openCanvasChat,
    OWNER_NODE,
    publishedCanvasChat,
    renderCanvas,
    TAB_ID,
    TASK_ID,
  } = canvas;

  function sameIdSessionOnServingHost(): ManagedCommandChatSessionStub {
    onTestFinished(disposeManagedCommandChatSessions);
    const session = installManagedCommandChatSession({
      epicId: TASK_ID,
      chatId: OWNER_NODE.id,
      hostId: SERVING_HOST,
    });
    act(() => session.setConnectionStatus("open"));
    return session;
  }

  async function showCopy(blocks: readonly JsonObject[]): Promise<void> {
    createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    fixtureState.cloudResolverFixture = await publishCloudChat({
      ...DEFAULT_PUBLISH,
      cohorts: [[userMessage("m-user"), assistantMessage("m-shell", blocks)]],
    });
    openCanvasChat(publishedCanvasChat(SERVING_HOST));
    renderCanvas();
    await advanceLegendListTime(0);
    await screen.findByText("deploy watcher", { exact: false });
  }

  function labels(hostId: string): number {
    return screen.queryAllByTestId(`managed-command-host-pill-${hostId}`)
      .length;
  }

  it.each(["started", "restarted"] as const)(
    "keeps the host a %s card was stamped with once the serving host's chat holds that shell",
    async (event) => {
      const session = sameIdSessionOnServingHost();
      await showCopy([shellCall(event, SERVING_HOST)]);
      expect(labels(SERVING_HOST)).toBe(1);

      act(() => session.setCommands([endedShell("live watcher", true)]));

      // The start card reads the live entry, so the row reached it.
      if (event === "started") {
        expect(
          screen.getByText("live watcher", { exact: false }),
        ).not.toBeNull();
        expect(screen.getByText("Exited · code 1")).not.toBeNull();
      }
      expect(labels(SERVING_HOST)).toBe(1);
    },
  );

  it.each(["started", "restarted"] as const)(
    "labels an unstamped %s card with the serving host that holds the shell",
    async (event) => {
      const session = sameIdSessionOnServingHost();
      await showCopy([shellCall(event, null)]);
      expect(labels(SERVING_HOST)).toBe(0);

      act(() => session.setCommands([liveShell("deploy watcher")]));

      expect(labels(SERVING_HOST)).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: DOOR_NAME }));
      expect(openedOutputHosts()).toEqual([SERVING_HOST]);
    },
  );

  /** The hosts of the output tiles a door has opened. */
  function openedOutputHosts(): readonly string[] {
    const tiles =
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId ??
      {};
    return Object.values(tiles).flatMap((tile) =>
      tile?.type === "managed-command-output" ? [tile.hostId] : [],
    );
  }

  /** Its host is the chat's: unlabelled, and its door opens there. */
  function expectShellOnChatHost(): void {
    expect(labels(SERVING_HOST)).toBe(0);
    const door = screen.getByRole("button", { name: DOOR_NAME });
    expect(door.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(door);
    expect(openedOutputHosts()).toEqual([OWNER_NODE.hostId]);
  }

  it.each(["started", "restarted"] as const)(
    "keeps a %s card on the chat's host when the serving host's same-id chat lacks that shell",
    async (event) => {
      const session = sameIdSessionOnServingHost();
      act(() => session.setCommands([]));
      await showCopy([shellCall(event, OWNER_NODE.hostId)]);

      expectShellOnChatHost();
    },
  );

  it.each(["started", "restarted"] as const)(
    "keeps a %s card's own facts over a same-id row on the serving host",
    async (event) => {
      const session = sameIdSessionOnServingHost();
      act(() => session.setCommands([endedShell("local job", false)]));
      await showCopy([shellCall(event, OWNER_NODE.hostId)]);

      expect(screen.queryByText("local job", { exact: false })).toBeNull();
      if (event === "started") {
        expect(
          screen.getByText(cardTitle("Monitor · deploy watcher")),
        ).not.toBeNull();
        expect(
          document.querySelector('[data-monitor-icon="on"]'),
        ).not.toBeNull();
        expect(document.querySelector('[data-monitor-icon="off"]')).toBeNull();
        expect(screen.queryByText("Exited · code 1")).toBeNull();
      }
      expectShellOnChatHost();
    },
  );

  const FORWARD: ChatPortForward = {
    forwardId: "forward-1",
    description: "dev server",
    target: { hostId: "host-target", port: 3000 },
    listen: { hostId: "host-listen", requestedPort: 8080, boundPort: null },
    state: "active",
    stateReason: null,
    createdAtMs: 1,
    recentEvents: [],
  };
  const HELD: HeldManagedCommandUpdate = {
    commandId: "cmd-held",
    description: "held watcher",
    heldAtMs: 10,
  };

  /** The dock's Background control, named with what it counts. */
  function backgroundControl(): HTMLElement | null {
    return screen.queryByRole("button", { name: /^Background\./ });
  }

  it("shows no Background section from a same-id chat on the serving host", async () => {
    const session = sameIdSessionOnServingHost();
    act(() => {
      session.setCommands([liveShell("deploy watcher")]);
      session.setHeldUpdates([HELD]);
      session.setPortForwards([FORWARD]);
    });
    await showCopy([shellCall("started", SERVING_HOST)]);

    expect(backgroundControl()).toBeNull();
  });

  it("shows that same state on a live tile of the chat", async () => {
    createCanvasAuthority("ready");
    openCanvasChat(OWNER_NODE);
    renderCanvas();
    await advanceLegendListTime(0);
    const callbacks = canvas.canvasStreamCallbacks.at(-1);
    if (callbacks === undefined) throw new Error("expected a live stream");
    deliverWindow(callbacks, "Live chat");
    const frame = {
      hasBinaryPayload: false,
      epicId: TASK_ID,
      chatId: OWNER_NODE.id,
    } as const;
    act(() => {
      callbacks.onManagedCommandsChanged({
        ...frame,
        kind: "managedCommandsChanged",
        managedCommands: [liveShell("deploy watcher")],
      });
      callbacks.onHeldUpdatesChanged({
        ...frame,
        kind: "heldUpdatesChanged",
        heldUpdates: [HELD],
      });
      callbacks.onPortForwardsChanged({
        ...frame,
        kind: "portForwardsChanged",
        portForwards: [FORWARD],
      });
    });
    await advanceLegendListTime(0);

    expect(backgroundControl()?.getAttribute("aria-label")).toBe(
      "Background. 1 running · 1 held · 1 port forward.",
    );
  });
});
