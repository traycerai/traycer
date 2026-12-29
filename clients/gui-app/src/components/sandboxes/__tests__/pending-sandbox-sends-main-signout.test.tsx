import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "fake-indexeddb/auto";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import type { DraftDocument } from "@traycer/protocol/host/drafts/schemas";
import { restoreLegendListTestClock } from "@/components/chat/__tests__/legend-list-test-environment";
import * as main from "@/lib/auth/__tests__/main-owns-retirement.fixture";
import { bindDesktopAccountRetirement } from "../../../../../desktop/src/electron-main/desktop-state/desktop-account-retirement";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  UndeliveredSendsTestMain,
  ManualSendsClock,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";

function signInRenderer(
  authStore: typeof import("@/stores/auth/auth-store").useAuthStore,
  account: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  },
): void {
  act(() => {
    authStore.getState().setSignedIn(
      {
        userId: account.id,
        userName: account.name,
        email: account.email,
      },
      { userId: account.id, username: account.name },
      [],
    );
  });
}

function requiredValue<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}

function seedAwakeStage(
  awake: boolean,
  begin: () => void,
  report: () => void,
): void {
  if (!awake) return;
  begin();
  report();
}

async function settlePairSession(
  activePair: main.Pair,
  expectedUserId: string | null,
): Promise<void> {
  await main.waitInflight(activePair.bus);
  await vi.waitFor(() => {
    expect(activePair.session.get().status).toBe(
      expectedUserId === null ? "signed-out" : "signed-in",
    );
    expect(main.windowFace(activePair.first).userId).toBe(expectedUserId);
    expect(main.windowFace(activePair.second).userId).toBe(expectedUserId);
  });
  await activePair.main.service.flush();
}

/** A closed landing main stays drained and schedules no further window-file write. */
function expectRetiredDiskQuiet(
  retired: LandingSendsTestMain,
  changeCount: number,
): void {
  expect(retired.disk.isDrained()).toBe(true);
  expect(retired.disk.changeCount()).toBe(changeCount);
}

// Let Vitest transform the sandbox graph during collection. The fixture
// hoists its own mocks. Each desktop window resets modules, so the cases
// still import fresh stores after installing their desktop bridges.
await import("./pending-sandbox-send-fixture");

const CASE_TIMEOUT_MS = 60_000;

describe("pending sandbox sends across registered account sign-out", () => {
  // The collected fixture installs a fake clock for list rendering. Desktop
  // sign-out waits for real filesystem and IPC callbacks.
  beforeEach(restoreLegendListTestClock);
  main.setupMainRetirementSuite();

  it.each(["delivers", "cancels", "clears"] as const)(
    "keeps A's waiting message private from B and %s it for A",
    async (outcome) => {
      const cleanupHold: main.WriteHold = { left: 0, held: 0, release: null };
      const pair = await main.bootPair(
        "account-a-token",
        main.ACCOUNT_A,
        main.PROFILE_A,
        { realWatcher: false, serviceFs: main.holdingFs(cleanupHold) },
      );
      const stopRetirement = main.registerDesktopStateRemovalIpc(pair);
      const clock = new ManualSendsClock();
      const sendsMain = await UndeliveredSendsTestMain.attach({
        service: pair.main.service,
        folder: pair.main.directory,
        clock,
        fs: nodeUndeliveredSendsFs,
      });
      const draftAccount = [
        pair.main.service,
        pair.main.directory,
        clock,
        pair.session,
      ] as const;
      let landingMain =
        outcome === "cancels"
          ? await LandingSendsTestMain.attachWithDraftAccountAndWindows(
              draftAccount,
              (windows) => windows.followAccounts(pair.main.admissions),
            )
          : await LandingSendsTestMain.attachWithDraftAccount(...draftAccount);
      await launchDesktopDraftWindow(pair.main, "driver-window", null);
      vi.doUnmock("@/lib/host");
      const landingWindow = landingMain.openWindow("driver-window");
      const { installDesktopUndeliveredSends, resetUndeliveredSendsForTests } =
        await import("@/lib/persist/undelivered-sends-port");
      installDesktopUndeliveredSends(sendsMain.bridgeFor("driver-window"));
      const landingPort = await import("@/lib/persist/landing-sends-port");
      landingPort.installDesktopLandingSends(landingWindow.landingSends);
      const fixture = await import("./pending-sandbox-send-fixture");
      fixture.answerReadySettings();
      const { EpicSessionLifecycleBridge } =
        await import("@/providers/auth-lifecycle-bridge");
      const { usePendingSandboxSendStore } =
        await import("@/stores/sandboxes/pending-sandbox-send-store");
      const { pendingDispatchInFlight } =
        await import("@/lib/sandboxes/pending-sandbox-dispatch");
      async function waitForDispatchDelivered(id: string): Promise<void> {
        await vi.waitFor(() => {
          expect(pendingDispatchInFlight(id)).toBe(false);
          expect(usePendingSandboxSendStore.getState().sends[id]).toBeDefined();
          expect(
            usePendingSandboxSendStore.getState().sends[id]?.delivery,
          ).not.toBeNull();
        });
      }
      const { useAuthStore } = await import("@/stores/auth/auth-store");
      const landing = await import("@/stores/home/landing-draft-store");
      const { useLandingDraftStore } = landing;
      const {
        recordComposerAuthoredEdit,
        readComposerDraftSnapshot,
        useComposerDraftStore,
      } = await import("@/stores/composer/composer-draft-store");
      await useComposerDraftStore.persist.rehydrate();
      const { captureComposerDraftDeliveries } =
        await import("@/lib/drafts/draft-mirror-coordinator");
      const { sandboxSummaryFixture } =
        await import("@/hooks/sandboxes/__tests__/sandbox-fixtures");
      const { readStagedSandbox, useStagedSandboxStore } =
        await import("@/stores/composer/staged-sandbox-store");
      const { pendingSendSurfaceKey } =
        await import("@/stores/sandboxes/pending-sandbox-send-store");
      const { persistKey, recordMapStorageKey, STORE_KEYS } =
        await import("@/lib/persist/keys");
      const { pendingSend, PICKED_SETTINGS } =
        await import("@/lib/sandboxes/__tests__/pending-send-fixtures");
      let stopAccountRetirement = bindDesktopAccountRetirement(
        pair.main.service,
        pair.session,
        {
          undelivered: sendsMain.store,
          landing: landingMain.store,
          windows: landingMain.disk,
          liveWindows: () => landingMain.windows,
        },
      );
      let signOut: Promise<boolean> | null = null;
      let retiredLandingMain: LandingSendsTestMain | null = null;
      let retiredDiskChangeCount = 0;
      let authLifecycle: { unmount(): void } | null = null;

      try {
        signInRenderer(useAuthStore, main.ACCOUNT_A);
        authLifecycle = render(
          <EpicSessionLifecycleBridge>{null}</EpicSessionLifecycleBridge>,
        );
        const draftAddress = { epicId: "epic-1", chatId: "saved-composer" };
        const messageContent = {
          type: "doc" as const,
          content: [
            {
              type: "paragraph" as const,
              content: [
                { type: "text" as const, text: "private waiting message" },
              ],
            },
          ],
        };
        useComposerDraftStore
          .getState()
          .replaceDraft(draftAddress, messageContent, null);
        recordComposerAuthoredEdit(draftAddress);
        await pair.main.service.flush();
        const savedDraft = readComposerDraftSnapshot(draftAddress);
        const draftId = requiredValue(
          savedDraft.draftId,
          "saved composer draft has no id",
        );
        const draftDeliveries = captureComposerDraftDeliveries(
          draftAddress,
          fixture.SANDBOX_HOST,
        ).draftDeliveries;
        const draftSource = requiredValue(
          draftDeliveries?.find((delivery) => delivery.source !== undefined)
            ?.source,
          "saved composer draft has no take source",
        );
        expect(draftSource.row).toContain("private waiting message");

        useStagedSandboxStore
          .getState()
          .stage(fixture.SURFACE, fixture.NEW_TARGET);
        const restoreLocks = fixture.installImmediateExclusiveLocks();
        const { handPendingSandboxSend, pendingSandboxRecoveryDraftId } =
          await import("@/lib/sandboxes/pending-sandbox-send");
        let handedSendId: string | null;
        try {
          handedSendId = handPendingSandboxSend({
            fromSurfaceKey: fixture.SURFACE,
            epicId: "epic-1",
            request: { kind: "chat", parentId: null, placement: null },
            content: messageContent,
            draftDeliveries,
            text: "private waiting message",
            settings: PICKED_SETTINGS,
            epicConfirmed: true,
            now: Date.now(),
          });
        } finally {
          restoreLocks();
        }
        const sendId = requiredValue(
          handedSendId,
          "draft send handoff was refused",
        );
        expect(landingMain.store.retiredState(draftId)).toBe("retired");
        const send = usePendingSandboxSendStore.getState().sends[sendId];
        const pendingSurface = pendingSendSurfaceKey(sendId);
        const pendingStage = useStagedSandboxStore.getState();
        seedAwakeStage(
          outcome !== "cancels",
          () => pendingStage.begin(pendingSurface, false, Date.now(), false),
          () =>
            pendingStage.report(pendingSurface, {
              ownerId: null,
              sendTaken: true,
              step: "delivering",
              stepAt: Date.now(),
              createdSandboxId: fixture.SANDBOX_ID,
              createdHostId: fixture.SANDBOX_HOST,
              phase: "handoff",
            }),
        );
        const deliveredId = "delivered-send";
        const delivered = pendingSend({
          id: deliveredId,
          text: "already delivered message",
          delivery: {
            chatId: "delivered-chat",
            hostId: fixture.SANDBOX_HOST,
            sandboxId: fixture.SANDBOX_ID,
            readySeconds: 1,
          },
        });
        usePendingSandboxSendStore.getState().add(delivered);
        const stage = readStagedSandbox(pendingSurface);
        const pendingSandboxStage = requiredValue(
          stage,
          "draft send did not create its pending sandbox stage",
        );
        expect(send.text).toBe("private waiting message");
        const pendingKey = recordMapStorageKey(
          persistKey(STORE_KEYS.pendingSandboxSend),
          sendId,
        );
        const deliveredKey = recordMapStorageKey(
          persistKey(STORE_KEYS.pendingSandboxSend),
          deliveredId,
        );
        const stageKey = recordMapStorageKey(
          persistKey(STORE_KEYS.stagedSandboxSend),
          pendingSurface,
        );
        expect(sendsMain.read(deliveredKey)).toBe(JSON.stringify(delivered));
        const reservationFile = savedLandingSends(pair.main.directory);
        expect(reservationFile).toContain("sandboxReservation");
        expect(reservationFile).toContain(sendId);
        expect(reservationFile).toContain(draftId);
        expect(
          JSON.stringify(
            sendsMain.store.call(
              {
                kind: "list",
                name: "traycer-gui-app:pending-sandbox-sends",
              },
              { windowId: null },
            ).response,
          ),
        ).toContain("private waiting message");
        expect(
          JSON.stringify(
            sendsMain.store.call(
              {
                kind: "list",
                name: "traycer-gui-app:staged-sandbox-sends",
              },
              { windowId: null },
            ).response,
          ),
        ).toContain("send-1");

        // The write to hold is the sign-out's, not one of the draft's.
        await pair.main.service.flush();
        cleanupHold.left = 1;
        signOut = pair.first.service.signOut();
        await vi.waitFor(() => expect(cleanupHold.held).toBe(1));
        act(() => useAuthStore.getState().setSignedOut());
        expect(pair.main.service.sharedAccountRecordsReady()).toBe(false);
        await vi.waitFor(() => {
          expect(
            usePendingSandboxSendStore.getState().sends[deliveredId],
          ).toBeUndefined();
          expect(
            usePendingSandboxSendStore.getState().sends[sendId]?.text,
          ).toBe("private waiting message");
        });
        expect([null, UNDELIVERED_SEND_TOMBSTONE]).toContain(
          sendsMain.read(deliveredKey),
        );
        expect(sendsMain.read(pendingKey)).toBe(JSON.stringify(send));
        expect(sendsMain.read(stageKey)).toBe(
          JSON.stringify(pendingSandboxStage),
        );
        main.releaseHold(cleanupHold);
        await expect(signOut).resolves.toBe(true);
        await settlePairSession(pair, null);
        expect(sendsMain.read(pendingKey)).toBe(JSON.stringify(send));
        expect(sendsMain.read(stageKey)).toBe(
          JSON.stringify(pendingSandboxStage),
        );
        const retainedReservation = savedLandingSends(pair.main.directory);
        expect(retainedReservation).toContain(sendId);
        expect(retainedReservation).toContain(draftId);
        expect(retainedReservation).toContain(main.ACCOUNT_A.id);
        await main.signInAs(pair.first, pair.host, "account-b-token");
        await settlePairSession(pair, main.ACCOUNT_B.id);
        const { prepareDesktopSandboxDraftReturn } =
          await import("@/lib/persist/landing-sends-port");
        signInRenderer(useAuthStore, main.ACCOUNT_B);
        expect(
          prepareDesktopSandboxDraftReturn(
            sendId,
            main.ACCOUNT_B.id,
            draftSource.address,
          ),
        ).toEqual({ outcome: "ordinary" });
        const sandbox = sandboxSummaryFixture({
          id: fixture.SANDBOX_ID,
          hostId: fixture.SANDBOX_HOST,
          state: "awake",
          guestConfigured: true,
          phase: "ready",
        });
        const sandboxReadAt = Date.now() + 120_000;
        fixture.answerSandboxRows([sandbox], sandboxReadAt);
        fixture.answerHost(fixture.SANDBOX_HOST, fixture.CODEX_READY);
        await verifyBRunsOnlyItsOwnSend();

        if (outcome === "clears") {
          const { clearAllPersistedStores } =
            await import("@/lib/persist/wipe");
          await clearAllPersistedStores({ hostClear: null });
          expect(sendsMain.read(pendingKey)).toBeNull();
          expect(sendsMain.read(stageKey)).toBeNull();
          expect(sendsMain.read(deliveredKey)).toBeNull();
          expect(
            JSON.stringify(
              sendsMain.store.call(
                {
                  kind: "list",
                  name: "traycer-gui-app:pending-sandbox-sends",
                },
                { windowId: null },
              ).response,
            ),
          ).not.toContain("private waiting message");
          expect(
            JSON.stringify(
              sendsMain.store.call(
                {
                  kind: "list",
                  name: "traycer-gui-app:staged-sandbox-sends",
                },
                { windowId: null },
              ).response,
            ),
          ).not.toContain("send-1");
          const clearedReservation = savedLandingSends(pair.main.directory);
          expect(clearedReservation).toContain(sendId);
          expect(clearedReservation).toContain(draftId);
          landingMain.closeWindow("driver-window");
          stopAccountRetirement();
          const retired = landingMain;
          retiredLandingMain = retired;
          await retired.close();
          expect(retired.disk.isDrained()).toBe(true);
          retiredDiskChangeCount = retired.disk.changeCount();
          landingMain = await LandingSendsTestMain.attachWithDraftAccount(
            pair.main.service,
            pair.main.directory,
            clock,
            pair.session,
          );
          stopAccountRetirement = bindDesktopAccountRetirement(
            pair.main.service,
            pair.session,
            {
              undelivered: sendsMain.store,
              landing: landingMain.store,
              windows: landingMain.disk,
              liveWindows: () => landingMain.windows,
            },
          );
          const restartedLandingWindow =
            landingMain.openWindow("driver-window");
          landingPort.installDesktopLandingSends(
            restartedLandingWindow.landingSends,
          );
          expect(landingMain.store.retiredState(draftId)).toBe("retired");
        }

        await pair.first.service.signOut();
        await settlePairSession(pair, null);
        if (outcome === "clears") {
          expectRetiredDiskQuiet(
            requiredValue(retiredLandingMain, "missing retired landing main"),
            retiredDiskChangeCount,
          );
        }
        await main.signInAs(pair.first, pair.host, "account-a-token");
        await settlePairSession(pair, main.ACCOUNT_A.id);
        signInRenderer(useAuthStore, main.ACCOUNT_A);
        if (outcome === "clears") {
          expect(
            usePendingSandboxSendStore.getState().sends[sendId],
          ).toBeUndefined();
          expect(
            useLandingDraftStore
              .getState()
              .drafts.some(
                ({ content }) =>
                  JSON.stringify(content) === JSON.stringify(messageContent),
              ),
          ).toBe(false);
          const { applyComposerHostDocument } =
            await import("@/stores/composer/composer-draft-store");
          const hostReoffer: DraftDocument = {
            draftId,
            kind: "chat-composer",
            target: { ...draftAddress, blockId: null },
            revision: Math.max(1, savedDraft.revision),
            lastTouchedAt: Date.now(),
            workspace: null,
            supersedes: null,
            ownerHostId: fixture.SANDBOX_HOST,
            origin: "own",
            adoption: {
              state: "adopted",
              hostId: fixture.SANDBOX_HOST,
            },
            publication: {
              status: "unpublished",
              lastPublishedAt: null,
              publishedRevision: null,
              halted: null,
            },
            portable: {
              content: messageContent,
              selection: null,
              runSettings: null,
              composerMode: "chat",
              blobHashes: [],
              closed: false,
            },
          };
          expect(applyComposerHostDocument(hostReoffer)).toBe(false);
          fixture.answerSandboxRows([sandbox], sandboxReadAt);
          fixture.answerHost(fixture.SANDBOX_HOST, fixture.CODEX_READY);
          await verifyClearedDriverOpportunity();
          expectRetiredDiskQuiet(
            requiredValue(retiredLandingMain, "missing retired landing main"),
            retiredDiskChangeCount,
          );
        } else if (outcome === "cancels") {
          expect(
            usePendingSandboxSendStore.getState().sends[sendId]?.text,
          ).toBe("private waiting message");
          await verifyCancelReturnsDraft();
        } else {
          await verifyDeliversForA();
        }

        async function verifyBRunsOnlyItsOwnSend(): Promise<void> {
          const bSendId = "b-control-send";
          const bSurface = pendingSendSurfaceKey(bSendId);
          usePendingSandboxSendStore.getState().add(
            pendingSend({
              id: bSendId,
              userId: main.ACCOUNT_B.id,
              text: "B-owned control message",
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [
                      { type: "text", text: "B-owned control message" },
                    ],
                  },
                ],
              },
            }),
          );
          const stagedSends = useStagedSandboxStore.getState();
          stagedSends.stage(bSurface, fixture.NEW_TARGET);
          stagedSends.begin(bSurface, false, Date.now() - 24_000, false);
          stagedSends.report(bSurface, {
            ownerId: null,
            sendTaken: true,
            step: "delivering",
            stepAt: Date.now(),
            createdSandboxId: fixture.SANDBOX_ID,
            createdHostId: fixture.SANDBOX_HOST,
            phase: "handoff",
          });
          expect(useAuthStore.getState().profile?.userId).toBe(
            main.ACCOUNT_B.id,
          );
          expect(
            usePendingSandboxSendStore.getState().sends[sendId]?.text,
          ).toBe("private waiting message");
          expect(
            usePendingSandboxSendStore.getState().sends[sendId]?.settings,
          ).toBeDefined();
          expect(
            usePendingSandboxSendStore.getState().sends[bSendId]?.settings,
          ).toBeDefined();
          const bView = fixture.mount();
          try {
            expect(screen.queryByText("private waiting message")).toBeNull();
            await fixture.waitForCreateChats(1);
            expect(fixture.createChatCalls()).toHaveLength(1);
            const bMessage = JSON.stringify(
              fixture.createChatCalls()[0]?.input.initialMessage,
            );
            expect(bMessage).toContain("B-owned control message");
            expect(bMessage).not.toContain("private waiting message");
            await waitForDispatchDelivered(bSendId);
          } finally {
            bView.unmount();
          }
        }

        async function verifyCancelReturnsDraft(): Promise<void> {
          const preferences = await import("@/lib/persist/preference-storage");
          const { createDesktopPerWindowProjectionBridge } =
            await import("@/lib/windows/per-window-projection-debounce");
          const returned = {
            id: pendingSandboxRecoveryDraftId(sendId),
            content: messageContent,
            closed: true,
          };
          const saved: {
            readonly snapshot: DesktopPerWindowSnapshot;
            readonly pending: string | null;
          }[] = [];
          const projection = createDesktopPerWindowProjectionBridge({
            update: async (patch) => {
              const ack = await landingWindow.updateWindowState(patch);
              // Observe main after the write, before the acknowledgement can
              // release the pending send through the renderer's flush.
              if (
                patch.landingDraftEdits?.some(
                  (edit) =>
                    edit.kind === "create" && edit.draft.id === returned.id,
                )
              )
                saved.push({
                  snapshot: landingWindow.firstSnapshot(),
                  pending: sendsMain.read(pendingKey),
                });
              return ack;
            },
          });
          const previous = preferences.boundAccountPreferences();
          try {
            preferences.bindAccountPreferences({
              accountId: main.ACCOUNT_A.id,
              legacyEmail: null,
            });
            await vi.waitFor(() =>
              expect(preferences.installedAccountPreferences()).toBe(
                main.ACCOUNT_A.id,
              ),
            );
            const admission = requiredValue(
              preferences.desktopWriteAdmission(),
              "returning window has no desktop admission",
            );
            expect(admission.accountId).toBe(main.ACCOUNT_A.id);
            expect(
              await landingMain.windows.bindLandingAccount(
                "driver-window",
                main.ACCOUNT_A.id,
                admission.admissionId,
              ),
            ).toBe(true);
            const snapshot = landingWindow.firstSnapshot();
            const writeId = admission.writeAdmissionId ?? admission.admissionId;
            expect(snapshot.landingAdmissionId).toBe(writeId);
            projection.setLandingAdmission(null);
            landing.setLandingDraftDesktopProjectionBridge(projection);
            landing.applyLandingDraftDesktopProjection(snapshot);
            projection.setLandingAdmission(writeId);

            fixture.answerSandboxRows([sandbox], sandboxReadAt);
            fixture.answerHost(fixture.SANDBOX_HOST, fixture.CODEX_DOWNLOADING);
            const restoreLocks = fixture.installImmediateExclusiveLocks();
            const aView = fixture.mount();
            try {
              const cancel = await screen.findByTestId(
                "sandbox-refusal-cancel",
              );
              expect(fixture.createChatCalls()).toHaveLength(1);
              // Staging can record a sandbox observation after handoff.
              const beforeCancel = requiredValue(
                sendsMain.read(pendingKey),
                "missing pending send before Cancel",
              );
              const takenDelivery: unknown = expect.arrayContaining([
                expect.objectContaining({
                  draftId,
                  sandboxSendId: sendId,
                  source: draftSource,
                }),
              ]);
              expect(fixture.sendOf(beforeCancel)).toMatchObject({
                id: sendId,
                userId: main.ACCOUNT_A.id,
                text: "private waiting message",
                content: messageContent,
                delivery: null,
                draftDeliveries: takenDelivery,
              });
              fireEvent.click(cancel);
              await vi.waitFor(() => {
                expect(saved).toMatchObject([
                  {
                    snapshot: {
                      landingAdmissionId: writeId,
                      landingDrafts: [returned],
                    },
                    pending: beforeCancel,
                  },
                ]);
                expect(
                  usePendingSandboxSendStore.getState().sends[sendId],
                ).toBeUndefined();
              });
              await pair.main.service.flush();
              expect(sendsMain.read(pendingKey)).toBe("null");
              expect(useLandingDraftStore.getState().drafts).toMatchObject([
                returned,
              ]);
              expect(fixture.createChatCalls()).toHaveLength(1);
            } finally {
              restoreLocks();
              aView.unmount();
            }
          } finally {
            landing.setLandingDraftDesktopProjectionBridge(null);
            projection.dispose();
            preferences.bindAccountPreferences(previous);
          }
        }

        async function verifyDeliversForA(): Promise<void> {
          expect(
            usePendingSandboxSendStore.getState().sends[sendId]?.text,
          ).toBe("private waiting message");
          const create = fixture.deferred<CreateChatResponseV12>();
          fixture.mocks.createChatDeferred = create.promise;
          fixture.answerSandboxRows([sandbox], sandboxReadAt);
          fixture.answerHost(fixture.SANDBOX_HOST, fixture.CODEX_READY);
          const aView = fixture.mount();
          try {
            await fixture.waitForCreateChats(2);
            expect(screen.getByText("private waiting message")).toBeDefined();
            expect(
              JSON.stringify(
                fixture.createChatCalls()[1]?.input.initialMessage,
              ),
            ).toContain("private waiting message");
            await fixture.resolvePendingCreate(create);
            await waitForDispatchDelivered(sendId);
            expect(fixture.createChatCalls()).toHaveLength(2);
          } finally {
            aView.unmount();
          }
        }
      } finally {
        if (cleanupHold.release !== null) main.releaseHold(cleanupHold);
        await signOut?.catch(() => undefined);
        authLifecycle?.unmount();
        stopAccountRetirement();
        stopRetirement();
        resetUndeliveredSendsForTests();
        await landingMain.close();
        if (retiredLandingMain !== null) await retiredLandingMain.disk.flush();
        await sendsMain.close();
        await pair.main.service.flush();
      }
      expect(landingMain.disk.isDrained()).toBe(true);
      expect(pair.main.service.isDrained()).toBe(true);
      if (outcome === "clears") {
        expectRetiredDiskQuiet(
          requiredValue(retiredLandingMain, "missing retired landing main"),
          retiredDiskChangeCount,
        );
      }

      async function verifyClearedDriverOpportunity(): Promise<void> {
        const aControlSendId = "a-post-clear-control-send";
        const aControlSurface = pendingSendSurfaceKey(aControlSendId);
        usePendingSandboxSendStore.getState().add(
          pendingSend({
            id: aControlSendId,
            userId: main.ACCOUNT_A.id,
            text: "A-owned post-Clear control message",
            content: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [
                    {
                      type: "text",
                      text: "A-owned post-Clear control message",
                    },
                  ],
                },
              ],
            },
          }),
        );
        const aControlStage = useStagedSandboxStore.getState();
        aControlStage.stage(aControlSurface, fixture.NEW_TARGET);
        aControlStage.begin(aControlSurface, false, Date.now() - 24_000, false);
        aControlStage.report(aControlSurface, {
          ownerId: null,
          sendTaken: true,
          step: "delivering",
          stepAt: Date.now(),
          createdSandboxId: fixture.SANDBOX_ID,
          createdHostId: fixture.SANDBOX_HOST,
          phase: "handoff",
        });
        const aView = fixture.mount();
        try {
          expect(screen.queryByText("private waiting message")).toBeNull();
          expect(screen.queryByTestId("sandbox-refusal-cancel")).toBeNull();
          expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
          expect(
            JSON.stringify(
              sendsMain.store.call(
                {
                  kind: "list",
                  name: "traycer-gui-app:pending-sandbox-sends",
                },
                { windowId: null },
              ).response,
            ),
          ).not.toContain("private waiting message");
          await fixture.waitForCreateChats(2);
          expect(fixture.createChatCalls()).toHaveLength(2);
          expect(
            JSON.stringify(fixture.createChatCalls()[1]?.input.initialMessage),
          ).toContain("A-owned post-Clear control message");
          expect(
            JSON.stringify(fixture.createChatCalls()).toLowerCase(),
          ).not.toContain("private waiting message");
          await waitForDispatchDelivered(aControlSendId);
        } finally {
          aView.unmount();
        }
      }
    },
    CASE_TIMEOUT_MS,
  );
});
