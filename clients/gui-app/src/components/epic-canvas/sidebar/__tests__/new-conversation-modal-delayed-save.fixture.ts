import { awaitTestEvent } from "@/__tests__/await-test-event";
import { testState } from "./new-conversation-modal-test-mocks";
import { expect, it, onTestFinished, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { openModalWindow } from "./new-conversation-modal-desktop-window";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import type {
  LandingPlacement,
  LandingPlacementTarget,
} from "@/lib/composer/landing-placement";
import type { DraftDocument } from "@traycer/protocol/host";

// These ordering cases mount the editor on a reachable host. Fail if the
// alternative pool view mounts so its graph is never needed for this fixture.
vi.mock("@/components/composer/pool-composer-actions", () => ({
  PoolComposerActions: () => {
    throw new Error("the delayed-save fixture requires a reachable computer");
  },
}));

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

type SaveStep = "retire" | "save" | "mirror";
type SaveOrder = readonly [SaveStep, SaveStep, SaveStep];
interface DelayedSaveCase {
  readonly order: SaveOrder;
  readonly start: "empty" | "leftover";
  readonly edit: boolean;
}

export function testDelayedSaves(
  orders: readonly SaveOrder[],
  starts: readonly DelayedSaveCase["start"][],
  edit: boolean,
): void {
  const cases = starts.flatMap((start) =>
    orders.map((order) => ({ order, start, edit })),
  );
  it.each(cases)(
    "settles the submitted modal version ($start, $order, sibling edit: $edit)",
    async ({ order, start, edit }) => {
      window.localStorage.clear();
      testState.createChat.mockClear();
      testState.client = putOnlyRequester(testState.putBlob);
      const main = await DesktopStateTestMain.create();
      const ledger = await LandingSendsTestMain.attach(
        main.service,
        main.directory,
        new ManualSendsClock(),
      );
      const save = Promise.withResolvers<void>();
      const echo = Promise.withResolvers<void>();
      onTestFinished(async () => {
        save.resolve();
        echo.resolve();
        await ledger.close();
        await main.close();
      });

      const arrived = Promise.withResolvers<void>();
      let echoArrived = false;
      let applyingEcho = false;
      let parkSibling = false;
      const siblingNotices: Array<() => void> = [];
      const openWindow = main.openWindow.bind(main);
      vi.spyOn(main, "openWindow").mockImplementation((windowId) => {
        const bridge = openWindow(windowId);
        if (windowId !== "w2" && windowId !== "w1") return bridge;
        const setItem = bridge.setItem.bind(bridge);
        if (windowId === "w1") {
          const receive = bridge.receive.bind(bridge);
          bridge.receive = (change) => {
            if (
              parkSibling &&
              change.kind === "record" &&
              change.id.key === "traycer-gui-app:new-conversation-drafts"
            )
              siblingNotices.push(() => receive(change));
            else receive(change);
          };
        }
        bridge.setItem = (request) => {
          const delayed =
            request.id.key === "traycer-gui-app:new-conversation-drafts" &&
            (windowId === "w1"
              ? applyingEcho
              : request.edit?.fields.some(
                  (field) =>
                    field.kind === "set" &&
                    typeof field.value === "string" &&
                    field.value.includes("send this once"),
                ) === true);
          if (!delayed) return setItem(request);
          if (windowId === "w2") {
            arrived.resolve();
            return save.promise.then(() => setItem(request));
          }
          echoArrived = true;
          return echo.promise.then(() => setItem(request));
        };
        return bridge;
      });

      async function install(windowId: string): Promise<void> {
        const port = await import("@/lib/persist/landing-sends-port");
        port.installDesktopLandingSends(
          ledger.openWindow(windowId).landingSends,
        );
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
      const modal = await openModalWindow(
        main,
        { install: () => install("w2") },
        onTestFinished,
      );
      if (start === "leftover") {
        modal.typeAuthor("older draft ");
        await main.flush();
      }
      modal.typeAuthor("send this once");
      await awaitTestEvent(
        arrived.promise,
        "the modal save did not reach the held bridge write",
      );
      const { useNewConversationModalStore } =
        await import("@/stores/epics/new-conversation-modal-store");
      const draftId =
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.draftId;
      if (draftId === null || draftId === undefined)
        throw new Error("expected the submitted draft");
      const hostAnswer = Promise.withResolvers<{
        chatId: string;
        initialTurnStarted: boolean;
      }>();
      testState.createChat.mockReturnValueOnce(hostAnswer.promise);
      const offered: DraftDocument = {
        draftId,
        kind: "new-chat",
        target: { epicId: "epic-1", chatId: null, blockId: null },
        revision: 1,
        lastTouchedAt: 1,
        workspace: null,
        supersedes: null,
        ownerHostId: "host-a",
        origin: "own",
        adoption: { state: "adopted", hostId: "host-a" },
        publication: {
          status: "unpublished",
          lastPublishedAt: null,
          publishedRevision: null,
          halted: null,
        },
        portable: {
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "old host echo" }],
              },
            ],
          },
          selection: null,
          runSettings: null,
          composerMode: "chat",
          blobHashes: [],
          closed: false,
        },
      };
      const sibling = await openModalWindow(
        main,
        {
          windowId: "w1",
          install: async () => {
            await install("w1");
            const mirror =
              await import("@/lib/drafts/draft-mirror-coordinator");
            applyingEcho = true;
            await mirror.applyIncomingDraftDocument(offered);
            applyingEcho = false;
          },
        },
        onTestFinished,
      );
      expect(echoArrived).toBe(true);
      if (edit) expect(sibling.editorText()).toBe("send this once");
      parkSibling = edit;
      const retired = Promise.withResolvers<void>();
      const notices = ledger
        .openWindow("observer")
        .landingSends.onChange((view) => {
          if (view?.deliveries.some((delivery) => delivery.draftId === draftId))
            retired.resolve();
        });
      onTestFinished(() => notices.dispose());
      await modal.submit();
      expect(testState.createChat).toHaveBeenCalledTimes(1);
      modal.unmount();

      const finish = {
        retire: async () => {
          hostAnswer.resolve({
            chatId: "chat-created",
            initialTurnStarted: true,
          });
          await awaitTestEvent(
            retired.promise,
            `main did not publish retirement of modal draft ${draftId}`,
          );
        },
        save: async () => {
          save.resolve();
          await save.promise;
        },
        mirror: async () => {
          echo.resolve();
          await echo.promise;
        },
      };
      for (const step of order) {
        await sibling.act(async () => {
          await finish[step]();
          await main.flush();
          if (step === "mirror" && edit) {
            sibling.typeAuthor(" plus a real edit");
            parkSibling = false;
            for (const apply of siblingNotices.splice(0)) apply();
            await main.flush();
          }
        });
      }

      const text = edit ? "send this once plus a real edit" : null;
      expect(sibling.draftText()).toBe(text);
      expect(sibling.editorText()).toBe(text ?? "");
      if (!edit) expect(modal.draftText()).toBeNull();
      await launchDesktopDraftWindow(main, "reopened", null);
      const reopened =
        await import("@/stores/epics/new-conversation-modal-store");
      const row =
        reopened.useNewConversationModalStore.getState().draftPatchesByEpicId[
          "epic-1"
        ];
      if (text === null) {
        expect(row?.content).toBeUndefined();
      } else {
        expect(row?.draftId).not.toBe(draftId);
        expect(row?.content).toMatchObject({
          content: [{ content: [{ text }] }],
        });
      }
    },
  );
}
