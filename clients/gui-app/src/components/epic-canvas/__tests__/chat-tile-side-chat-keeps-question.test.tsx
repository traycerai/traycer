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
  EPIC_ID,
  CHAT_ARTIFACT,
  chatIsClassic,
  cleanUpQueueEditTileTest,
  editingPillQueueItemId,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  BOT_ID,
  doc,
  mountComposer,
  mountSideChatTile,
} from "./chat-tile-side-chat-support";

const DELIVERY = {
  draftId: "draft-of-the-side-question",
  target: { hostId: CHAT_ARTIFACT.hostId, accountId: "owner-1" },
} satisfies DesktopDraftDelivery;

const desktop = vi.hoisted(() => ({
  deliveries: [] as DesktopDraftDelivery[],
  recorded: vi.fn(),
  startFreshThread: vi.fn(),
  openForkedThread: vi.fn(),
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

vi.mock("@/lib/bots-in-tasks/start-thread", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/bots-in-tasks/start-thread")>()),
  startFreshThread: desktop.startFreshThread,
  openForkedThread: desktop.openForkedThread,
}));

const COMMAND: JsonContent = {
  type: "slashCommand",
  attrs: { commandName: "btw" },
};
const ASKED = doc(COMMAND, { type: "text", text: " why is it slow?" });
const EDITED = doc({ type: "text", text: "something else I typed" });

beforeEach(() => {
  resetQueueEditTileTest();
  chatIsClassic(true);
  desktop.deliveries = [];
  desktop.recorded.mockReset();
  desktop.startFreshThread.mockReset();
  desktop.openForkedThread.mockReset();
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
    ["a thread of the bot", 6],
    ["a fork of the chat", 5],
  ] as const)(
    "%s that the host refuses leaves the question in the box",
    async (_what, createChatMinor) => {
      await mountSideChatTile("bot", createChatMinor, true);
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

  it("in a thread's chat forks that thread into a sibling of the same bot", async () => {
    await mountSideChatTile("thread", 6, true);
    const composer = mountComposer(ASKED);

    composer.submit();

    expect(createChatCapture.calls).toHaveLength(1);
    const { request } = createChatCapture.calls[0];
    expect(request.parentId).toBe(BOT_ID);
    expect(request.thread?.botChatId).toBe(BOT_ID);
    expect(request.forkSource).toMatchObject({
      boundary: "latest",
      sourceChatId: CHAT_ARTIFACT.id,
    });
  });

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

describe("a bare /btw in a bot's chat on the desktop", () => {
  it("forks the bot into a thread, retires the draft's delivery as any handled command does, and opens the made thread", async () => {
    desktop.deliveries = [DELIVERY];
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(doc(COMMAND));

    composer.submit();

    expect(createChatCapture.calls).toHaveLength(1);
    const { request, reply } = createChatCapture.calls[0];
    expect(request.initialMessage).toBeNull();
    expect(request.thread?.botChatId).toBe(CHAT_ARTIFACT.id);
    expect(request.forkSource).toMatchObject({
      boundary: "latest",
      sourceChatId: CHAT_ARTIFACT.id,
    });
    expect(desktop.openForkedThread).not.toHaveBeenCalled();

    await act(async () => {
      reply.resolve({ chatId: "thread-1" });
      await reply.promise;
    });
    await composer.settled();

    expect(desktop.recorded).toHaveBeenCalledWith([DELIVERY]);
    expect(desktop.openForkedThread).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: EPIC_ID, chatId: "thread-1" }),
    );
    expect(desktop.startFreshThread).not.toHaveBeenCalled();
  });
});
