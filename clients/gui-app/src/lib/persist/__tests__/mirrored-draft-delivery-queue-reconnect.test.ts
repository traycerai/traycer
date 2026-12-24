import {
  openRenderer,
  start,
  editedContent,
  reopenSuccessorObserver,
  queueWithPrompt,
  submitTrackedQueueEdit,
  reconnectWithQueue,
} from "./mirrored-draft-delivery.fixture";
import { expect, it, vi } from "vitest";
import {
  FaultyLandingSendsFs,
  isLandingSendsFile,
} from "./landing-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { address, base, target } from "./mirrored-draft-delivery-test-support";

it.each([
  "reconnect snapshot",
  "replacement snapshot",
  "accepted transcript message",
  "late queue update with unread ledger",
  "replacement snapshot after a failed association write",
  "replacement snapshot with an unread send ledger",
])(
  "retires an accepted queue edit without its action acknowledgement using %s",
  async (path) => {
    const { main, ledger, renderer: sender } = await start();
    sender.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, editedContent, null);
    const { draftId } = sender.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected a draft");
    await main.flush();
    const original = queueWithPrompt(MESSAGE_CONTENT);
    const unreadRecovery =
      path === "replacement snapshot with an unread send ledger";
    if (path === "replacement snapshot after a failed association write")
      ledger.fs.failNext = "write";
    submitTrackedQueueEdit(sender, original, "save");
    sender.session
      .callbacks()
      .onQueueChanged({ ...base, kind: "queueChanged", queue: original });
    expect(ledger.view().deliveries).toEqual([]);
    sender.composer.detachComposerDraftAfterDispatch(address);
    if (path === "replacement snapshot after a failed association write")
      ledger.clock.advance(1_000);

    let observer = sender;
    let active = ledger;
    const edited = queueWithPrompt(editedContent);
    const readFile = ledger.fs.readFile.bind(ledger.fs);
    const holdRecovery = unreadRecovery
      ? vi
          .spyOn(FaultyLandingSendsFs.prototype, "readFile")
          .mockImplementation((path) => {
            if (isLandingSendsFile(path))
              throw Object.assign(new Error("unreadable send ledger"), {
                code: "EACCES",
              });
            return readFile(path);
          })
      : null;
    if (path !== "reconnect snapshot") {
      // Losing the renderer can leave main with the only copy of this association.
      ledger.closeWindow("w1");
      main.closeWindow("w1");
      ({ active, observer } = await reopenSuccessorObserver(
        main,
        ledger,
        false,
        "before-snapshot",
      ));
      observer.session.callbacks().onConnectionStatus("open", null, null, null);
      expect(active.store.retiredState(draftId)).toBe(
        unreadRecovery ? "unknown" : "retired",
      );
    }

    if (path === "late queue update with unread ledger") {
      const read = vi.spyOn(active.fs, "readFile").mockImplementation(() => {
        throw new Error("temporarily unreadable landing sends");
      });
      try {
        active.store.load();
        observer.session
          .callbacks()
          .onQueueChanged({ ...base, kind: "queueChanged", queue: edited });
        expect(active.view().deliveries).toMatchObject([{ draftId }]);
      } finally {
        read.mockRestore();
      }
      active.store.load();
    } else if (path === "accepted transcript message") {
      observer.session.callbacks().onMessageAccepted({
        ...base,
        kind: "messageAccepted",
        message: {
          role: "user",
          messageId: "queued-message",
          sender: { type: "user", userId: target.accountId },
          message: {
            kind: "user",
            content: editedContent,
            browserAnnotations: [],
          },
          timestamp: 2,
          sessionAnchor: null,
        },
      });
    } else {
      reconnectWithQueue(observer, edited);
    }
    if (holdRecovery !== null) {
      holdRecovery.mockRestore();
      active.clock.advance(1_000);
    }

    const state = observer.session.handle.store.getState();
    const observed =
      path === "accepted transcript message"
        ? state.messages[0]
        : state.queue.items[0];
    expect(observed).toMatchObject({ message: { content: editedContent } });
    expect(observer.session.handle.store.getState().queueEditRecords).toEqual(
      {},
    );
    expect(
      observer.session.handle.store.getState().failedSendRestoration,
    ).toBeNull();
    expect(active.store.retiredState(draftId)).toBe("retired");
    expect(active.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    await main.flush();
    const reopened = await openRenderer(main, active, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);
