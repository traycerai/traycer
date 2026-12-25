import { testState } from "./new-conversation-modal-test-mocks";
import { expect, it, onTestFinished, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openModalWindow } from "./new-conversation-modal-desktop-window";

it("drops the queued modal write even while both notifications of an accepted Clear are parked", async () => {
  window.localStorage.clear();
  testState.editorRef = null;
  const main = await DesktopStateTestMain.create();
  onTestFinished(() => main.close());
  const open = main.openWindow.bind(main);
  const parkedAdmissions: Array<() => void> = [];
  const release = vi.spyOn(main, "openWindow").mockImplementation((id) => {
    const bridge = open(id);
    if (id !== "w2") return bridge;
    bridge.holdCleared = true;
    const onAdmission = bridge.onAdmission.bind(bridge);
    vi.spyOn(bridge, "onAdmission").mockImplementation((handler) =>
      onAdmission((admission) =>
        parkedAdmissions.push(() => handler(admission)),
      ),
    );
    onTestFinished(() => {
      bridge.releaseCleared();
      for (const deliver of parkedAdmissions) deliver();
    });
    return bridge;
  });
  const modal = await openModalWindow(main, "preferences-open", onTestFinished);
  release.mockRestore();
  const { DraftMirrorSession } =
    await import("@/lib/drafts/draft-mirror-session");
  const { collectNewChatDirtyWrites, newChatDraftIsDirty } =
    await import("@/stores/epics/new-conversation-modal-store");
  const { newChatTarget, composerDraftWrite } =
    await import("@/lib/drafts/draft-write-codec");
  const collected = Promise.withResolvers<void>();
  const liftHostBlock = Promise.withResolvers<void>();
  const upsert = vi.fn(() => Promise.reject(new Error("sent an old draft")));
  const streamClient = new FakeStreamClient(true);
  const session = new DraftMirrorSession({
    hostId: "host-a",
    timing: undefined,
    now: undefined,
    streamClient,
    rpc: {
      list: () =>
        Promise.resolve({ drafts: [], tombstones: [], snapshotSeq: 0 }),
      upsert,
      delete: () => Promise.resolve({ deleted: false }),
      retract: () => Promise.resolve({ retracted: false }),
      listCloud: () => null,
    },
    sink: {
      heldDraftIds: () => new Set(),
      heldDraftsForHost: () => [],
      renumber: () => undefined,
      copySpentDraft: () => null,
      applyUpsert: () => Promise.resolve(),
      openListing: () => ({
        queueUpsert: () => Promise.resolve({ installed: Promise.resolve() }),
        install: () => undefined,
        rememberSynced: () => undefined,
      }),
      flushEdit: () => undefined,
      applyDelete: () => undefined,
      applyCloudScope: () => undefined,
      rememberSynced: () => undefined,
      isDirty: newChatDraftIsDirty,
      isDeletePending: () => false,
      pendingDeletesForHost: () => [],
      settleDelete: () => undefined,
      dropAbsentFromList: () => undefined,
      adoptUnadoptedLandingDrafts: () => Promise.resolve(),
      collectDirtyWrites: () =>
        Promise.resolve(
          collectNewChatDirtyWrites().flatMap(({ epicId, patch }) => {
            if (patch.draftId === null || patch.content === null) return [];
            return [
              {
                generation: patch.generation,
                write: composerDraftWrite({
                  draftId: patch.draftId,
                  target: newChatTarget(epicId),
                  revision: patch.hostRevision,
                  lastTouchedAt: patch.lastTouchedAt,
                  kind: "new-chat",
                  content: patch.content,
                  selection: patch.selection,
                  runSettings: patch.settings,
                  workspace: patch.workspace,
                  closed: false,
                  supersedes: null,
                }),
              },
            ];
          }),
        ),
      prepareWrite: async (_hostId, write) => {
        collected.resolve();
        await liftHostBlock.promise;
        return write;
      },
    },
  });
  onTestFinished(() => session.close());
  session.start();
  await session.refresh();
  modal.type("before Clear");
  const { useNewConversationModalStore } =
    await import("@/stores/epics/new-conversation-modal-store");
  const draftId =
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.draftId;
  if (draftId === undefined || draftId === null)
    throw new Error("expected a modal draft");
  const queued = session.flush([draftId]);
  await collected.promise;
  await modal.clearInAnotherWindow();
  liftHostBlock.resolve();
  await queued;
  expect(parkedAdmissions).toHaveLength(1);
  expect(modal.draftText()).toBe("before Clear");
  expect(upsert).not.toHaveBeenCalled();
  expect(streamClient.sessions.flatMap(({ sentFrames }) => sentFrames)).toEqual(
    [],
  );
});
