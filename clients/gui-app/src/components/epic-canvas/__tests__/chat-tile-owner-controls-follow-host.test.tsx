import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import {
  chatApprovalStateSchema,
  type ChatAccessVerdict,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import {
  chatPowersNotice,
  unavailableAccessNotice,
  unconfirmedAccessNotice,
} from "@/lib/bots-in-tasks/chat-powers";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () =>
      liveCloneFixture.current === null
        ? null
        : {
            hostClient: liveCloneFixture.current.spine,
            directory: liveCloneFixture.current.directory,
          },
  };
});
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

interface Stream {
  readonly openedCount: () => number;
  /**
   * A snapshot on an open connection. Unless `withApproval` is false it
   * carries one pending tool approval, which takes the message box's place.
   */
  snapshot(
    verdict: ChatAccessVerdict,
    access: "owner" | "viewer",
    withApproval: boolean,
  ): void;
  changeAccess(verdict: ChatAccessVerdict): void;
  /** The connection drops and reopens; no snapshot has arrived on it yet. */
  reconnect(): void;
  /** The connection opens with no snapshot yet, as a first open does. */
  open(): void;
}

function installStream(): Stream {
  let opened = 0;
  let latest: ChatStreamCallbacks | null = null;
  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    opened += 1;
    latest = callbacks;
    const client: ChatStreamClientHandle = {
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    };
    return client;
  });
  const callbacks = (): ChatStreamCallbacks => {
    if (latest === null) throw new Error("expected active chat stream");
    return latest;
  };
  return {
    openedCount: () => opened,
    snapshot: (verdict, access, withApproval) => {
      const live = callbacks();
      act(() => {
        live.onConnectionStatus("open", null, null, null);
        emitChatSnapshot(
          {
            ...live,
            onSnapshot: (frame) => {
              live.onSnapshot({
                ...frame,
                snapshot: {
                  ...frame.snapshot,
                  access: {
                    role: access,
                    ownerUserId: "owner-1",
                    canAct: access === "owner",
                  },
                  chatRole: { kind: "bot" },
                  accessVerdict: verdict,
                  publication: { kind: "published" },
                  pendingApprovals: withApproval ? [pendingToolApproval()] : [],
                },
              });
            },
          },
          access,
          [],
        );
      });
    },
    changeAccess: (verdict) => {
      const live = callbacks();
      act(() => {
        live.onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole: { kind: "bot" },
          accessVerdict: verdict,
          publication: { kind: "published" },
        });
      });
    },
    open: () => {
      const live = callbacks();
      act(() => {
        live.onConnectionStatus("open", null, null, null);
      });
    },
    reconnect: () => {
      const live = callbacks();
      act(() => {
        live.onConnectionStatus("reconnecting", null, null, null);
        live.onConnectionStatus("open", null, null, null);
      });
    },
  };
}

function pendingToolApproval() {
  // Parsed through the protocol schema so a new required field fails here.
  return chatApprovalStateSchema.parse({
    approvalId: "approval-1",
    toolName: "bash",
    description: "Run a shell command",
    input: null,
    requestedAt: 1,
    kind: "tool",
    planId: null,
    actions: [],
    reason: null,
    reviewing: null,
  });
}

function usable(button: HTMLElement): boolean {
  return (
    !button.hasAttribute("disabled") &&
    button.getAttribute("aria-disabled") !== "true"
  );
}

function expectOwnerControls(on: boolean): void {
  const stop = screen.queryByRole("button", { name: "Stop" });
  const approve = screen.queryByRole("button", { name: "Approve" });
  if (on) {
    expect(stop).not.toBeNull();
    expect(approve).not.toBeNull();
    expect(stop !== null && usable(stop)).toBe(true);
    expect(approve !== null && usable(approve)).toBe(true);
    return;
  }
  expect(stop === null || !usable(stop)).toBe(true);
  expect(approve === null || !usable(approve)).toBe(true);
}

async function openOwnerChat(): Promise<Stream> {
  const stream = installStream();
  renderChatTile();
  await waitFor(() => {
    expect(stream.openedCount()).toBe(1);
  });
  return stream;
}

describe("ChatTile owner controls follow the host's answer for this subscriber", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
    resetQueueEditTileTest();
    hostState.turnRunning = true;
    useInitialChatHandoffStore.getState().resetForTests();
    liveCloneFixture.current = null;
  });

  afterEach(() => {
    resetNegotiatedManifests();
    useInitialChatHandoffStore.getState().resetForTests();
    liveCloneFixture.current = null;
    cleanUpQueueEditTileTest();
  });

  it("keeps Stop and an approval's buttons through a reconnect, with no Checking access bar", async () => {
    const stream = await openOwnerChat();
    stream.snapshot({ kind: "allowed" }, "owner", true);
    await waitFor(() => {
      expectOwnerControls(true);
    });

    stream.reconnect();

    expect(screen.queryByTestId("chat-access-pending")).toBeNull();
    expectOwnerControls(true);
  });

  it("keeps Send usable through a reconnect and sends on it", async () => {
    // A running turn puts Stop where Send sits, so Send is read on an idle chat.
    hostState.turnRunning = false;
    const stream = await openOwnerChat();
    stream.snapshot({ kind: "allowed" }, "owner", false);
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Send" })
          .getAttribute("aria-disabled"),
      ).toBeNull();
    });

    stream.reconnect();

    expect(screen.queryByTestId("chat-access-pending")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("waits on first open: nothing can be sent before the first snapshot, and Send opens with it", async () => {
    hostState.turnRunning = false;
    const stream = await openOwnerChat();
    stream.open();

    const sendBefore = screen.queryByRole("button", { name: "Send" });
    expect(
      sendBefore === null ||
        sendBefore.getAttribute("aria-disabled") === "true",
    ).toBe(true);

    stream.snapshot({ kind: "allowed" }, "owner", false);
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Send" })
          .getAttribute("aria-disabled"),
      ).toBeNull();
    });
  });

  it("takes Stop and approvals away at once when the reconnected stream's snapshot revokes the role", async () => {
    const stream = await openOwnerChat();
    stream.snapshot({ kind: "allowed" }, "owner", true);
    await waitFor(() => {
      expectOwnerControls(true);
    });

    stream.reconnect();
    expectOwnerControls(true);
    stream.snapshot({ kind: "refused", code: "not-owner" }, "viewer", true);

    expectOwnerControls(false);
  });

  it("takes Stop and approvals away at once when a refusal is stated on the reconnected stream before its snapshot", async () => {
    const stream = await openOwnerChat();
    stream.snapshot({ kind: "allowed" }, "owner", true);
    await waitFor(() => {
      expectOwnerControls(true);
    });

    stream.reconnect();
    stream.changeAccess({ kind: "refused", code: "not-owner" });

    expectOwnerControls(false);
  });

  it.each([
    ["older-host"],
    ["read-error"],
    ["task-role-unconfirmed"],
    ["host-plane-unknown"],
    ["missing-chat-facts"],
  ] as const)(
    "keeps Stop and approvals on a snapshot unavailable for %s that says the subscriber may act, with the message box closed",
    async (reason) => {
      const stream = await openOwnerChat();
      stream.snapshot({ kind: "unavailable", reason }, "owner", true);

      await waitFor(() => {
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      });
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      expectOwnerControls(true);
    },
  );

  it("keeps the last answer when a published unavailable verdict arrives mid-stream", async () => {
    const stream = await openOwnerChat();
    stream.snapshot({ kind: "allowed" }, "owner", true);
    await waitFor(() => {
      expectOwnerControls(true);
    });

    stream.changeAccess({
      kind: "unavailable",
      reason: "task-role-unconfirmed",
    });

    expect(screen.getByText(unconfirmedAccessNotice("bot"))).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expectOwnerControls(true);
  });

  it.each([["not-owner"], ["task-denied"], ["not-live-owner"]] as const)(
    "takes Stop and approvals away on an ownership refusal (%s) even when the snapshot says the subscriber may act",
    async (code) => {
      const stream = await openOwnerChat();
      stream.snapshot({ kind: "refused", code }, "owner", true);

      await waitFor(() => {
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      });
      expectOwnerControls(false);
    },
  );

  it("takes Stop and approvals away on a refusal that arrives after the owner was allowed, and keeps them away through the reconnect", async () => {
    const stream = await openOwnerChat();
    stream.snapshot({ kind: "allowed" }, "owner", true);
    await waitFor(() => {
      expectOwnerControls(true);
    });

    stream.changeAccess({ kind: "refused", code: "not-owner" });
    expectOwnerControls(false);

    stream.reconnect();
    expect(screen.queryByTestId("chat-access-pending")).toBeNull();
    expectOwnerControls(false);
  });

  it("keeps Stop and approvals on a refusal that only closes the message box", async () => {
    const stream = await openOwnerChat();
    stream.snapshot({ kind: "refused", code: "updating" }, "owner", true);

    await waitFor(() => {
      expect(
        screen.getByText(chatPowersNotice("updating", "bot")),
      ).not.toBeNull();
    });
    expect(screen.queryByText(unavailableAccessNotice("bot"))).toBeNull();
    expectOwnerControls(true);
  });
});
