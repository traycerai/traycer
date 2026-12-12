import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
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
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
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

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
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
      await settle();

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
    await settle();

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
    await settle();

    expect(composer.editor.clears).toEqual([]);
    expect(composer.heldDraft()).toEqual(EDITED);
  });

  it("asks once when Enter is pressed again while the first create is out", async () => {
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(ASKED);

    composer.submit();
    composer.submit();

    expect(createChatCapture.calls).toHaveLength(1);
  });
});

describe("a bare /btw in a bot's chat on the desktop", () => {
  it("retires the draft's delivery as any handled command does, and opens a fresh thread", async () => {
    desktop.deliveries = [DELIVERY];
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(doc(COMMAND));

    composer.submit();

    expect(desktop.startFreshThread).toHaveBeenCalledWith(
      EPIC_ID,
      CHAT_ARTIFACT.id,
    );
    expect(desktop.recorded).toHaveBeenCalledWith([DELIVERY]);
    expect(createChatCapture.calls).toEqual([]);
  });
});
