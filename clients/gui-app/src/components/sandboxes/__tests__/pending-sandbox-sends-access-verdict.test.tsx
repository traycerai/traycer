import {
  CODEX_READY,
  PERSONAL_ENVIRONMENT_ID,
  RESUME_TARGET,
  SANDBOX_HOST,
  SANDBOX_ID,
  SEEDED,
  SEND_ID,
  answerHost,
  listAnswers,
  mocks,
  mountInChat,
  seed,
  sessionBridge,
} from "./pending-sandbox-send-fixture";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  createMessageSessionHarness,
  type MessageSessionHarness,
} from "./message-session-harness";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  conflictChatNotice,
  unavailableAccessNotice,
} from "@/lib/bots-in-tasks/chat-powers";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { CHAT_KIND_CONFLICT_CODE } from "@traycer/protocol/host/agent/gui/subscribe";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const MESSAGE_REQUEST = {
  kind: "message",
  chatId: "existing-chat",
} as const;

function awakeRow(): SandboxSummary {
  return sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    state: "awake",
    guestConfigured: true,
    phase: "ready",
    environmentId: PERSONAL_ENVIRONMENT_ID,
  });
}

describe("PendingSandboxSends access verdict dispatch gating", () => {
  let session: MessageSessionHarness;

  beforeEach(() => {
    session = createMessageSessionHarness({
      epicId: "epic-1",
      chatId: "existing-chat",
      hostId: SANDBOX_HOST,
      userId: "user-1",
      settings: PICKED_SETTINGS,
    });
    sessionBridge.handle = session.handle;
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      send: { request: MESSAGE_REQUEST },
      phase: "handoff",
      created: true,
    });
    const row = awakeRow();
    mocks.wake.mockResolvedValue({ kind: "awake" });
    mocks.listReadAt = Date.now() + 60_000;
    mocks.sandboxes = [row];
    mocks.listSandboxes.mockResolvedValue(listAnswers([row]));
    answerHost(SANDBOX_HOST, CODEX_READY);
  });

  afterEach(() => {
    sessionBridge.handle = null;
    session.handle.dispose();
  });

  function sendFrames() {
    return session.sent.filter((frame) => frame.kind === "send");
  }

  it("holds dispatch while accessVerdict is pending after reconnect even when snapshotLoaded is true, then dispatches once the current epoch verdict arrives", async () => {
    // Settle snapshotLoaded = true on generation 1, then reconnect so
    // connectionEpoch advances and effectiveChatAccessVerdict returns pending.
    session.openAsOwner();
    session.reconnect();
    expect(session.handle.store.getState().snapshotLoaded).toBe(true);
    expect(session.handle.store.getState().connectionStatus).toBe("open");

    mountInChat();
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.status,
      ).toBe("sending");
    });
    expect(sendFrames()).toEqual([]);

    session.openAsOwner();
    await waitFor(() => {
      expect(sendFrames()).toHaveLength(1);
    });
  });

  it("holds dispatch on a read-only pool verdict until the woken stream settles an allowed snapshot", async () => {
    session.openWithSnapshotVerdict(
      "viewer",
      { kind: "bot" },
      { kind: "refused", code: "read-only-pool" },
      { kind: "published" },
    );

    mountInChat();
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.status,
      ).toBe("sending");
    });
    expect(sendFrames()).toEqual([]);

    session.reconnect();
    expect(sendFrames()).toEqual([]);

    session.openAsOwner();
    await waitFor(() => {
      expect(sendFrames()).toHaveLength(1);
    });
  });

  it("holds dispatch on refused('not-owner') even when snapshot.access.canAct is true, and dispatches once accessPublicationChanged allows it", async () => {
    session.openWithSnapshotVerdict(
      "owner",
      { kind: "bot" },
      { kind: "refused", code: "not-owner" },
      { kind: "published" },
    );

    mountInChat();
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.status,
      ).toBe("sending");
    });
    expect(sendFrames()).toEqual([]);

    session.changeAccessPublication(
      { kind: "bot" },
      { kind: "allowed" },
      { kind: "published" },
    );
    await waitFor(() => {
      expect(sendFrames()).toHaveLength(1);
    });
  });

  it("holds dispatch on refused('conflict') and unavailable('read-error') until accessPublicationChanged allows it", async () => {
    session.openWithSnapshotVerdict(
      "owner",
      { kind: "bot" },
      { kind: "refused", code: "conflict" },
      { kind: "conflict", cloudKind: "agent" },
    );

    mountInChat();
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.status,
      ).toBe("sending");
    });
    expect(sendFrames()).toEqual([]);

    session.changeAccessPublication(
      { kind: "bot" },
      { kind: "unavailable", reason: "read-error" },
      { kind: "unavailable", reason: "read-error" },
    );
    expect(sendFrames()).toEqual([]);

    session.changeAccessPublication(
      { kind: "bot" },
      { kind: "allowed" },
      { kind: "published" },
    );
    await waitFor(() => {
      expect(sendFrames()).toHaveLength(1);
    });
  });

  it("surfaces a reportable conflict toast and refuses the pending send on CHAT_KIND_CONFLICT", async () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    const warnSpy = vi.spyOn(toast, "warning");
    try {
      session.openAsOwner();

      mountInChat();
      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
      const sent = sendFrames()[0];

      session.rejectSend(
        sent.clientActionId,
        "Chat kind conflict",
        CHAT_KIND_CONFLICT_CODE,
      );

      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
        ).toBeNull();
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const [toastMessage, toastOptions] = warnSpy.mock.calls[0] ?? [];
      expect(toastMessage).toBe(conflictChatNotice("chat"));
      expect(toastOptions?.cancel).toMatchObject({ label: "Report issue" });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("surfaces a reportable unavailable-access toast and refuses the pending send on CHAT_ACCESS_UNAVAILABLE", async () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    const warnSpy = vi.spyOn(toast, "warning");
    try {
      session.openAsOwner();

      mountInChat();
      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
      const sent = sendFrames()[0];

      session.rejectSend(
        sent.clientActionId,
        "Chat access unavailable",
        "CHAT_ACCESS_UNAVAILABLE",
      );

      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
        ).toBeNull();
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const [toastMessage, toastOptions] = warnSpy.mock.calls[0] ?? [];
      expect(toastMessage).toBe(unavailableAccessNotice("chat"));
      expect(toastOptions?.cancel).toMatchObject({ label: "Report issue" });
    } finally {
      warnSpy.mockRestore();
    }
  });
});
