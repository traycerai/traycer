import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { DesktopDraftDelivery } from "@traycer-clients/shared/landing-send-operations";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { createChatCapture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  chatIsClassic,
  chatHarness,
  cleanUpQueueEditTileTest,
  editingPillQueueItemId,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  doc,
  mountComposer,
  mountSideChatTile,
} from "./chat-tile-side-chat-support";
import { drawQueueAsRows } from "./queue-rows-test-support";

const DELIVERY = {
  draftId: "draft-of-the-side-question",
  target: { hostId: CHAT_ARTIFACT.hostId, accountId: "owner-1" },
} satisfies DesktopDraftDelivery;

const desktop = vi.hoisted(() => ({
  deliveries: [] as DesktopDraftDelivery[],
  recorded: vi.fn(),
}));

// The desktop's mirror hands the submit its draft's deliveries.
vi.mock("@/lib/drafts/draft-mirror-coordinator", async (importActual) => ({
  ...(await importActual<
    typeof import("@/lib/drafts/draft-mirror-coordinator")
  >()),
  captureComposerDraftDeliveries: () =>
    desktop.deliveries.length === 0
      ? {}
      : { draftDeliveries: desktop.deliveries },
}));

vi.mock("@/lib/persist/landing-sends-port", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/persist/landing-sends-port")>()),
  recordDesktopDraftDeliveries: desktop.recorded,
}));

const COMMAND: JsonContent = {
  type: "slashCommand",
  attrs: { commandName: "btw" },
};
const ASKED = doc(COMMAND, { type: "text", text: " why is it slow?" });
const EDITED = doc({ type: "text", text: "something else I typed" });

beforeEach(drawQueueAsRows);

beforeEach(() => {
  resetQueueEditTileTest();
  chatIsClassic(true);
  desktop.deliveries = [];
  desktop.recorded.mockReset();
});
afterEach(() => {
  resetNegotiatedManifests();
  cleanUpQueueEditTileTest();
});

function taskUpdatingError(): HostRpcError {
  return new HostRpcError({
    code: "TASK_UPDATING",
    message: "refused",
    requestId: "req-task-updating",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

describe("/btw whose create is out", () => {
  it.each([
    ["a thread of the bot", "bot", 6],
    ["a fork of a worker", "agent", 5],
  ] as const)(
    "%s that the host refuses leaves the question in the box",
    async (_what, kind, createChatMinor) => {
      await mountSideChatTile(kind, createChatMinor, true);
      const composer = mountComposer(ASKED);

      composer.submit();
      expect(createChatCapture.calls).toHaveLength(1);
      await act(async () => {
        const { reply } = createChatCapture.calls[0];
        reply.reject(taskUpdatingError());
        await reply.promise.catch(() => undefined);
      });
      await composer.settled();

      expect(composer.editor.clears).toEqual([]);
      expect(composer.heldDraft()).toEqual(ASKED);
    },
  );

  it("clears the box once the host accepts it", async () => {
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(ASKED);

    composer.submit();
    expect(composer.editor.clears).toEqual([]);
    await act(async () => {
      const { reply } = createChatCapture.calls[0];
      reply.resolve({ chatId: "thread-1", initialTurnStarted: true });
      await reply.promise;
    });
    await composer.settled();

    expect(composer.editor.clears).toHaveLength(1);
    expect(readComposerDraftSnapshot(composer.address).content).not.toEqual(
      ASKED,
    );
  });

  it("keeps what the person typed meanwhile, when the host accepts it", async () => {
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(ASKED);

    composer.submit();
    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(composer.address, EDITED, null);
    });
    await act(async () => {
      const { reply } = createChatCapture.calls[0];
      reply.resolve({ chatId: "thread-1", initialTurnStarted: true });
      await reply.promise;
    });
    await composer.settled();

    expect(composer.editor.clears).toEqual([]);
    expect(composer.heldDraft()).toEqual(EDITED);
  });

  it("asks once when Enter is pressed again while the first create is out: the tile refuses it", async () => {
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(ASKED);

    composer.submit();
    composer.submit();

    expect(createChatCapture.calls).toHaveLength(1);
  });
});

describe("/btw asked while a queued message is edited", () => {
  const QUEUED_ID = "queue-untouched";

  async function askWhileEditing() {
    await mountSideChatTile("bot", 6, true);
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    await waitFor(() => {
      expect(editingPillQueueItemId()).toBe(QUEUED_ID);
    });
    const first = mountComposer(ASKED);
    first.submit();
    // Ending the edit replaces the composer; its question is still in the box.
    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    first.unmount();
    return mountComposer(ASKED);
  }

  it("asks once when the retained question is submitted again from the replaced composer", async () => {
    const second = await askWhileEditing();

    second.submit();
    await second.settled();

    expect(createChatCapture.calls).toHaveLength(1);
    expect(second.heldDraft()).toEqual(ASKED);
  });

  it.each(["accepts", "refuses"] as const)(
    "asks again once the first create settles and the host %s it",
    async (outcome) => {
      const second = await askWhileEditing();

      await act(async () => {
        const { reply } = createChatCapture.calls[0];
        if (outcome === "accepts") reply.resolve({ chatId: "thread-1" });
        else reply.reject(taskUpdatingError());
        await reply.promise.catch(() => undefined);
      });
      await second.settled();
      second.submit();

      expect(createChatCapture.calls).toHaveLength(2);
    },
  );
});

describe("a bare /btw asked while a queued message is edited", () => {
  it.each([
    ["a thread of the bot", "bot"],
    ["a sibling thread", "thread"],
  ] as const)(
    "makes %s, ends the edit and leaves the queued message queued",
    async (_what, kind) => {
      await mountSideChatTile(kind, 6, true);
      fireEvent.click(
        screen.getByRole("button", { name: "Edit queued message" }),
      );
      await waitFor(() => {
        expect(editingPillQueueItemId()).toBe("queue-untouched");
      });
      const composer = mountComposer(doc(COMMAND));

      composer.submit();

      expect(createChatCapture.calls).toHaveLength(1);
      const { request, reply } = createChatCapture.calls[0];
      expect(request.initialMessage ?? null).toBeNull();
      await act(async () => {
        reply.resolve({ chatId: "side-1" });
        await reply.promise;
      });
      await composer.settled();

      await waitFor(() => {
        expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
      });
      expect(
        chatHarness.sent.some((frame) => frame.kind === "queueCancel"),
      ).toBe(false);
    },
  );
});

describe("a bare /btw in a bot's chat on the desktop", () => {
  it("retires the draft's delivery as any handled command does, once the host makes the thread", async () => {
    desktop.deliveries = [DELIVERY];
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(doc(COMMAND));

    composer.submit();

    expect(desktop.recorded).not.toHaveBeenCalled();
    await act(async () => {
      const { reply } = createChatCapture.calls[0];
      reply.resolve({ chatId: "thread-1" });
      await reply.promise;
    });
    await composer.settled();

    expect(desktop.recorded).toHaveBeenCalledWith([DELIVERY]);
  });
});
