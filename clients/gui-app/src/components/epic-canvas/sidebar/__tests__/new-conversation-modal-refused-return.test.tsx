import { testState } from "./new-conversation-modal-test-mocks";
import { expect, it, onTestFinished, vi } from "vitest";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { holdComposerProjections } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { openModalWindow } from "./new-conversation-modal-desktop-window";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type {
  LandingPlacement,
  LandingPlacementTarget,
} from "@/lib/composer/landing-placement";

// Keep the query policy's symbol identity through the renderer import.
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

it.each([
  { account: "no chosen account", chosen: false },
  { account: "a chosen account", chosen: true },
])(
  "returns a refused create's message to the New bot box, sent with $account",
  async ({ chosen }) => {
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
    // Wraps the window's bridge, so it goes in before the window opens.
    const notices = holdComposerProjections(main, "w2");
    onTestFinished(() => notices.release());
    const modal = await openModalWindow(
      main,
      {
        install: async () => {
          const port = await import("@/lib/persist/landing-sends-port");
          port.installDesktopLandingSends(ledger.openWindow("w2").landingSends);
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
        },
      },
      onTestFinished,
    );
    const drafts = await import("@/stores/epics/new-conversation-modal-store");
    const box = () =>
      drafts.useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-1"
      ];
    await modal.act(async () => {
      modal.typeAuthor("send this once");
      await main.flush();
    });
    // Settings without the default-account mark are a chosen account's.
    if (chosen)
      await modal.act(async () => {
        drafts.useNewConversationModalStore
          .getState()
          .setSettings("epic-1", PICKED_SETTINGS);
        drafts.recordNewChatAuthoredEdit("epic-1");
        await main.flush();
      });
    const answer = Promise.withResolvers<CreateChatResponseV12>();
    testState.createChat.mockReturnValueOnce(answer.promise);

    await modal.submit();
    expect(testState.createChat).toHaveBeenCalledTimes(1);
    const request = testState.createChat.mock.calls[0][0];
    const sentSettings = request.initialMessage?.settings;
    await modal.act(() => main.flush());
    expect(modal.draftText()).toBeNull();

    notices.hold();
    await modal.act(async () => {
      answer.resolve({
        chatId: request.chatId,
        refusal: {
          kind: "missing-attachment-bytes",
          message: "An image is missing.",
          remedy: "Add it again.",
        },
      });
      await answer.promise;
    });

    expect(modal.draftText()).toBe("send this once");
    expect(box()?.settings).toEqual(sentSettings);
    expect(box()?.accountFollowsDefault === true).toBe(!chosen);

    await modal.act(() => main.flush());
    expect(notices.count()).toBeGreaterThan(0);
    await modal.act(async () => {
      notices.release();
      await main.flush();
    });

    expect(modal.draftText()).toBe("send this once");
    expect(box()?.settings).toEqual(chosen ? PICKED_SETTINGS : sentSettings);
    expect(box()?.accountFollowsDefault === true).toBe(!chosen);
  },
);
