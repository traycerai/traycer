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
  foldedChatIdFromCreateEpicPayload,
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
import {
  initialChatHandoffKey,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  applyLandingDraftDesktopProjection,
  flushLandingDraftProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useTabsStore } from "@/stores/tabs/store";
import { tabItemId } from "@/stores/tabs/layout";
import { worktreeStagingKeyString } from "@/stores/worktree/worktree-intent-staging-store";
import {
  MutationCache,
  QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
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
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { z } from "zod";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
  takeMintedUndeliveredSend,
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
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import {
  EPIC_CREATE_SEED_HOLD_TIMEOUT_MS,
  clearEpicCreateSeedPending,
  markEpicCreateSeedPending,
  readEpicCreateSeed,
} from "@/lib/worktree/pending-epic-create-seeds";
import { createRealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import { wasEpicCreatedThisSession } from "@/lib/epics/session-created-epics";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";

describe("useLandingComposerActions", () => {
  setupLandingComposerActions();

  describe("a Send stamped in main (desktop)", () => {
    let main: LandingSendsTestMain | null = null;
    let stopWatchingDelivery: (() => void) | null = null;
    let observeLandingCall:
      | ((kind: string, response: unknown) => void)
      | null = null;
    let heldSettleResponse:
      | { readonly returned: () => void; readonly release: Promise<void> }
      | null = null;

    /** This window's preload over a fresh main, as the desktop entry wires it. */
    async function openDesktopWindow(): Promise<LandingSendsTestMain> {
      const started = await LandingSendsTestMain.start(null);
      main = started;
      const preload = started.openWindow("w1");
      installDesktopLandingSends({
        ...preload.landingSends,
        call: (request) => {
          const response = preload.landingSends.call(request);
          observeLandingCall?.(request.kind, response);
          if (request.kind === "settle" && heldSettleResponse !== null) {
            const held = heldSettleResponse;
            heldSettleResponse = null;
            return Promise.resolve(response).then(async (answer) => {
              held.returned();
              await held.release;
              return answer;
            });
          }
          return response;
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

    afterEach(async () => {
      stopWatchingDelivery?.();
      stopWatchingDelivery = null;
      observeLandingCall = null;
      heldSettleResponse = null;
      vi.useRealTimers();
      setLandingDraftDesktopProjectionBridge(null);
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

    function observeSubmissionCompletion(draftId: string) {
      const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
      if (runtime === null)
        throw new Error("expected the submitted draft runtime");
      const finished = deferred<void>();
      let sawSubmitting = runtime.store.getState().isSubmitting;
      const stop = runtime.store.subscribe((state) => {
        if (sawSubmitting && !state.isSubmitting) finished.resolve();
        sawSubmitting ||= state.isSubmitting;
      });
      return { promise: finished.promise, stop };
    }

    function observeLandingStampRemoval(
      desktop: LandingSendsTestMain,
      draftId: string,
    ) {
      const removed = deferred<void>();
      let sawStamp = false;
      const check = () => {
        const view = desktop.store.view();
        if (view === null) return;
        if (view.stamps[draftId] !== undefined) sawStamp = true;
        else if (sawStamp) removed.resolve();
      };
      const stop = desktop.store.onChange(check);
      const previousLandingCallObserver = observeLandingCall;
      const observeWindowCall = (kind: string, response: unknown): void => {
        previousLandingCallObserver?.(kind, response);
        if (kind === "settle") check();
      };
      observeLandingCall = observeWindowCall;
      check();
      return {
        promise: removed.promise,
        stop: () => {
          stop();
          if (observeLandingCall === observeWindowCall)
            observeLandingCall = previousLandingCallObserver;
        },
      };
    }

    it.each(["pending", "advanced"] as const)(
      "preserves deadline ownership when registration crosses settlement (%s)",
      async (recordState) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const desktop = await openDesktopWindow();
        const draftId = `draft-crossing-${recordState}`;
        openDraftTab(draftId);
        await flushLandingDraftProjection();
        const savedGlobalSettings = {
          harnessId: "codex",
          model: "gpt-6-sol",
          permissionMode: "supervised",
          reasoningEffort: "medium",
          agentMode: "regular",
          serviceTier: null,
          profileId: null,
          ultracode: false,
        } as const;
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(TEST_HOST_ID, savedGlobalSettings, 1);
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
          staleTombstonesKept: UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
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
          let registrationReads = 0;
          let submitted = false;
          observeLandingCall = (kind) => {
            if (kind === "settle") senderSettlementCalls += 1;
            if (kind === "stamp") stampCalls += 1;
          };
          installDesktopUndeliveredSends({
            ...sender,
            call: (request) => {
              if (
                submitted &&
                request.kind === "get" &&
                request.key === persistKey(STORE_KEYS.initialChatHandoff)
              )
                registrationReads += 1;
              if (request.kind !== "write" || intercepted)
                return sender.call(request);
              const creation = request.writes.find(
                (write) =>
                  write.kind === "create" &&
                  write.key.startsWith(
                    persistKey(STORE_KEYS.initialChatHandoff),
                  ),
              );
              if (creation === undefined || creation.kind !== "create")
                return sender.call(request);
              intercepted = true;
              handoffKey.resolve(creation.key);
              expect(stampCalls).toBe(1);
              expect(registrationReads).toBeGreaterThan(0);
              expect(createCalls()).toEqual([]);
              expect(sends.read(creation.key)).toBeNull();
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
                  .parse(JSON.parse(creation.value));
                siblingSends.call({ kind: "get", key: creation.key });
                const changed = siblingSends.call({
                  kind: "write",
                  clearRevision: request.clearRevision,
                  writes: [
                    {
                      kind: "put",
                      key: creation.key,
                      expected: creation.value,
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
          submitted = true;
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
          expect(
            useComposerRunSettingsStore.getState().getGlobalRunSettings(
              TEST_HOST_ID,
            ),
          ).toEqual(savedGlobalSettings);
          expect(
            Object.keys(
              useComposerRunSettingsStore.getState().epicRunSettingsByEpicHost,
            ),
          ).toEqual([]);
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
      "keeps staging through a sandbox task's optimistic create until the %s answer",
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
            expect(await readFile(path, "utf8")).not.toContain(slot);
          }
        } finally {
          queryClient.clear();
        }
      },
    );

    it("does not seed or dispatch when owner preparation resolves after the Send deadline", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-owner-expired");
      await flushLandingDraftProjection();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const ownerRead = deferred<void>();
      const ownerReply = deferred<{
        readonly kind: "ok";
        readonly host: {
          readonly hostId: string;
          readonly owner: {
            readonly kind: "team";
            readonly id: string;
            readonly name: string;
          };
          readonly kind: "local";
        };
      }>();
      const era = { identity: "user-landing" };
      const auth = {
        currentAuthEra: () => era,
        readHostOwnership: (hostId: string, actualEra: typeof era) => {
          expect(hostId).toBe(TEST_HOST_ID);
          expect(actualEra).toBe(era);
          ownerRead.resolve();
          return ownerReply.promise;
        },
      };
      landingMocks.ownerLookupAuth = auth;
      const deadlineAsked = deferred<string>();
      const deadlineAnswer = deferred<unknown>();
      const deadlineLook = ((
        _method: string,
        params: { readonly taskIds: readonly string[] },
      ) => {
        const epicId = params.taskIds[0];
        deadlineAsked.resolve(epicId);
        return deadlineAnswer.promise;
      }) as HostRequester<HostRpcRegistry>["request"];
      const stop = startHeldLandingSends({
        clientFor: () => ({
          request: deadlineLook,
          requestWithSignal: deadlineLook,
        }),
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      try {
        await ownerRead.promise;
        const ownerQuery = queryClient.getQueryCache().find({
          queryKey: authQueryKeys.hostOwnership(
            auth,
            "user-landing",
            TEST_HOST_ID,
          ),
          exact: true,
        });
        expect(ownerQuery?.state.status).toBe("pending");
        expect(ownerQuery?.state.fetchStatus).toBe("fetching");

        submitDraft(result, "draft-owner-expired");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(desktop.stamps()["draft-owner-expired"]).toBeDefined();
        const stamp = desktop.stamps()["draft-owner-expired"];
        const signal = landingSendDeadlineSignal(stamp.epicId);
        expect(createCalls()).toEqual([]);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(
            stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now(),
          );
        });
        await expect(deadlineAsked.promise).resolves.toBe(stamp.epicId);
        expect(signal?.aborted).toBe(true);
        deadlineAnswer.resolve({
          tasks: { [stamp.epicId]: { status: "confirmed-absent" } },
        });
        await act(async () => {
          await deadlineAnswer.promise;
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(desktop.stamps()["draft-owner-expired"]).toBeUndefined();

        await act(async () => {
          ownerReply.resolve({
            kind: "ok",
            host: {
              hostId: TEST_HOST_ID,
              owner: { kind: "team", id: "team-17", name: "Team 17" },
              kind: "local",
            },
          });
          await ownerReply.promise;
        });
        expect(
          draftRuntimeRegistry
            .getOrHydrate("draft-owner-expired")
            ?.store.getState().isSubmitting,
        ).toBe(false);

        expect(createCalls()).toEqual([]);
        expect(
          queryClient.getQueryCache().find({
            queryKey: hostQueryKeys.method(
              TEST_HOST_ID,
              "worktree.listBindingsForEpic",
              { epicId: stamp.epicId },
            ),
            exact: true,
          }),
        ).toBeUndefined();
        expect(desktop.draftIds("w1")).toEqual(["draft-owner-expired"]);
      } finally {
        stop();
        ownerReply.resolve({
          kind: "ok",
          host: {
            hostId: TEST_HOST_ID,
            owner: { kind: "team", id: "team-17", name: "Team 17" },
            kind: "local",
          },
        });
        deadlineAnswer.resolve({ tasks: {} });
        queryClient.clear();
      }
    });

    it("stops after sibling closure while owner read is held and clocks are early", async () => {
      const desktop = await openDesktopWindow();
      openDraftTab("draft-owner-sibling-closed");
      await flushLandingDraftProjection();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const monotonic = vi.spyOn(performance, "now").mockReturnValue(1_000);
      const ownerRead = deferred<void>();
      const ownerReply = deferred<{
        readonly kind: "ok";
        readonly host: {
          readonly hostId: string;
          readonly owner: {
            readonly kind: "team";
            readonly id: string;
            readonly name: string;
          };
          readonly kind: "local";
        };
      }>();
      const era = { identity: "user-landing" };
      const auth = {
        currentAuthEra: () => era,
        readHostOwnership: (hostId: string, actualEra: typeof era) => {
          expect(hostId).toBe(TEST_HOST_ID);
          expect(actualEra).toBe(era);
          ownerRead.resolve();
          return ownerReply.promise;
        },
      };
      landingMocks.ownerLookupAuth = auth;
      let senderSettlements = 0;
      observeLandingCall = (kind) => {
        if (kind === "settle") senderSettlements += 1;
      };
      const stop = startHeldLandingSends({ clientFor: () => null });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      const submissionFinished = observeSubmissionCompletion(
        "draft-owner-sibling-closed",
      );

      try {
        await ownerRead.promise;
        const ownerQuery = queryClient.getQueryCache().find({
          queryKey: authQueryKeys.hostOwnership(
            auth,
            "user-landing",
            TEST_HOST_ID,
          ),
          exact: true,
        });
        expect(ownerQuery?.state.status).toBe("pending");
        expect(ownerQuery?.state.fetchStatus).toBe("fetching");
        submitDraft(result, "draft-owner-sibling-closed");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        const stamp = desktop.stamps()["draft-owner-sibling-closed"];
        if (stamp === undefined) throw new Error("expected the Send stamp");
        const signal = landingSendDeadlineSignal(stamp.epicId);
        expect(createCalls()).toEqual([]);
        expect(Date.now()).toBeLessThan(
          stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS,
        );
        expect(monotonic()).toBe(1_000);
        expect(signal?.aborted).toBe(false);

        const siblingLanding = desktop.openWindow("w2").landingSends;
        expect(
          siblingLanding.call({
            kind: "settle",
            draftId: "draft-owner-sibling-closed",
            epicId: stamp.epicId,
            sentAt: stamp.sentAt,
            outcome: "deadline-given-up",
          }).kind,
        ).toBe("settled");
        expect(desktop.stamps()["draft-owner-sibling-closed"]).toBeUndefined();
        expect(signal?.aborted).toBe(false);

        await act(async () => {
          ownerReply.reject(new Error("ownership read failed"));
        });
        await submissionFinished.promise;

        expect(createCalls()).toEqual([]);
        expect(senderSettlements).toBe(0);
        expect(signal?.aborted).toBe(false);
        expect(toast.error).not.toHaveBeenCalled();
        expect(pollMocks.pollEpicExistence).not.toHaveBeenCalled();
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        expect(desktop.draftIds("w1")).toEqual(["draft-owner-sibling-closed"]);
      } finally {
        submissionFinished.stop();
        stop();
        ownerReply.resolve({
          kind: "ok",
          host: {
            hostId: TEST_HOST_ID,
            owner: { kind: "team", id: "team-17", name: "Team 17" },
            kind: "local",
          },
        });
        monotonic.mockRestore();
        queryClient.clear();
      }
    });

    it("clears the landing seed when the deadline passes during mutation preparation", async () => {
      const desktop = await openDesktopWindow();
      const draftId = "draft-seed-expired";
      openDraftTab(draftId);
      useLandingDraftStore.getState().addDraftResolvedFolders(draftId, [
        {
          path: WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: TEST_HOST_ID,
        },
      ]);
      useLandingDraftStore
        .getState()
        .setDraftWorkspacePrimary(draftId, WORKSPACE_PATH);
      const projected = flushLandingDraftProjection();
      await desktop.disk.flush();
      await projected;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

      const enteredMutationSetup = deferred<void>();
      const resumeMutationSetup = deferred<void>();
      const mutationSettled = deferred<void>();
      const mutationCache = new MutationCache({
        onMutate: async () => {
          enteredMutationSetup.resolve();
          await resumeMutationSetup.promise;
        },
      });
      const unsubscribeMutationCache = mutationCache.subscribe((event) => {
        if (
          event.type === "updated" &&
          (event.action.type === "success" || event.action.type === "error")
        )
          mutationSettled.resolve();
      });
      const queryClient = new QueryClient({
        mutationCache,
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      const deadlineAsked = deferred<string>();
      const deadlineAnswer = deferred<unknown>();
      const stampSettled = deferred<void>();
      const deadlineLook = ((
        _method: string,
        params: { readonly taskIds: readonly string[] },
      ) => {
        const epicId = params.taskIds[0];
        deadlineAsked.resolve(epicId);
        return deadlineAnswer.promise;
      }) as HostRequester<HostRpcRegistry>["request"];
      const stop = startHeldLandingSends({
        clientFor: () => ({
          request: deadlineLook,
          requestWithSignal: deadlineLook,
        }),
      });
      observeLandingCall = (kind) => {
        if (kind === "settle") stampSettled.resolve();
      };
      let seedIds: { readonly epicId: string; readonly chatId: string } | null =
        null;
      let dispatchedCreate = false;
      const originalRequest = landingMocks.request.getMockImplementation();
      landingMocks.request.mockImplementation((method, payload) => {
        if (method === "epic.create") dispatchedCreate = true;
        return originalRequest?.(method, payload) ?? Promise.resolve({});
      });

      try {
        submitDraft(result, draftId);
        await enteredMutationSetup.promise;
        const stamp = desktop.stamps()[draftId];
        const signal = landingSendDeadlineSignal(stamp.epicId);
        const key = hostQueryKeys.method(
          TEST_HOST_ID,
          "worktree.listBindingsForEpic",
          { epicId: stamp.epicId },
        );
        expect(queryClient.getQueryData(key)).toMatchObject({
          rows: [expect.objectContaining({ workspacePath: WORKSPACE_PATH })],
        });
        const handoff = Object.values(
          useInitialChatHandoffStore.getState().handoffs,
        ).find((candidate) => candidate.epicId === stamp.epicId);
        if (handoff === undefined) throw new Error("expected the chat handoff");
        if (handoff.chatId === null)
          throw new Error("expected the chat handoff id");
        seedIds = { epicId: stamp.epicId, chatId: handoff.chatId };
        expect(readEpicCreateSeed(stamp.epicId, handoff.chatId)).not.toBeNull();
        expect(createCalls()).toEqual([]);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(
            stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now(),
          );
        });
        await expect(deadlineAsked.promise).resolves.toBe(stamp.epicId);
        deadlineAnswer.resolve({
          tasks: { [stamp.epicId]: { status: "confirmed-absent" } },
        });
        await act(async () => {
          await stampSettled.promise;
        });
        expect(desktop.stamps()[draftId]).toBeUndefined();
        expect(signal?.aborted).toBe(true);
        expect(toast.error).toHaveBeenCalledTimes(1);
        expect(toast.error).toHaveBeenCalledWith("Couldn't create task.");

        resumeMutationSetup.resolve();
        await act(async () => {
          await mutationSettled.promise;
        });
        expect(createCalls()).toEqual([]);
        expect(dispatchedCreate).toBe(false);
        expect(readEpicCreateSeed(stamp.epicId, handoff.chatId)).toBeNull();
        expect(queryClient.getQueryData(key)).toBeUndefined();
        expect(desktop.draftIds("w1")).toEqual([draftId]);
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        expect(pollMocks.pollEpicExistence).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledTimes(1);
        expect(toast.error).toHaveBeenCalledWith("Couldn't create task.");
      } finally {
        stop();
        resumeMutationSetup.resolve();
        deadlineAnswer.resolve({ tasks: {} });
        if (seedIds !== null)
          clearEpicCreateSeedPending(seedIds.epicId, seedIds.chatId);
        unsubscribeMutationCache();
        queryClient.clear();
      }
    });

    it.each([
      ["untouched idle", "refusal", "remove"],
      ["host refreshed", "rejection", "keep"],
      ["active fetch", "refusal", "keep"],
      ["replaced hold", "rejection", "keep"],
    ] as const)(
      "clears a late %s seed without disturbing its query during a %s",
      async (cacheState, outcome, queryEffect) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const desktop = await openDesktopWindow();
        const draftId = `late-${cacheState.replaceAll(" ", "-")}`;
        openDraftTab(draftId);
        useLandingDraftStore.getState().addDraftResolvedFolders(draftId, [
          {
            path: WORKSPACE_PATH,
            name: "traycer",
            repoIdentifier: { owner: "traycerai", repo: "traycer" },
            hostId: TEST_HOST_ID,
          },
        ]);
        useLandingDraftStore
          .getState()
          .setDraftWorkspacePrimary(draftId, WORKSPACE_PATH);
        const draftProjection = flushLandingDraftProjection();
        await desktop.disk.flush();
        await draftProjection;
        const reply = deferred<unknown>();
        const dispatched = deferred<void>();
        landingMocks.request.mockImplementation((method) => {
          if (method !== "epic.create") return Promise.resolve({});
          dispatched.resolve();
          return reply.promise;
        });
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: Infinity } },
        });
        const { result } = renderHook(
          () => useLandingComposerActions(useTestPlacementTarget()),
          { wrapper: queryClientWrapper(queryClient) },
        );
        let clearSeedOnExit: () => void = () => undefined;
        let stopObservingSubmission: (() => void) | null = null;
        const activeFetch = deferred<{ readonly rows: readonly [] }>();
        const fetching: { current: Promise<unknown> | null } = {
          current: null,
        };
        try {
          submitDraft(result, draftId);
          if (lateState === "replacement seed")
            console.info("[deadline-phase] replacement-seed: create-dispatched");
          await dispatched.promise;
          expect(createCalls()).toHaveLength(1);
          const epicId = createdEpicIdFromRequests();
          const createRequest = landingMocks.request.mock.calls.find(
            ([method]) => method === "epic.create",
          );
          const chatId =
            createRequest === undefined
              ? null
              : foldedChatIdFromCreateEpicPayload(createRequest[1]);
          if (chatId === null)
            throw new Error("expected folded create chat id");
          clearSeedOnExit = () => clearEpicCreateSeedPending(epicId, chatId);
          const key = hostQueryKeys.method(
            TEST_HOST_ID,
            "worktree.listBindingsForEpic",
            { epicId },
          );
          const seededQuery = queryClient.getQueryCache().find({
            queryKey: key,
            exact: true,
          });
          expect(seededQuery).toBeDefined();
          const seededData = queryClient.getQueryData(key);
          const seededUpdateCount = seededQuery?.state.dataUpdateCount;
          expect(seededData).toMatchObject({
            rows: [expect.objectContaining({ workspacePath: WORKSPACE_PATH })],
          });
          const ownedSeed = readEpicCreateSeed(epicId, chatId);
          expect(ownedSeed).not.toBeNull();

          const replacementRelease = vi.fn();
          let fetchCalls = 0;
          const fetchStarted = deferred<void>();
          const prepareCacheState = {
            "untouched idle": () => undefined,
            "host refreshed": () => {
              queryClient.setQueryData(key, { rows: [] });
            },
            "active fetch": async () => {
              fetching.current = queryClient.fetchQuery(
                queryOptions({
                  queryKey: key,
                  staleTime: 0,
                  queryFn: () => {
                    fetchCalls += 1;
                    fetchStarted.resolve();
                    return activeFetch.promise;
                  },
                }),
              );
              await fetchStarted.promise;
            },
            "replaced hold": () => {
              markEpicCreateSeedPending(epicId, chatId, {
                hostId: TEST_HOST_ID,
                seededMessageId: null,
                seedRows: true,
                heldForDeferredCreate: true,
                release: replacementRelease,
              });
            },
          }[cacheState];
          await prepareCacheState();
          const stamp = desktop.stamps()[draftId];
          const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
          if (runtime === null)
            throw new Error("expected the submitted draft runtime");
          const submissionFinished = deferred<void>();
          let sawSubmitting = runtime.store.getState().isSubmitting;
          stopObservingSubmission = runtime.store.subscribe((state) => {
            if (sawSubmitting && !state.isSubmitting)
              submissionFinished.resolve();
            sawSubmitting = sawSubmitting || state.isSubmitting;
          });
          await act(async () => {
            await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
          });
          expect(landingSendDeadlineSignal(epicId)?.aborted).toBe(true);
          const expectedRelease = {
            "untouched idle": ownedSeed?.release,
            "host refreshed": ownedSeed?.release,
            "active fetch": ownedSeed?.release,
            "replaced hold": replacementRelease,
          }[cacheState];
          expect(readEpicCreateSeed(epicId, chatId)?.release).toBe(
            expectedRelease,
          );
          expect(
            queryClient.getQueryCache().find({ queryKey: key, exact: true }),
          ).toBe(seededQuery);

          const respondToCreate = {
            refusal: () =>
              reply.resolve({
                roomInfo: null,
                task: null,
                refusal: {
                  kind: "local-store-unavailable",
                  message: "Create was refused.",
                  remedy: "Retry after repairing the store.",
                },
              }),
            rejection: () =>
              reply.reject(
                new HostTransportFailureError({
                  code: "RPC_ERROR",
                  message: "Create response arrived after the deadline.",
                  requestId: "late-create",
                  method: "epic.create",
                  fatalDetails: null,
                }),
              ),
          }[outcome];
          respondToCreate();
          await submissionFinished.promise;
          const assertSeedAfterCleanup = {
            "untouched idle": () =>
              expect(readEpicCreateSeed(epicId, chatId)).toBeNull(),
            "host refreshed": () =>
              expect(readEpicCreateSeed(epicId, chatId)).toBeNull(),
            "active fetch": () =>
              expect(readEpicCreateSeed(epicId, chatId)).toBeNull(),
            "replaced hold": () =>
              expect(readEpicCreateSeed(epicId, chatId)?.release).toBe(
                replacementRelease,
              ),
          }[cacheState];
          assertSeedAfterCleanup();
          expect(desktop.stamps()[draftId]).toEqual(stamp);
          expect(desktop.draftIds("w1")).toEqual([draftId]);
          expect(landingMocks.navigate).not.toHaveBeenCalled();
          expect(pollMocks.pollEpicExistence).not.toHaveBeenCalled();
          expect(toast.error).not.toHaveBeenCalled();
          expect(createCalls()).toHaveLength(1);
          expect(
            landingMocks.request.mock.calls.some(
              (call) => call[0] === "worktree.listBindingsForEpic",
            ),
          ).toBe(false);

          const query = queryClient.getQueryCache().find({
            queryKey: key,
            exact: true,
          });
          const expectedUpdateCount = {
            "untouched idle": seededUpdateCount,
            "host refreshed": (seededUpdateCount ?? 0) + 1,
            "active fetch": seededUpdateCount,
            "replaced hold": seededUpdateCount,
          }[cacheState];
          const assertQueryEffect = {
            remove: () => expect(query).toBeUndefined(),
            keep: () => {
              expect(query).toBe(seededQuery);
              expect(query?.state.dataUpdateCount).toBe(expectedUpdateCount);
            },
          }[queryEffect];
          assertQueryEffect();
          const assertRemainingCacheState = {
            "untouched idle": () => undefined,
            "host refreshed": () =>
              expect(queryClient.getQueryData(key)).toEqual({ rows: [] }),
            "active fetch": async () => {
              expect(query?.state.fetchStatus).toBe("fetching");
              expect(fetchCalls).toBe(1);
              const activeFetchPromise = fetching.current;
              if (activeFetchPromise === null)
                throw new Error("expected the active query fetch");
              activeFetch.resolve({ rows: [] });
              await activeFetchPromise;
            },
            "replaced hold": () => undefined,
          }[cacheState];
          await assertRemainingCacheState();
          clearEpicCreateSeedPending(epicId, chatId);
        } finally {
          activeFetch.resolve({ rows: [] });
          const pendingFetch = fetching.current;
          if (pendingFetch !== null) await pendingFetch;
          stopObservingSubmission?.();
          clearSeedOnExit();
          queryClient.clear();
        }
      },
    );

    it("keeps a host-refreshed binding cache when sibling deadline absence beats a held positive poll", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const desktop = await openDesktopWindow();
      const draftId = "positive-poll-after-terminal";
      openDraftTab(draftId);
      useLandingDraftStore.getState().addDraftResolvedFolders(draftId, [
        {
          path: WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: TEST_HOST_ID,
        },
      ]);
      useLandingDraftStore
        .getState()
        .setDraftWorkspacePrimary(draftId, WORKSPACE_PATH);
      const projection = flushLandingDraftProjection();
      await desktop.disk.flush();
      await projection;

      const createReply = deferred<unknown>();
      const dispatched = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method !== "epic.create") return Promise.resolve({});
        dispatched.resolve();
        return createReply.promise;
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      const latePositive = deferred<"exists">();
      const pollStarted = deferred<void>();
      const deadlineNotice = deferred<void>();
      vi.mocked(toast.error).mockImplementation(() => deadlineNotice.resolve());
      pollMocks.pollEpicExistence.mockImplementation(() => {
        pollStarted.resolve();
        return latePositive.promise;
      });
      const siblingAsked = deferred<void>();
      const siblingAnswer = deferred<unknown>();
      let siblingTaskId: string | null = null;
      const siblingRequest = ((
        _method: string,
        params: { readonly taskIds: readonly string[] },
      ) => {
        const taskId = params.taskIds[0];
        if (taskId !== undefined) {
          siblingTaskId = taskId;
          siblingAsked.resolve();
        }
        return siblingAnswer.promise;
      }) as HostRequester<HostRpcRegistry>["request"];
      const siblingStop = startHeldLandingSends({
        clientFor: () => ({
          request: siblingRequest,
          requestWithSignal: siblingRequest,
        }),
      });
      let senderSettlements = 0;
      observeLandingCall = (kind) => {
        if (kind === "settle") senderSettlements += 1;
      };
      let clearSeedOnExit: () => void = () => undefined;
      const submissionFinished = observeSubmissionCompletion(draftId);
      try {
        submitDraft(result, draftId);
        await dispatched.promise;
        const stamp = desktop.stamps()[draftId];
        const createRequest = landingMocks.request.mock.calls.find(
          ([method]) => method === "epic.create",
        );
        const chatId =
          createRequest === undefined
            ? null
            : foldedChatIdFromCreateEpicPayload(createRequest[1]);
        if (chatId === null)
          throw new Error("expected folded create chat id");
        clearSeedOnExit = () =>
          clearEpicCreateSeedPending(stamp.epicId, chatId);
        const key = hostQueryKeys.method(
          TEST_HOST_ID,
          "worktree.listBindingsForEpic",
          { epicId: stamp.epicId },
        );
        expect(readEpicCreateSeed(stamp.epicId, chatId)).not.toBeNull();
        const provisionalQuery = queryClient.getQueryCache().find({
          queryKey: key,
          exact: true,
        });
        expect(provisionalQuery).toBeDefined();

        createReply.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "Create answer was lost.",
            requestId: "lost-before-sibling-settlement",
            method: "epic.create",
            fatalDetails: null,
          }),
        );
        await pollStarted.promise;
        expect(readEpicCreateSeed(stamp.epicId, chatId)).toBeNull();
        expect(
          queryClient.getQueryCache().find({ queryKey: key, exact: true }),
        ).toBeUndefined();
        const deadlineAt = stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(deadlineAt - Date.now());
          await siblingAsked.promise;
        });
        const lookupEpicId = siblingTaskId;
        if (lookupEpicId === null)
          throw new Error("expected the sibling's task-context epic id");
        expect(lookupEpicId).toBe(stamp.epicId);
        const stampRemoved = observeLandingStampRemoval(desktop, draftId);
        siblingAnswer.resolve({
          tasks: { [lookupEpicId]: { status: "confirmed-absent" } },
        });
        await stampRemoved.promise;
        stampRemoved.stop();
        await deadlineNotice.promise;
        expect(toast.error).toHaveBeenCalledTimes(1);
        const settlementCallsBeforeLatePoll = senderSettlements;
        vi.setSystemTime(deadlineAt - 1);
        expect(Date.now()).toBe(deadlineAt - 1);

        const seededQueryData = { rows: [] };
        queryClient.setQueryData(key, seededQueryData);
        const hostRefreshedQuery = queryClient
          .getQueryCache()
          .find({ queryKey: key, exact: true });
        if (hostRefreshedQuery === undefined)
          throw new Error("expected the host-refreshed binding query");
        const refreshedUpdateCount = hostRefreshedQuery.state.dataUpdateCount;
        latePositive.resolve("exists");
        await submissionFinished.promise;
        expect(desktop.draftIds("w1")).toEqual([draftId]);
        expect(readEpicCreateSeed(stamp.epicId, chatId)).toBeNull();
        expect(
          queryClient.getQueryCache().find({ queryKey: key, exact: true }),
        ).toBe(hostRefreshedQuery);
        expect(queryClient.getQueryData(key)).toBe(seededQueryData);
        expect(hostRefreshedQuery.state.dataUpdateCount).toBe(
          refreshedUpdateCount,
        );
        expect(senderSettlements).toBe(settlementCallsBeforeLatePoll);
        expect(pollMocks.pollEpicExistence).toHaveBeenCalledTimes(1);
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledTimes(1);
        expect(toast.error).toHaveBeenCalledWith("Couldn't create task.");
      } finally {
        submissionFinished.stop();
        siblingStop();
        siblingAnswer.resolve({ tasks: {} });
        latePositive.resolve("exists");
        clearSeedOnExit();
        vi.mocked(toast.error).mockReset();
        queryClient.clear();
      }
      });

    it.each(["newer host result", "replacement seed"] as const)(
      "recovers a positive poll without overwriting a %s during settlement",
      async (lateState) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const desktop = await openDesktopWindow();
        const draftId = `poll-recovery-${lateState.replaceAll(" ", "-")}`;
        openDraftTab(draftId);
        useLandingDraftStore.getState().addDraftResolvedFolders(draftId, [
          {
            path: WORKSPACE_PATH,
            name: "traycer",
            repoIdentifier: { owner: "traycerai", repo: "traycer" },
            hostId: TEST_HOST_ID,
          },
        ]);
        useLandingDraftStore
          .getState()
          .setDraftWorkspacePrimary(draftId, WORKSPACE_PATH);
        const projection = flushLandingDraftProjection();
        await desktop.disk.flush();
        await projection;

        const createReply = deferred<unknown>();
        const dispatched = deferred<void>();
        landingMocks.request.mockImplementation((method) => {
          if (method !== "epic.create") return Promise.resolve({});
          dispatched.resolve();
          return createReply.promise;
        });
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: Infinity } },
        });
        const { result } = renderHook(
          () => useLandingComposerActions(useTestPlacementTarget()),
          { wrapper: queryClientWrapper(queryClient) },
        );
        const positivePoll = deferred<"exists">();
        const pollStarted = deferred<void>();
        pollMocks.pollEpicExistence.mockImplementation(() => {
          pollStarted.resolve();
          return positivePoll.promise;
        });
        const settlementReturned = deferred<void>();
        const releaseSettlementResponse = deferred<void>();
        const unavailableSettlementReturned = deferred<void>();
        const rendererRetryScheduled = deferred<void>();
        let restoreRetryTimerSpy = () => undefined;
        let createReplyRejected = false;
        let positivePollResolved = false;
        if (lateState === "newer host result") {
          const setTimeoutBeforeSpy = globalThis.setTimeout;
          const retryTimerSpy = vi.spyOn(globalThis, "setTimeout");
          retryTimerSpy.mockImplementation((handler, timeout, ...args) => {
            if (timeout === 5_000) rendererRetryScheduled.resolve();
            return setTimeoutBeforeSpy(handler, timeout, ...args);
          });
          restoreRetryTimerSpy = () => retryTimerSpy.mockRestore();
          observeLandingCall = (kind, response) => {
            if (
              kind === "settle" &&
              typeof response === "object" &&
              response !== null &&
              "kind" in response &&
              response.kind === "unavailable"
            )
              unavailableSettlementReturned.resolve();
          };
        } else {
          heldSettleResponse = {
            returned: () => settlementReturned.resolve(),
            release: releaseSettlementResponse.promise,
          };
        }
        let clearSeedOnExit: () => void = () => undefined;
        let activeFetch: Promise<{ readonly rows: readonly [] }> | null = null;
        const hostFetchResult = deferred<{ readonly rows: readonly [] }>();
        const stampRemoved = observeLandingStampRemoval(desktop, draftId);
        const submissionFinished = observeSubmissionCompletion(draftId);
        try {
          submitDraft(result, draftId);
          await dispatched.promise;
          const stamp = desktop.stamps()[draftId];
          const createRequest = landingMocks.request.mock.calls.find(
            ([method]) => method === "epic.create",
          );
          const chatId =
            createRequest === undefined
              ? null
              : foldedChatIdFromCreateEpicPayload(createRequest[1]);
          if (chatId === null)
            throw new Error("expected folded create chat id");
          clearSeedOnExit = () => clearEpicCreateSeedPending(stamp.epicId, chatId);
          const key = hostQueryKeys.method(
            TEST_HOST_ID,
            "worktree.listBindingsForEpic",
            { epicId: stamp.epicId },
          );
          const originalQuery = queryClient.getQueryCache().find({
            queryKey: key,
            exact: true,
          });
          expect(queryClient.getQueryData(key)).toMatchObject({
            rows: [expect.objectContaining({ workspacePath: WORKSPACE_PATH })],
          });
          expect(readEpicCreateSeed(stamp.epicId, chatId)).toMatchObject({
            seedRows: true,
          });

          createReply.reject(
            new HostTransportFailureError({
              code: "RPC_ERROR",
              message: "Create answer was lost.",
              requestId: "poll-recovery-lost-answer",
              method: "epic.create",
              fatalDetails: null,
            }),
          );
          createReplyRejected = true;
          if (lateState === "replacement seed")
            console.info("[deadline-phase] replacement-seed: poll-started");
          await pollStarted.promise;

          if (lateState === "newer host result")
            desktop.fs.failNext = "write";
          positivePoll.resolve("exists");
          positivePollResolved = true;
          if (lateState === "newer host result") {
            await unavailableSettlementReturned.promise;
            await rendererRetryScheduled.promise;
            restoreRetryTimerSpy();
            expect(desktop.fs.failNext).toBeNull();
            expect(desktop.stamps()[draftId]).toEqual(stamp);
          } else {
            console.info("[deadline-phase] replacement-seed: settle-response-returned");
            await settlementReturned.promise;
            console.info("[deadline-phase] replacement-seed: stamp-removed");
            await stampRemoved.promise;
            expect(desktop.stamps()[draftId]).toBeUndefined();
            expect(desktop.draftIds("w1")).toEqual([]);
            const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
            if (runtime === null)
              throw new Error("expected the held submitted draft runtime");
            expect(runtime.store.getState().isSubmitting).toBe(true);
          }
          expect(landingMocks.navigate).not.toHaveBeenCalled();

          const hostRows = { rows: [] as const };
          let replacementRelease: (() => void) | null = null;
          if (lateState === "newer host result") {
            const fetchStarted = deferred<void>();
            activeFetch = queryClient.fetchQuery(
              queryOptions({
                queryKey: key,
                staleTime: 0,
                queryFn: () => {
                  fetchStarted.resolve();
                  return hostFetchResult.promise;
                },
              }),
            );
            await fetchStarted.promise;
            const fetchingQuery = queryClient.getQueryCache().find({
              queryKey: key,
              exact: true,
            });
            expect(fetchingQuery?.state.fetchStatus).toBe("fetching");
            hostFetchResult.resolve(hostRows);
            await activeFetch;
          } else {
            queryClient.setQueryData(key, hostRows);
            replacementRelease = vi.fn();
            markEpicCreateSeedPending(stamp.epicId, chatId, {
              hostId: TEST_HOST_ID,
              seededMessageId: null,
              seedRows: true,
              heldForDeferredCreate: true,
              release: replacementRelease,
            });
          }
          const currentQuery = queryClient.getQueryCache().find({
            queryKey: key,
            exact: true,
          });
          const hostUpdateCount = currentQuery?.state.dataUpdateCount;

          if (lateState === "newer host result") {
            await act(async () => {
              await vi.advanceTimersByTimeAsync(5_000);
              await stampRemoved.promise;
            });
          } else {
            releaseSettlementResponse.resolve();
          }
          if (lateState === "replacement seed")
            console.info("[deadline-phase] replacement-seed: submission-finished");
          await submissionFinished.promise;
          await desktop.disk.flush();
          expect(queryClient.getQueryCache().find({ queryKey: key, exact: true })).toBe(
            currentQuery,
          );
          expect(queryClient.getQueryData(key)).toBe(hostRows);
          expect(currentQuery?.state.dataUpdateCount).toBe(hostUpdateCount);
          expect(landingMocks.navigate).toHaveBeenCalledTimes(1);

          if (lateState === "newer host result") {
            const recoveredSeed = readEpicCreateSeed(stamp.epicId, chatId);
            expect(recoveredSeed).toMatchObject({
              seedRows: false,
              heldForDeferredCreate: false,
            });
            if (recoveredSeed === null)
              throw new Error("expected setup-completion seed marker");
            await act(async () => {
              await vi.advanceTimersByTimeAsync(
                EPIC_CREATE_SEED_HOLD_TIMEOUT_MS,
              );
            });
            expect(currentQuery?.state.isInvalidated).toBe(true);
            expect(readEpicCreateSeed(stamp.epicId, chatId)).toBeNull();
          } else {
            const replacement = readEpicCreateSeed(stamp.epicId, chatId);
            expect(replacement?.release).toBe(replacementRelease);
            expect(replacement).toMatchObject({
              seedRows: true,
              heldForDeferredCreate: true,
            });
          }
          expect(toast.error).not.toHaveBeenCalled();
        } finally {
          stampRemoved.stop();
          if (!createReplyRejected)
            createReply.reject(new Error("release unfinished create in cleanup"));
          if (!positivePollResolved) positivePoll.resolve("exists");
          releaseSettlementResponse.resolve();
          restoreRetryTimerSpy();
          hostFetchResult.resolve({ rows: [] });
          if (activeFetch !== null) await activeFetch.catch(() => undefined);
          desktop.fs.failNext = null;
          await vi.advanceTimersByTimeAsync(5_000);
          await submissionFinished.promise;
          submissionFinished.stop();
          clearSeedOnExit();
          queryClient.clear();
        }
      },
    );

    it("tracks the canonical binding key when a positive poll has no optimistic rows", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const desktop = await openDesktopWindow();
      const draftId = "poll-recovery-without-optimistic-rows";
      openDraftTab(draftId);
      const createReply = deferred<unknown>();
      const dispatched = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method !== "epic.create") return Promise.resolve({});
        dispatched.resolve();
        return createReply.promise;
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      const positivePoll = deferred<"exists">();
      const pollStarted = deferred<void>();
      pollMocks.pollEpicExistence.mockImplementation(() => {
        pollStarted.resolve();
        return positivePoll.promise;
      });
      const settlementReturned = deferred<void>();
      const releaseSettlementResponse = deferred<void>();
      heldSettleResponse = {
        returned: () => settlementReturned.resolve(),
        release: releaseSettlementResponse.promise,
      };
      let clearSeedOnExit: () => void = () => undefined;
      let createReplyRejected = false;
      const stampRemoved = observeLandingStampRemoval(desktop, draftId);
      const submissionFinished = observeSubmissionCompletion(draftId);
      try {
        submitDraft(result, draftId);
        console.info("[deadline-phase] no-rows: create-dispatched");
        await dispatched.promise;
        const stamp = desktop.stamps()[draftId];
        const createRequest = landingMocks.request.mock.calls.find(
          ([method]) => method === "epic.create",
        );
        const chatId =
          createRequest === undefined
            ? null
            : foldedChatIdFromCreateEpicPayload(createRequest[1]);
        if (chatId === null) throw new Error("expected folded create chat id");
        clearSeedOnExit = () => clearEpicCreateSeedPending(stamp.epicId, chatId);
        const key = hostQueryKeys.method(
          TEST_HOST_ID,
          "worktree.listBindingsForEpic",
          { epicId: stamp.epicId },
        );
        expect(queryClient.getQueryCache().find({ queryKey: key, exact: true })).toBe(
          undefined,
        );
        expect(readEpicCreateSeed(stamp.epicId, chatId)).toMatchObject({
          seedRows: false,
        });

        createReply.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "Create answer was lost.",
            requestId: "poll-recovery-no-rows",
            method: "epic.create",
            fatalDetails: null,
          }),
        );
        createReplyRejected = true;
        console.info("[deadline-phase] no-rows: poll-started");
        await pollStarted.promise;
        positivePoll.resolve("exists");
        console.info("[deadline-phase] no-rows: settle-response-returned");
        await settlementReturned.promise;
        console.info("[deadline-phase] no-rows: stamp-removed");
        await stampRemoved.promise;

        const hostRows = { rows: [] as const };
        queryClient.setQueryData(key, hostRows);
        const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
        const updateCount = query?.state.dataUpdateCount;
        releaseSettlementResponse.resolve();
        console.info("[deadline-phase] no-rows: submission-finished");
        await submissionFinished.promise;
        expect(queryClient.getQueryData(key)).toBe(hostRows);
        expect(queryClient.getQueryCache().find({ queryKey: key, exact: true })).toBe(
          query,
        );
        expect(query?.state.dataUpdateCount).toBe(updateCount);
        expect(readEpicCreateSeed(stamp.epicId, chatId)).toMatchObject({
          seedRows: false,
          heldForDeferredCreate: false,
        });
      } finally {
        stampRemoved.stop();
        if (!createReplyRejected)
          createReply.reject(new Error("release unfinished create in cleanup"));
        positivePoll.resolve("exists");
        releaseSettlementResponse.resolve();
        await submissionFinished.promise;
        submissionFinished.stop();
        clearSeedOnExit();
        queryClient.clear();
      }
    });

    it("retires a poll-confirmed landing when its press ends during a main settlement retry", async () => {
      const originalFetch = globalThis.fetch;
      const signIn = await createRealSignInBinding();
      landingMocks.writePressBinding = signIn.binding;
      const desktop = await openDesktopWindow();
      const draftId = "draft-press-ended-during-land";
      openDraftTab(draftId);
      await flushLandingDraftProjection();
      const createReply = deferred<unknown>();
      const dispatched = deferred<void>();
      const positivePoll = deferred<"exists">();
      const pollStarted = deferred<void>();
      const unavailableSettlementReturned = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method !== "epic.create") return Promise.resolve({});
        dispatched.resolve();
        return createReply.promise;
      });
      pollMocks.pollEpicExistence.mockImplementation(() => {
        pollStarted.resolve();
        return positivePoll.promise;
      });
      observeLandingCall = (kind, response) => {
        if (
          kind === "settle" &&
          typeof response === "object" &&
          response !== null &&
          "kind" in response &&
          response.kind === "unavailable"
        )
          unavailableSettlementReturned.resolve();
      };
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      const QueryClientWrapper = queryClientWrapper(queryClient);
      const wrapper = (props: { readonly children: ReactNode }) => (
        <EpicSessionLifecycleBridge>
          <QueryClientWrapper>{props.children}</QueryClientWrapper>
        </EpicSessionLifecycleBridge>
      );
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper },
      );
      const stampRemoved = observeLandingStampRemoval(desktop, draftId);
      const submissionFinished = observeSubmissionCompletion(draftId);
      const rendererRetryScheduled = deferred<void>();
      let restoreRetryTimerSpy = () => undefined;
      try {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const setTimeoutBeforeSpy = globalThis.setTimeout;
        const retryTimerSpy = vi.spyOn(globalThis, "setTimeout");
        retryTimerSpy.mockImplementation((handler, timeout, ...args) => {
          if (timeout === 5_000) rendererRetryScheduled.resolve();
          return setTimeoutBeforeSpy(handler, timeout, ...args);
        });
        restoreRetryTimerSpy = () => retryTimerSpy.mockRestore();
        submitDraft(result, draftId);
        await dispatched.promise;
        const createRequest = landingMocks.request.mock.calls.find(
          ([method]) => method === "epic.create",
        );
        const chatId =
          createRequest === undefined
            ? null
            : foldedChatIdFromCreateEpicPayload(createRequest[1]);
        if (chatId === null) throw new Error("expected folded create chat id");
        const epicId = createdEpicIdFromRequests();
        const stamp = desktop.stamps()[draftId];
        if (stamp === undefined)
          throw new Error("expected the live landing stamp");
        expect(readEpicCreateSeed(epicId, chatId)).not.toBeNull();
        expect(wasEpicCreatedThisSession(epicId)).toBe(true);

        createReply.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "Create answer was lost.",
            requestId: "press-ended-poll-recovery",
            method: "epic.create",
            fatalDetails: null,
          }),
        );
        await pollStarted.promise;
        desktop.fs.failNext = "write";
        positivePoll.resolve("exists");
        await unavailableSettlementReturned.promise;
        await rendererRetryScheduled.promise;
        expect(desktop.fs.failNext).toBeNull();
        expect(desktop.stamps()[draftId]).toEqual(stamp);
        const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
        if (runtime === null)
          throw new Error("expected the held submitted draft runtime");
        expect(runtime.store.getState().isSubmitting).toBe(true);
        expect(landingMocks.navigate).not.toHaveBeenCalled();

        await act(async () => {
          await signIn.switchTo("user-b");
        });
        restoreRetryTimerSpy();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_000);
          await stampRemoved.promise;
        });
        await submissionFinished.promise;
        await desktop.disk.flush();

        expect(desktop.stamps()[draftId]).toBeUndefined();
        expect(desktop.draftIds("w1")).toEqual([]);
        expect(wasEpicCreatedThisSession(epicId)).toBe(false);
        expect(readEpicCreateSeed(epicId, chatId)).toBeNull();
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        expect(toast.error).not.toHaveBeenCalled();
        expect(pollMocks.pollEpicExistence).toHaveBeenCalledTimes(1);
      } finally {
        stampRemoved.stop();
        submissionFinished.stop();
        restoreRetryTimerSpy();
        heldSettleResponse = null;
        positivePoll.resolve("exists");
        signIn.dispose();
        landingMocks.writePressBinding = null;
        vi.stubGlobal("fetch", originalFetch);
        queryClient.clear();
      }
    });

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

    it("releases every fresh-ID hint when the preliminary handoff read fails repeatedly", async () => {
      const desktop = await openDesktopWindow();
      const draftId = "draft-unavailable-handoff";
      openDraftTab(draftId);
      const keys = new Set<string>();
      const watch = desktop
        .openWindow("watcher")
        .landingSends.onChange((view) => {
          if (view === null || !Object.hasOwn(view.stamps, draftId)) return;
          const stamp = view.stamps[draftId];
          keys.add(
            recordMapStorageKey(
              persistKey(STORE_KEYS.initialChatHandoff),
              initialChatHandoffKey({
                userId: stamp.accountId,
                epicId: stamp.epicId,
                hostId: stamp.hostId,
              }),
            ),
          );
        });
      const read = vi.fn();
      installDesktopUndeliveredSends({
        call: (request) => {
          if (request.kind === "get") read(request.key);
          return { kind: "unavailable", reason: "file unreadable" };
        },
        onChange: () => ({ dispose: () => undefined }),
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      try {
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          submitDraft(result, draftId);
          await waitFor(() => {
            expect(keys.size).toBe(attempt);
            expect(desktop.stamps()).toEqual({});
          });
        }
        expect(read).toHaveBeenCalledTimes(5);
        expect(createCalls()).toEqual([]);
        expect(desktop.draftIds("w1")).toEqual([draftId]);
        expect([...keys].filter(takeMintedUndeliveredSend)).toEqual([]);
      } finally {
        watch.dispose();
        resetUndeliveredSendsForTests();
        queryClient.clear();
      }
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
      console.info("[deadline-phase] sibling-edit: create-dispatched");
      await waitFor(() => {
        expect(createCalls()).toHaveLength(1);
      });
      desktop.loseNextReply("w1", "settle");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await act(async () => {
        reply.resolve({ roomInfo: null, initialTurnStarted: true });
        await reply.promise;
      });
      console.info("[deadline-phase] sibling-edit: stamp-removed");
      await vi.waitFor(() => {
        expect(desktop.stamps()).toEqual({});
      });
      // The removal is on disk and the other window acknowledged.
      console.info("[deadline-phase] sibling-edit: disk-flushed");
      await desktop.disk.flush();
      sibling.landingSends.call({
        kind: "ack",
        revision: desktop.view().deliveryRevision,
      });

      console.info("[deadline-phase] sibling-edit: renderer-retry-advanced");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      console.info("[deadline-phase] sibling-edit: draft-removed");
      await vi.waitFor(() => {
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
      });
      console.info("[deadline-phase] sibling-edit: delivery-finalized");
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
  });
});
