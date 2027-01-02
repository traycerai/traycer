import {
  cleanup,
  harness,
  openRendererBeforeSnapshot,
  start,
  unrelatedTailMessage,
  windowedProofSnapshot,
} from "./mirrored-draft-delivery.fixture";
import { expect, it, vi } from "vitest";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  address,
  base,
  dispatchCaptured,
  identity,
  target,
} from "./mirrored-draft-delivery-test-support";

/** Each window loads its own modules, so each is told the owner anew. */
async function ownedBy(team: { id: string; name: string } | null) {
  const { installHostDirectoryRows, sandboxHostEntry } =
    await import("@/lib/sandboxes/__tests__/sandbox-host-directory-fixture");
  installHostDirectoryRows([sandboxHostEntry(identity.hostId, team)]);
}

it.each([
  { owner: "a new owner", team: { id: "team-1", name: "Team" } },
  { owner: "the same owner", team: null },
])(
  "shows a desktop message left open by a restart, and never sends it again, under $owner",
  async ({ team }) => {
    const { main, ledger, renderer } = await start();
    await ownedBy(null);
    renderer.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    await main.flush();
    const messageId = dispatchCaptured(renderer);
    await main.flush();
    await ledger.close();
    await main.quit();

    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    const reader = await openRendererBeforeSnapshot(
      restarted,
      reopened,
      "after-restart",
      null,
    );
    await ownedBy(team);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    cleanup.push(() => vi.useRealTimers());
    vi.setSystemTime(reopened.clock.now());
    const { store } = reader.session.handle;
    store.getState().bindComposerRestoreTarget(() => address);
    const callbacks = reader.session.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      windowedProofSnapshot({
        rowCount: 1,
        tailFromOrdinal: 0,
        tailMessages: [unrelatedTailMessage],
        queue: { status: "idle", items: [] },
      }),
    );
    callbacks.onSkeletonChunk({
      ...base,
      kind: "skeletonChunk",
      chunk: {
        epoch: 1,
        fromOrdinal: 0,
        isFinal: true,
        entries: [
          {
            rowId: unrelatedTailMessage.messageId,
            createdAt: unrelatedTailMessage.timestamp,
            role: "user",
            byteLength: 64,
            bodyDigest: "1",
          },
        ],
      },
    });
    expect(store.getState().pendingUserMessages).toMatchObject([
      { messageId, content: MESSAGE_CONTENT },
    ]);

    // A Retry finds no frame of it to send either.
    const prepare = vi.fn(() => true);
    await store
      .getState()
      .recoverUnsentMessage(messageId, { kind: "retry", prepare });
    expect(prepare).not.toHaveBeenCalled();

    // Nobody knows whether it arrived: it goes back to its box, which says so.
    reopened.clock.advance(HELD_LANDING_SEND_DEADLINE_MS + 1_000);
    await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS + 1_000);
    await restarted.flush();
    expect(reader.session.sent).toEqual([]);
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      MESSAGE_CONTENT,
    );
    expect(store.getState().errorNotices).toMatchObject([
      {
        code: "SEND_RESTORED",
        message:
          "Message was not confirmed after reconnect. Your draft was restored.",
      },
    ]);
    expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
  },
);
