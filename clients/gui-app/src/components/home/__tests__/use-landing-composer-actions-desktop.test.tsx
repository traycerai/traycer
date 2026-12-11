import {
  setupLandingComposerActions,
  landingMocks,
  pollMocks,
  SUBMITTED_PROMPT,
  WORKSPACE_PATH,
  TEST_HOST_ID,
  useTestPlacementTarget,
  deferred,
  queryClientWrapper,
  defaultToolbar,
  editorHandleForPrompt,
  createdEpicIdFromRequests,
} from "./use-landing-composer-actions.fixture";
import {
  installPrestartHost,
  openPrestartedStream,
  prestartHost,
  removePrestartHost,
} from "./landing-prestart-harness";

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  useLandingComposerActions,
  type LandingComposerActions,
} from "@/components/home/hooks/use-landing-composer-actions";
// Type-only, so it is erased before `vi.hoisted` runs and cannot re-enter the
// module this file mocks.
import { type HostRpcRegistry } from "@/lib/host";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { landingDraftIsRetired } from "@/lib/drafts/landing-draft-retirement";
import { deleteLandingDraftRow } from "@/lib/drafts/draft-inventory-actions";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import {
  applyLandingDraftDesktopProjection,
  flushLandingDraftProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useTabsStore } from "@/stores/tabs/store";
import { tabItemId } from "@/stores/tabs/layout";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import { QueryClient } from "@tanstack/react-query";
import { PressLegs } from "@/hooks/use-write-press";
import { act, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HELD_LANDING_SEND_DEADLINE_MS,
  landingDraftContentFingerprint,
  type LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import {
  FaultyLandingSendsFs,
  LandingSendsTestMain,
} from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  installedAccountPreferences,
  openDesktopPreferences,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { z } from "zod";
import {
  persistKey,
  STORE_KEYS,
  worktreeIntentStagingKey,
} from "@/lib/persist";
import { recordMapStoragePrefix } from "@/lib/persist/keys";
import {
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "@/lib/persist/undelivered-sends-port";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import {
  landingSendDeadlineSignal,
  startHeldLandingSends,
} from "@/lib/epics/held-landing-sends";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { createDesktopRecordMapStorage } from "@/lib/persist/desktop-record-map-storage";
import { createJSONStorage } from "zustand/middleware";

describe("useLandingComposerActions", () => {
  setupLandingComposerActions();

  describe("a Send stamped in main (desktop)", () => {
    let main: LandingSendsTestMain | null = null;
    let desktopStateMain: DesktopStateTestMain | null = null;
    let stopWatchingDelivery: (() => void) | null = null;
    let observeLandingCall: ((kind: string) => void) | null = null;

    /** This window's preload over a fresh main, as the desktop entry wires it. */
    async function openDesktopWindow(): Promise<LandingSendsTestMain> {
      const started = await LandingSendsTestMain.start(null);
      main = started;
      const preload = started.openWindow("w1");
      installDesktopLandingSends({
        ...preload.landingSends,
        call: (request) => {
          observeLandingCall?.(request.kind);
          return preload.landingSends.call(request);
        },
      });
      setLandingDraftDesktopProjectionBridge(
        createDesktopPerWindowProjectionBridge({
          update: preload.updateWindowState,
        }),
      );
      applyLandingDraftDesktopProjection(preload.firstSnapshot());
      preload.onSnapshot(applyLandingDraftDesktopProjection);
      return started;
    }

    async function openSignedInDesktopWindow(
      session: DesktopStateTestAuthSession,
    ): Promise<{
      readonly desktop: LandingSendsTestMain;
      readonly preferenceMain: DesktopStateTestMain;
    }> {
      const preferenceMain =
        await DesktopStateTestMain.createWithSession(session);
      desktopStateMain = preferenceMain;
      const desktop = await LandingSendsTestMain.attachWithDraftAccount(
        preferenceMain.service,
        preferenceMain.directory,
        new ManualSendsClock(),
        session,
      );
      main = desktop;
      const preload = desktop.openWindow("w1");
      installDesktopLandingSends(preload.landingSends);
      setLandingDraftDesktopProjectionBridge(
        createDesktopPerWindowProjectionBridge({
          update: preload.updateWindowState,
        }),
      );
      applyLandingDraftDesktopProjection(preload.firstSnapshot());
      preload.onSnapshot(applyLandingDraftDesktopProjection);
      return { desktop, preferenceMain };
    }

    afterEach(async () => {
      stopWatchingDelivery?.();
      stopWatchingDelivery = null;
      observeLandingCall = null;
      vi.useRealTimers();
      setLandingDraftDesktopProjectionBridge(null);
      await desktopStateMain?.quit();
      desktopStateMain = null;
      await main?.remove();
      main = null;
    });

    function openDraftTab(draftId: string): void {
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      const draftRef = { kind: "draft" as const, id: draftId };
      useTabsStore.setState({
        items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
        activeItemId: tabItemId(draftRef),
        systemTabs: { history: null, settings: null },
        stripOrder: [draftRef],
      });
    }

    function submitDraft(
      result: { readonly current: LandingComposerActions },
      draftId: string,
    ): void {
      act(() => {
        result.current.submit({
          draftId,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });
    }

    function createCalls(): unknown[] {
      return landingMocks.request.mock.calls.filter(
        (call) => call[0] === "epic.create",
      );
    }

    it.each(["pending", "advanced"] as const)(
      "preserves deadline ownership when registration crosses settlement (%s)",
      async (recordState) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const desktop = await openDesktopWindow();
        const draftId = `draft-crossing-${recordState}`;
        openDraftTab(draftId);
        await flushLandingDraftProjection();
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const originalStorage =
          useInitialChatHandoffStore.persist.getOptions().storage;
        if (originalStorage === undefined)
          throw new Error("handoff storage missing");
        const sends = await UndeliveredSendsTestMain.attach({
          folder: desktop.directory,
          service: desktop.service,
          clock: desktop.clock,
          fs: new FaultyLandingSendsFs(),
        });
        let resetSibling: () => void = () => undefined;
        try {
          const sender = sends.bridgeFor("w1");
          const siblingSends = sends.bridgeFor("w2");
          const siblingLanding = desktop.openWindow("w2").landingSends;
          let siblingMarkFailed: (
            epicId: string,
            hostId: string,
            userId: string | null,
          ) => boolean = () => {
            throw new Error("sibling handoff store not initialized");
          };
          vi.resetModules();
          const port = await import("@/lib/persist/undelivered-sends-port");
          port.installDesktopUndeliveredSends(siblingSends);
          resetSibling = port.resetUndeliveredSendsForTests;
          const { useInitialChatHandoffStore: siblingStore } =
            await import("@/stores/epics/initial-chat-handoff-store");
          await siblingStore.persist.rehydrate();
          siblingMarkFailed = (epicId, hostId, userId) =>
            siblingStore
              .getState()
              .markFailed(
                { epicId, hostId, userId },
                "Couldn't create the task.",
              );
          vi.resetModules();
          let intercepted = false;
          const handoffKey = deferred<string>();
          let settlementCalls = 0;
          let senderSettlementCalls = 0;
          let stampCalls = 0;
          observeLandingCall = (kind) => {
            if (kind === "settle") senderSettlementCalls += 1;
            if (kind === "stamp") stampCalls += 1;
          };
          installDesktopUndeliveredSends({
            ...sender,
            call: (request) => {
              if (request.kind !== "write" || intercepted)
                return sender.call(request);
              const registration = request.writes.find(
                (write) =>
                  write.kind === "put" &&
                  write.expected === null &&
                  write.key.startsWith(
                    recordMapStoragePrefix(
                      persistKey(STORE_KEYS.initialChatHandoff),
                    ),
                  ),
              );
              if (
                registration === undefined ||
                registration.kind !== "put" ||
                registration.expected !== null
              )
                return sender.call(request);
              intercepted = true;
              handoffKey.resolve(registration.key);
              expect(stampCalls).toBe(1);
              expect(createCalls()).toEqual([]);
              expect(sends.read(registration.key)).toBeNull();
              const stamp = Object.entries(desktop.stamps()).find(
                ([id]) => id === draftId,
              )?.[1];
              expect(stamp).toBeDefined();
              if (stamp === undefined)
                throw new Error("stamp missing at registration");
              expect(HELD_LANDING_SEND_DEADLINE_MS).toBe(90_000);
              vi.setSystemTime(stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS);
              expect(Date.now()).toBe(
                stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS,
              );
              settlementCalls += 1;
              expect(
                siblingLanding.call({
                  kind: "settle",
                  draftId,
                  epicId: stamp.epicId,
                  sentAt: stamp.sentAt,
                  outcome: "deadline-given-up",
                }).kind,
              ).toBe("settled");
              expect(
                siblingMarkFailed(stamp.epicId, stamp.hostId, stamp.accountId),
              ).toBe(false);
              const answer = sender.call(request);
              if (recordState === "advanced") {
                const original = z
                  .looseObject({
                    chatId: z.string(),
                    clientActionId: z.string(),
                  })
                  .parse(JSON.parse(registration.value));
                siblingSends.call({ kind: "get", key: registration.key });
                const changed = siblingSends.call({
                  kind: "write",
                  clearRevision: request.clearRevision,
                  writes: [
                    {
                      kind: "put",
                      key: registration.key,
                      expected: registration.value,
                      value: JSON.stringify({ ...original, status: "sending" }),
                    },
                  ],
                });
                expect(changed.kind).toBe("written");
                if (changed.kind === "written")
                  expect(changed.outcomes).toEqual(["written"]);
              }
              return answer;
            },
          });
          useInitialChatHandoffStore.persist.setOptions({
            storage: createJSONStorage(() =>
              createDesktopRecordMapStorage("handoffs", () => []),
            ),
          });
          await useInitialChatHandoffStore.persist.rehydrate();
          const { result } = renderHook(
            () => useLandingComposerActions(useTestPlacementTarget()),
            { wrapper: queryClientWrapper(queryClient) },
          );
          submitDraft(result, draftId);
          await waitFor(() => expect(intercepted).toBe(true));
          await waitFor(() =>
            expect(
              draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
                .isSubmitting,
            ).toBe(false),
          );
          const recordKey = await handoffKey.promise;
          const stored = z
            .looseObject({ status: z.string() })
            .parse(JSON.parse(sends.read(recordKey) ?? "null"));
          expect(stored.status).toBe(
            recordState === "pending" ? "failed" : "sending",
          );
          expect(createCalls()).toEqual([]);
          expect(settlementCalls).toBe(1);
          expect(senderSettlementCalls).toBe(0);
          expect(desktop.stamps()[draftId]).toBeUndefined();
          expect(desktop.draftIds("w1")).toContain(draftId);
          expect(toast.error).not.toHaveBeenCalled();
        } finally {
          useInitialChatHandoffStore.persist.setOptions({
            storage: originalStorage,
          });
          resetUndeliveredSendsForTests();
          resetSibling();
          queryClient.clear();
          await sends.close();
        }
      },
    );

    it.each(["refused", "confirmed"])(
      "keeps an unconsumed pick after a sandbox task's optimistic create receives a %s answer",
      async (mode) => {
        const desktop = await openDesktopWindow();
        const draftId = "sandbox-task";
        openDraftTab(draftId);
        const accountId = "user-landing";
        const slot = worktreeStagingKeyString({
          surface: "landing",
          hostId: TEST_HOST_ID,
          draftId,
        });
        await desktop.service.setItem({
          requestId: "stage-sandbox-task",
          id: { key: "traycer-gui-app:worktree-intent-staging", accountId },
          edit: {
            version: 2,
            fields: [],
            operation: {
              kind: "staging-merge",
              slot,
              onlyMissing: false,
              entries: [
                {
                  kind: "local",
                  workspacePath: WORKSPACE_PATH,
                  repoIdentifier: null,
                  isPrimary: true,
                },
              ],
            },
          },
        });
        await desktop.service.flush();
        const path = join(
          desktop.directory,
          `worktree-intent-staging.${credentialAccountHash(accountId)}.json`,
        );
        const reply = deferred<unknown>();
        landingMocks.request.mockImplementation((method) =>
          method === "epic.create" ? reply.promise : Promise.resolve({}),
        );
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const { result } = renderHook(
          () => useLandingComposerActions(useTestPlacementTarget()),
          { wrapper: queryClientWrapper(queryClient) },
        );
        try {
          act(() => {
            result.current.startTaskOnStagedSandbox({
              draftId,
              owner: null,
              sandboxTeamId: null,
              text: SUBMITTED_PROMPT,
              hand: () => ({
                isCurrent: () => true,
                confirm: () => undefined,
                giveBack: () => null,
              }),
            });
          });
          await waitFor(() => {
            expect(createCalls()).toHaveLength(1);
            expect(desktop.draftIds("w1")).toEqual([]);
          });
          expect(desktop.store.retiredState(draftId)).toBe("live");
          expect(await readFile(path, "utf8")).toContain(slot);
          if (mode === "confirmed") {
            desktop.fs.failNext = "rename";
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          }
          await act(async () => {
            reply.resolve(
              mode === "confirmed"
                ? { roomInfo: null }
                : {
                    roomInfo: null,
                    refusal: {
                      kind: "local-store-unavailable",
                      message: "Unable to create epic.",
                      remedy: "Retry.",
                    },
                  },
            );
            await reply.promise;
          });

          if (mode === "refused") {
            await waitFor(() => expect(toast.error).toHaveBeenCalled());
            expect(desktop.store.retiredState(draftId)).toBe("live");
            expect(await readFile(path, "utf8")).toContain(slot);
          } else {
            await vi.waitFor(() => expect(desktop.fs.failNext).toBeNull());
            expect(await readFile(path, "utf8")).toContain(slot);
            await act(async () => {
              await vi.advanceTimersByTimeAsync(1_000);
            });
            await vi.waitFor(() =>
              expect(desktop.store.retiredState(draftId)).toBe("retired"),
            );
            await desktop.service.flush();
            expect(await readFile(path, "utf8")).toContain(slot);
          }
        } finally {
          queryClient.clear();
        }
      },
    );

    it("keeps a create the host never answered stamped, with its draft, and dispatches it with the deadline's signal", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-held");
      await flushLandingDraftProjection();
      const createGate = deferred<unknown>();
      const dispatchedCreate = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method !== "epic.create") return Promise.resolve({});
        dispatchedCreate.resolve();
        return createGate.promise;
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      submitDraft(result, "draft-held");
      await dispatchedCreate.promise;
      expect(createCalls()).toHaveLength(1);
      const epicId = createdEpicIdFromRequests();
      expect(desktop.stamps()["draft-held"]).toMatchObject({
        epicId,
        accountId: "user-landing",
      });
      const dispatched = landingMocks.dispatchOptions.find(
        ({ method }) => method === "epic.create",
      )?.options;
      expect(landingSendDeadlineSignal(epicId)).toBeDefined();
      expect(dispatched).toHaveProperty(
        "signal",
        landingSendDeadlineSignal(epicId),
      );
      // The host was never reached in the whole retry episode.
      createGate.reject(
        new RetryableTransportError({
          code: "RPC_ERROR",
          message: "connection refused",
          requestId: "dial",
          method: "epic.create",
          fatalDetails: null,
          replaySafetyFromKey: false,
        }),
      );
      await waitFor(() => {
        expect(result.current.isPending).toBe(false);
      });

      expect(Object.keys(desktop.stamps())).toEqual(["draft-held"]);
      expect(desktop.draftIds("w1")).toEqual(["draft-held"]);
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
      ).toMatchObject({ status: "pending" });
      expect(toast.error).not.toHaveBeenCalled();
      queryClient.clear();
    });

    it("lets the deadline settle a send whose lost-answer look is still out, and that look then decides nothing", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const desktop = await openDesktopWindow();
      const lateLook = deferred<"exists">();
      pollMocks.pollEpicExistence.mockReturnValue(lateLook.promise);
      const asked: string[] = [];
      const deadlineAnswer = deferred<unknown>();
      const deadlineLook = ((
        _method: string,
        params: { readonly taskIds: readonly string[] },
      ) => {
        asked.push(...params.taskIds);
        return deadlineAnswer.promise;
      }) as HostRequester<HostRpcRegistry>["request"];
      const stop = startHeldLandingSends({
        clientFor: () => ({
          request: deadlineLook,
          requestWithSignal: deadlineLook,
        }),
      });
      openDraftTab("draft-late-look");
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? createGate.promise : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      submitDraft(result, "draft-late-look");
      while (createCalls().length === 0) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(100);
          await new Promise<void>((resolve) => {
            setImmediate(resolve);
          });
        });
      }
      const stamp = desktop.stamps()["draft-late-look"];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(stamp.sentAt + 89_000 - Date.now());
      });
      // The answer is lost at +89 s, and the composer's own look goes out.
      createGate.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "WebSocket closed before next frame",
          requestId: "lost",
          method: "epic.create",
          fatalDetails: null,
        }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(pollMocks.pollEpicExistence).toHaveBeenCalled();
      expect(asked).toHaveLength(1);

      // The composer's look comes back late, while the deadline's is out.
      await act(async () => {
        lateLook.resolve("exists");
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(desktop.stamps()["draft-late-look"]).toEqual(stamp);
      await act(async () => {
        deadlineAnswer.resolve({
          tasks: { [stamp.epicId]: { status: "confirmed-absent" } },
        });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(desktop.stamps()).toEqual({});
      expect(landingMocks.navigate).not.toHaveBeenCalled();
      expect(desktop.draftIds("w1")).toEqual(["draft-late-look"]);
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual(["draft-late-look"]);
      stop();
      queryClient.clear();
    });

    it("sends nothing when another window's Send of the draft is stamped but not yet heard of here", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-sibling");
      await waitFor(() => {
        expect(desktop.draftIds("w1")).toEqual(["draft-sibling"]);
      });
      // Another window shows the same draft and sends it first; no word of
      // it reaches this window.
      desktop.hold("w1");
      const sibling = desktop.openWindow("w2");
      const row = desktop.windows
        .get("w1")
        .landingDrafts.find(({ id }) => id === "draft-sibling");
      if (row === undefined) throw new Error("not in main");
      await sibling.updateWindowState({
        landingDraftEdits: [{ kind: "create", draft: row, clearRevision: 0 }],
      });
      expect(
        sibling.landingSends.call({
          kind: "stamp",
          draftId: "draft-sibling",
          stamp: {
            epicId: "epic-sibling",
            hostId: TEST_HOST_ID,
            accountId: "user-landing",
            sentAt: Date.now(),
            fingerprint: landingDraftContentFingerprint(row.content),
          },
        }).kind,
      ).toBe("stamped");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      submitDraft(result, "draft-sibling");
      await waitFor(() => {
        expect(
          draftRuntimeRegistry.getOrHydrate("draft-sibling")?.store.getState()
            .isSubmitting,
        ).toBe(false);
      });
      expect(createCalls()).toEqual([]);
      expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
      expect(toast.error).not.toHaveBeenCalled();
      expect(
        Object.values(desktop.stamps()).map(({ epicId }) => epicId),
      ).toEqual(["epic-sibling"]);
      queryClient.clear();
    });

    it("sends nothing, and says so, when main does not save the stamp", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-unsaved");
      desktop.fs.failNext = "write";
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      submitDraft(result, "draft-unsaved");
      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          "Couldn't create task.",
          expect.objectContaining({
            description: "Your message couldn't be saved. Try again.",
          }),
        );
      });
      expect(createCalls()).toEqual([]);
      expect(desktop.stamps()).toEqual({});
      expect(desktop.draftIds("w1")).toEqual(["draft-unsaved"]);
      queryClient.clear();
    });

    describe("the early agent of a Send that sends nothing", () => {
      beforeEach(() => {
        installPrestartHost();
      });

      afterEach(() => {
        closeAllNewChatPrestarts();
        removePrestartHost();
      });

      it("is closed when another window's Send of the draft is stamped first", async () => {
        const desktop = await openDesktopWindow();
        openDraftTab("draft-sibling");
        await waitFor(() => {
          expect(desktop.draftIds("w1")).toEqual(["draft-sibling"]);
        });
        const { harness, session } = openPrestartedStream("draft-sibling");
        desktop.hold("w1");
        const sibling = desktop.openWindow("w2");
        const row = desktop.windows
          .get("w1")
          .landingDrafts.find(({ id }) => id === "draft-sibling");
        if (row === undefined) throw new Error("not in main");
        await sibling.updateWindowState({
          landingDraftEdits: [{ kind: "create", draft: row, clearRevision: 0 }],
        });
        expect(
          sibling.landingSends.call({
            kind: "stamp",
            draftId: "draft-sibling",
            stamp: {
              epicId: "epic-sibling",
              hostId: TEST_HOST_ID,
              accountId: "user-landing",
              sentAt: Date.now(),
              fingerprint: landingDraftContentFingerprint(row.content),
            },
          }).kind,
        ).toBe("stamped");

        harness.send(null);

        await waitFor(() => {
          expect(session.closed).toBe(true);
        });
        expect(createCalls()).toEqual([]);
        expect(prestartHost.pins.held).toBe(0);
        harness.queryClient.clear();
      });

      it("is closed when the message cannot be saved for the Send", async () => {
        const desktop = await openDesktopWindow();
        openDraftTab("draft-unsaved");
        const { harness, session } = openPrestartedStream("draft-unsaved");
        installDesktopUndeliveredSends({
          call: () => ({ kind: "unavailable", reason: "file unreadable" }),
          onChange: () => ({ dispose: () => undefined }),
        });

        try {
          harness.send(null);

          await waitFor(() => {
            expect(session.closed).toBe(true);
          });
          expect(createCalls()).toEqual([]);
          expect(desktop.stamps()).toEqual({});
          expect(toast.error).toHaveBeenCalledWith(
            "Couldn't create task.",
            expect.objectContaining({
              description: "Your message couldn't be saved. Try again.",
            }),
          );
        } finally {
          resetUndeliveredSendsForTests();
          harness.queryClient.clear();
        }
      });
    });

    it("holds the draft while main retries the landing, then places the epic", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-answered");
      const reply = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? reply.promise : Promise.resolve({}),
      );
      await waitFor(() => {
        expect(desktop.draftIds("w1")).toEqual(["draft-answered"]);
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      submitDraft(result, "draft-answered");
      await waitFor(() => {
        expect(createCalls()).toHaveLength(1);
      });
      desktop.fs.failNext = "rename";
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await act(async () => {
        reply.resolve({ roomInfo: null, initialTurnStarted: true });
        await reply.promise;
      });
      await vi.waitFor(() => {
        expect(desktop.fs.failNext).toBeNull();
      });
      expect(desktop.stamps()["draft-answered"]).toBeDefined();
      expect(desktop.draftIds("w1")).toEqual([]);
      const savedBeforeRetry = await readFile(
        join(desktop.directory, "desktop-windows.json"),
        "utf8",
      );
      expect(JSON.parse(savedBeforeRetry)).toMatchObject({
        windows: { w1: { landingDrafts: [{ id: "draft-answered" }] } },
      });
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual(["draft-answered"]);

      // The settlement is retried, saved, and only then is the epic placed.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await vi.waitFor(() => {
        expect(desktop.stamps()).toEqual({});
      });
      await vi.waitFor(() => {
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
      });
      await vi.waitFor(() => {
        expect(desktop.draftIds("w1")).toEqual([]);
      });
      // In the draft's own tab: main's notice of the delivery went to the
      // other windows, not to the one placing it.
      expect(useTabsStore.getState().items[0]).toMatchObject({
        kind: "tab",
        ref: { kind: "epic" },
      });
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
      queryClient.clear();
    });

    it("places the epic when main saved the landing but its answer was lost", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-answered");
      const reply = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? reply.promise : Promise.resolve({}),
      );
      await waitFor(() => {
        expect(desktop.draftIds("w1")).toEqual(["draft-answered"]);
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      submitDraft(result, "draft-answered");
      await waitFor(() => {
        expect(createCalls()).toHaveLength(1);
      });
      desktop.loseNextReply("w1", "settle");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await act(async () => {
        reply.resolve({ roomInfo: null, initialTurnStarted: true });
        await reply.promise;
      });
      await vi.waitFor(() => {
        expect(desktop.stamps()).toEqual({});
      });
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual(["draft-answered"]);

      // Asked again, main answers the landing it holds.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await vi.waitFor(() => {
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
      });
      expect(useTabsStore.getState().items[0]).toMatchObject({
        kind: "tab",
        ref: { kind: "epic" },
      });
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
      queryClient.clear();
    });

    it("places the epic after a lost answer and keeps the sibling edit under a fresh ID", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-answered");
      const reply = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? reply.promise : Promise.resolve({}),
      );
      await flushLandingDraftProjection();
      const sibling = desktop.openWindow("w2");
      const row = desktop.windows
        .get("w1")
        .landingDrafts.find(({ id }) => id === "draft-answered");
      if (row === undefined) throw new Error("not in main");
      await sibling.updateWindowState({
        landingDraftEdits: [
          {
            kind: "create",
            draft: {
              ...row,
              content: { type: "doc", content: [] },
              localContentEdit: true,
            },
            clearRevision: 0,
          },
        ],
      });
      const stop = startHeldLandingSends({ clientFor: () => null });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      const finalized = deferred<LandingSendsView["deliveries"]>();
      const watch = sibling.landingSends.onChange((view) => {
        if (
          view?.deliveries.some(
            ({ draftId, final }) => draftId === "draft-answered" && final,
          )
        )
          finalized.resolve(view.deliveries);
      });
      stopWatchingDelivery = () => {
        watch.dispose();
        stop();
        queryClient.clear();
      };
      submitDraft(result, "draft-answered");
      await waitFor(() => {
        expect(createCalls()).toHaveLength(1);
      });
      desktop.loseNextReply("w1", "settle");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await act(async () => {
        reply.resolve({ roomInfo: null, initialTurnStarted: true });
        await reply.promise;
      });
      await vi.waitFor(() => {
        expect(desktop.stamps()).toEqual({});
      });
      // The removal is on disk and the other window acknowledged.
      await desktop.disk.flush();
      sibling.landingSends.call({
        kind: "ack",
        revision: desktop.view().deliveryRevision,
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await vi.waitFor(() => {
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
      });
      const deliveries = await finalized.promise;
      expect(deliveries).toMatchObject([
        { draftId: "draft-answered", final: true },
      ]);
      expect(desktop.draftIds("w2")).toHaveLength(1);
      expect(desktop.draftIds("w2")).not.toContain("draft-answered");
      expect(landingDraftIsRetired("draft-answered")).toBe(true);
    });

    it("settles the stamp from the create's answer: landed, every other window's copy as sent goes", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-answered");
      const sibling = desktop.openWindow("w2");
      await waitFor(() => {
        expect(desktop.draftIds("w1")).toEqual(["draft-answered"]);
      });
      const row = desktop.windows
        .get("w1")
        .landingDrafts.find(({ id }) => id === "draft-answered");
      if (row === undefined) throw new Error("not in main");
      await sibling.updateWindowState({
        landingDraftEdits: [{ kind: "create", draft: row, clearRevision: 0 }],
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      submitDraft(result, "draft-answered");
      await waitFor(() => {
        expect(createCalls()).toHaveLength(1);
      });
      await waitFor(() => {
        expect(desktop.stamps()).toEqual({});
      });
      expect(desktop.draftIds("w2")).toEqual([]);
      queryClient.clear();
    });

    it.each([
      { label: "consumes the captured pick", siblingChange: "none" },
      {
        label: "preserves a newer sibling pick delivered before success",
        siblingChange: "delivered",
      },
      {
        label: "preserves an unreceived newer sibling pick",
        siblingChange: "held",
      },
    ] as const)(
      "on successful desktop Send, $label",
      async ({ siblingChange }) => {
        const accountId = "user-landing";
        const draftId = "draft-consumes-landing-pick";
        const stagingKey = {
          surface: "landing" as const,
          hostId: TEST_HOST_ID,
          draftId,
        };
        const slot = worktreeStagingKeyString(stagingKey);
        const capturedIntent = {
          entries: [
            {
              kind: "worktree" as const,
              scripts: null,
              workspacePath: "/repo/landing-worktree-pick",
              repoIdentifier: { owner: "traycerai", repo: "traycer" },
              isPrimary: true,
              branch: {
                type: "new" as const,
                name: "landing-captured-pick",
                source: "main",
                carryUncommittedChanges: false,
              },
            },
          ],
        };
        const newerIntent = {
          entries: [
            {
              kind: "worktree" as const,
              scripts: null,
              workspacePath: "/repo/landing-worktree-pick",
              repoIdentifier: { owner: "traycerai", repo: "traycer" },
              isPrimary: true,
              branch: {
                type: "new" as const,
                name: "landing-sibling-pick",
                source: "main",
                carryUncommittedChanges: false,
              },
            },
          ],
        };
        const session = new DesktopStateTestAuthSession();
        session.set({
          status: "signed-in",
          token: "test-token",
          profile: {
            userId: accountId,
            userName: "U",
            email: "u@example.com",
          },
          credentialVersion: 0,
        });
        const { desktop, preferenceMain } =
          await openSignedInDesktopWindow(session);
        const preferences = preferenceMain.bridge;
        await openDesktopPreferences(preferences);
        const accountInstalled = Promise.withResolvers<void>();
        const stopAccountInstallWatch = subscribeAccountPreferences(() => {
          if (installedAccountPreferences() === accountId)
            accountInstalled.resolve();
        });
        const stopAccountPreferenceEdge = startAccountPreferenceEdge({
          onLaterEdge: () => undefined,
        });
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        let stopDraftWatch = (): void => undefined;
        let stopRecordWatch = (): void => undefined;
        const heldNotices: Array<() => void> = [];
        let restoreReceive = (): void => undefined;
        try {
          if (installedAccountPreferences() === accountId)
            accountInstalled.resolve();
          await accountInstalled.promise;
          expect(installedAccountPreferences()).toBe(accountId);
          expect(useWorktreeIntentStagingStore.persist.getOptions().name).toBe(
            worktreeIntentStagingKey(accountId),
          );
          openDraftTab(draftId);
          const workspacePath = capturedIntent.entries[0].workspacePath;
          useLandingDraftStore.setState((state) => ({
            drafts: state.drafts.map((draft) =>
              draft.id === draftId
                ? {
                    ...draft,
                    workspace: {
                      folders: [workspacePath],
                      folderInfoByPath: {
                        [workspacePath]: {
                          path: workspacePath,
                          name: "landing-captured-pick",
                          repoIdentifier: {
                            owner: "traycerai",
                            repo: "traycer",
                          },
                          hostId: TEST_HOST_ID,
                        },
                      },
                      primaryPath: workspacePath,
                    },
                  }
                : draft,
            ),
          }));
          await flushLandingDraftProjection();
          act(() => {
            useWorktreeIntentStagingStore
              .getState()
              .stageIntent(stagingKey, capturedIntent);
          });
          await desktop.service.flush();

          const stagingPath = join(
            desktop.directory,
            `worktree-intent-staging.${credentialAccountHash(accountId)}.json`,
          );
          const savedIntentBySlot = async (): Promise<
            Record<string, unknown>
          > => {
            await desktop.service.flush();
            const saved: unknown = JSON.parse(
              await readFile(stagingPath, "utf8"),
            );
            return z
              .object({
                body: z.object({
                  state: z.object({
                    intentByKey: z.record(z.string(), z.unknown()),
                  }),
                }),
              })
              .parse(saved).body.state.intentByKey;
          };
          expect((await savedIntentBySlot())[slot]).toEqual(capturedIntent);

          const createReply = deferred<unknown>();
          const createDispatched = Promise.withResolvers<void>();
          landingMocks.request.mockImplementation((method) => {
            if (method !== "epic.create") return Promise.resolve({});
            createDispatched.resolve();
            return createReply.promise;
          });
          const removedByDelivery = Promise.withResolvers<void>();
          stopDraftWatch = useLandingDraftStore.subscribe((state) => {
            if (!state.drafts.some((draft) => draft.id === draftId))
              removedByDelivery.resolve();
          });
          const { result } = renderHook(
            () => useLandingComposerActions(useTestPlacementTarget()),
            { wrapper: queryClientWrapper(queryClient) },
          );
          submitDraft(result, draftId);
          await createDispatched.promise;
          const createCall = landingMocks.request.mock.calls.find(
            ([method]) => method === "epic.create",
          );
          expect(createCall?.[1]).toMatchObject({
            chat: { worktreeIntent: capturedIntent },
          });

          const newerRecordObserved = Promise.withResolvers<void>();
          let sawNewerRecord = false;
          if (siblingChange !== "none") {
            if (siblingChange === "held") {
              const receive = preferences.receive.bind(preferences);
              preferences.receive = (change) => {
                heldNotices.push(() => receive(change));
              };
              restoreReceive = () => {
                preferences.receive = receive;
              };
            }
            const sibling = preferenceMain.openWindow("w2");
            const admission = await sibling.admission();
            await sibling.loadAccount({
              requestId: "sibling-load-landing-pick",
              admissionId: admission.admissionId,
              accountId,
              appliedClearRevision: 0,
              importReport: { kind: "complete", values: {} },
              emailImport: null,
            });
            const recordSubscription = preferences.onChange((change) => {
              if (
                change.kind !== "record" ||
                change.id.key !== "traycer-gui-app:worktree-intent-staging" ||
                change.id.accountId !== accountId
              ) {
                return;
              }
              const parsed = z
                .object({
                  state: z.object({
                    intentByKey: z.record(z.string(), z.unknown()),
                  }),
                })
                .safeParse(change.record.value);
              if (
                parsed.success &&
                JSON.stringify(parsed.data.state.intentByKey[slot]) ===
                  JSON.stringify(newerIntent)
              ) {
                sawNewerRecord = true;
                newerRecordObserved.resolve();
              }
            });
            stopRecordWatch = () => recordSubscription.dispose();
            const write = sibling.setItem({
              requestId: "sibling-replaces-landing-pick",
              id: {
                key: "traycer-gui-app:worktree-intent-staging",
                accountId,
              },
              admissionId: admission.admissionId,
              clearRevision: desktop.service.publishedClearRevision(),
              edit: {
                version: 2,
                fields: [],
                operation: { kind: "staging-set", slot, intent: newerIntent },
              },
            });
            await write;
            await desktop.service.flush();
            expect((await savedIntentBySlot())[slot]).toEqual(newerIntent);
            if (siblingChange === "delivered") {
              await newerRecordObserved.promise;
              expect(sawNewerRecord).toBe(true);
            } else {
              expect(sawNewerRecord).toBe(false);
            }
          }

          await act(async () => {
            createReply.resolve({ roomInfo: null, initialTurnStarted: true });
            await removedByDelivery.promise;
          });
          expect(desktop.draftIds("w1")).not.toContain(draftId);
          expect((await savedIntentBySlot())[slot]).toEqual(
            siblingChange === "none" ? undefined : newerIntent,
          );
          restoreReceive();
          for (const deliver of heldNotices.splice(0)) deliver();
          if (siblingChange === "held") {
            await newerRecordObserved.promise;
            expect(sawNewerRecord).toBe(true);
          }
        } finally {
          restoreReceive();
          for (const deliver of heldNotices.splice(0)) deliver();
          stopDraftWatch();
          stopRecordWatch();
          stopAccountPreferenceEdge();
          stopAccountInstallWatch();
          queryClient.clear();
        }
      },
    );

    it("releases only a deleted draft's host pick and keeps it released after Undo", async () => {
      const accountId = "user-landing";
      const deletedDraftId = "draft-delete-host-pick";
      const liveDraftId = "draft-live-host-pick";
      const session = new DesktopStateTestAuthSession();
      session.set({
        status: "signed-in",
        token: "test-token",
        profile: {
          userId: accountId,
          userName: "U",
          email: "u@example.com",
        },
        credentialVersion: 0,
      });
      const { desktop, preferenceMain } =
        await openSignedInDesktopWindow(session);
      const preferences = preferenceMain.bridge;
      await openDesktopPreferences(preferences);
      const accountInstalled = Promise.withResolvers<void>();
      const stopAccountInstallWatch = subscribeAccountPreferences(() => {
        if (installedAccountPreferences() === accountId)
          accountInstalled.resolve();
      });
      const stopAccountPreferenceEdge = startAccountPreferenceEdge({
        onLaterEdge: () => undefined,
      });
      try {
        if (installedAccountPreferences() === accountId)
          accountInstalled.resolve();
        await accountInstalled.promise;
        expect(installedAccountPreferences()).toBe(accountId);
        expect(useWorktreeIntentStagingStore.persist.getOptions().name).toBe(
          worktreeIntentStagingKey(accountId),
        );
        useLandingDraftStore.getState().createDraftWithId(deletedDraftId, null);
        useLandingDraftStore.getState().createDraftWithId(liveDraftId, null);
        const deletedDraft = useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === deletedDraftId);
        if (deletedDraft === undefined)
          throw new Error("expected the draft to delete");
        const deletedKey = {
          surface: "landing" as const,
          hostId: TEST_HOST_ID,
          draftId: deletedDraftId,
        };
        const liveKey = {
          surface: "landing" as const,
          hostId: TEST_HOST_ID,
          draftId: liveDraftId,
        };
        const deletedSlot = worktreeStagingKeyString(deletedKey);
        const liveSlot = worktreeStagingKeyString(liveKey);
        const intentForBranch = (name: string) => ({
          entries: [
            {
              kind: "worktree" as const,
              scripts: null,
              workspacePath: "/repo/shared-worktree-folder",
              repoIdentifier: { owner: "traycerai", repo: "traycer" },
              isPrimary: true,
              branch: {
                type: "new" as const,
                name,
                source: "main",
                carryUncommittedChanges: false,
              },
            },
          ],
        });
        const deletedIntent = intentForBranch("deleted-draft-branch");
        const liveIntent = intentForBranch("other-live-draft-branch");
        act(() => {
          const staging = useWorktreeIntentStagingStore.getState();
          staging.stageIntent(deletedKey, deletedIntent);
          staging.stageIntent(liveKey, liveIntent);
        });
        await desktop.service.flush();

        const stagingPath = join(
          desktop.directory,
          `worktree-intent-staging.${credentialAccountHash(accountId)}.json`,
        );
        const savedIntentBySlot = async (): Promise<
          Record<string, unknown>
        > => {
          await desktop.service.flush();
          const saved: unknown = JSON.parse(
            await readFile(stagingPath, "utf8"),
          );
          return z
            .object({
              body: z.object({
                state: z.object({
                  intentByKey: z.record(z.string(), z.unknown()),
                }),
              }),
            })
            .parse(saved).body.state.intentByKey;
        };
        expect((await savedIntentBySlot())[deletedSlot]).toEqual(deletedIntent);
        expect((await savedIntentBySlot())[liveSlot]).toEqual(liveIntent);

        const outcome = deleteLandingDraftRow(deletedDraft, TEST_HOST_ID, null);
        expect(outcome.deleted).toBe(true);
        if (!outcome.deleted || outcome.undo === null)
          throw new Error("expected the deleted draft to offer Undo");
        await desktop.service.flush();
        expect((await savedIntentBySlot())[deletedSlot]).toBeUndefined();
        expect((await savedIntentBySlot())[liveSlot]).toEqual(liveIntent);

        expect(
          outcome.undo({
            signIn: null,
            notice: { shows: () => false, hold: () => undefined },
            legs: new PressLegs(),
          }),
        ).toBe(true);
        await desktop.service.flush();
        expect((await savedIntentBySlot())[deletedSlot]).toBeUndefined();
        expect((await savedIntentBySlot())[liveSlot]).toEqual(liveIntent);
      } finally {
        stopAccountPreferenceEdge();
        stopAccountInstallWatch();
      }
    });
  });
});
