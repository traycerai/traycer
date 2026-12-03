import { testState } from "./new-conversation-modal-test-mocks";
import { expect, it, onTestFinished, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { openModalWindow } from "./new-conversation-modal-desktop-window";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import type {
  LandingPlacement,
  LandingPlacementTarget,
} from "@/lib/composer/landing-placement";
import type { DraftDocument } from "@traycer/protocol/host";

// Keep the query policy's symbol identity through the two renderer imports.
vi.mock("@/lib/query/condition-poll-episode-coordinator", (importOriginal) =>
  importOriginal(),
);

vi.mock("@/lib/composer/landing-placement", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/composer/landing-placement")
  >()),
  resolveLandingPlacement: (
    target: LandingPlacementTarget,
  ): LandingPlacement =>
    target.resolvedHostId === null || target.client === null
      ? { kind: "refused", message: "no host" }
      : { kind: "ready", hostId: target.resolvedHostId, client: target.client },
}));

it.each(["preferences", "host list"] as const)(
  "does not revive a modal draft after both windows saw it through %s",
  async (source) => {
    window.localStorage.clear();
    testState.createChat.mockClear();
    testState.client = putOnlyRequester(testState.putBlob);
    const main = await DesktopStateTestMain.create();
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    onTestFinished(async () => {
      await ledger.close();
      await main.close();
    });
    async function install(windowId: string): Promise<void> {
      const port = await import("@/lib/persist/landing-sends-port");
      port.installDesktopLandingSends(ledger.openWindow(windowId).landingSends);
      const { useAuthStore } = await import("@/stores/auth/auth-store");
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-1", username: "tester" },
        profile: {
          userId: "user-1",
          userName: "tester",
          email: "tester@example.test",
        },
      });
    }
    const sender = await openModalWindow(
      main,
      { windowId: "w0", keepDefaultMode: true, install: () => install("w0") },
      onTestFinished,
    );
    const senderDrafts =
      await import("@/stores/epics/new-conversation-modal-store");
    const senderStore = senderDrafts.useNewConversationModalStore;

    await sender.act(async () => {
      sender.type("send this once");
      await main.flush();
    });
    const patch = senderStore.getState().draftPatchesByEpicId["epic-1"];
    if (patch === undefined || patch.draftId === null || patch.content === null)
      throw new Error("expected the draft");
    const { draftId, content } = patch;
    if (source === "host list") {
      await sender.act(async () => {
        senderStore.getState().setNewChatOwnerHostId("epic-1", "host-a");
        senderDrafts.newChatDraftRememberSynced(draftId, 1, patch.generation);
        await main.flush();
      });
    }
    const sibling = await openModalWindow(
      main,
      { windowId: "w1", keepDefaultMode: true, install: () => install("w1") },
      onTestFinished,
    );
    const siblingMirror = await import("@/lib/drafts/draft-mirror-coordinator");
    if (source === "host list") {
      const { composerDraftWrite } =
        await import("@/lib/drafts/draft-write-codec");
      const write = composerDraftWrite({
        draftId,
        kind: "new-chat",
        target: { epicId: "epic-1", chatId: null, blockId: null },
        revision: 1,
        lastTouchedAt: patch.lastTouchedAt,
        workspace: patch.workspace,
        supersedes: null,
        content,
        selection: patch.selection,
        runSettings: patch.settings,
        composerMode: patch.composerMode,
        closed: false,
      });
      const offered: DraftDocument = {
        ...write,
        kind: "new-chat",
        ownerHostId: "host-a",
        origin: "own",
        adoption: { state: "adopted", hostId: "host-a" },
        publication: {
          status: "unpublished",
          lastPublishedAt: null,
          publishedRevision: null,
          halted: null,
        },
      };
      await sender.act(async () => {
        await siblingMirror.applyIncomingDraftDocument(offered);
        await main.flush();
      });
    }
    expect(sibling.editorText()).toBe("send this once");
    expect(sender.editorText()).toBe("send this once");
    const settled = Promise.withResolvers<void>();
    onTestFinished(
      ledger.store.onRetirementChange(() => {
        if (ledger.store.retiredState(draftId) === "retired") settled.resolve();
      }),
    );
    testState.createChat.mockResolvedValueOnce({
      chatId: "opened-chat",
      initialTurnStarted: true,
    });
    await sender.submit();
    expect(testState.createChat).toHaveBeenCalledTimes(1);
    await sender.act(async () => {
      await settled.promise;
      await main.flush();
    });
    expect(sibling.draftText()).toBeNull();
    expect(sender.draftText()).toBeNull();
    expect(sibling.editorText()).toBe("");
  },
);
