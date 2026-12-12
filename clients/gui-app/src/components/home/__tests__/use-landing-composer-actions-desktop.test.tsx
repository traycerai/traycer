import {
  setupLandingComposerActions,
  landingMocks,
  SUBMITTED_PROMPT,
  WORKSPACE_PATH,
  TEST_HOST_ID,
  useTestPlacementTarget,
  deferred,
  queryClientWrapper,
  defaultToolbar,
  editorHandleForPrompt,
  createdEpicIdFromRequests,
  jsonContentForPrompt,
} from "./use-landing-composer-actions.fixture";
import {
  installPrestartHost,
  openPrestartedStream,
  removePrestartHost,
} from "./landing-prestart-harness";

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  useLandingComposerActions,
  type LandingComposerActions,
} from "@/components/home/hooks/use-landing-composer-actions";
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
  readStagedWorktreeIntent,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { z } from "zod";
import { worktreeIntentStagingKey } from "@/lib/persist";
import {
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "@/lib/persist/undelivered-sends-port";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { createRealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";

describe("useLandingComposerActions", () => {
  setupLandingComposerActions();

  describe("a window-owned desktop Send", () => {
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
      vi.clearAllTimers();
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

    function createCalls(): Parameters<typeof landingMocks.request>[] {
      return landingMocks.request.mock.calls.filter(
        (call) => call[0] === "epic.create",
      );
    }

    function landingPick(branchName: string) {
      return {
        entries: [
          {
            kind: "worktree" as const,
            scripts: null,
            workspacePath: "/repo/landing-worktree-pick",
            repoIdentifier: { owner: "traycerai", repo: "traycer" },
            isPrimary: true,
            branch: {
              type: "new" as const,
              name: branchName,
              source: "main",
              carryUncommittedChanges: false,
            },
          },
        ],
      };
    }

    function stageLandingPick(draftId: string, branchName: string) {
      const intent = landingPick(branchName);
      const key = {
        surface: "landing" as const,
        hostId: TEST_HOST_ID,
        draftId,
      };
      const workspacePath = intent.entries[0].workspacePath;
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
                      name: branchName,
                      repoIdentifier: { owner: "traycerai", repo: "traycer" },
                      hostId: TEST_HOST_ID,
                    },
                  },
                  primaryPath: workspacePath,
                },
              }
            : draft,
        ),
      }));
      act(() => {
        useWorktreeIntentStagingStore.getState().stageIntent(key, intent);
      });
      return { key, intent };
    }

    async function pump(): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      });
    }

    async function flushUntil(ready: () => boolean): Promise<void> {
      for (let step = 0; step < 40 && !ready(); step += 1) await pump();
    }

    function renderActions() {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const rendered = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      return { ...rendered, queryClient };
    }

    it("keeps the draft and its staged worktree when the first message cannot be saved", async () => {
      await openDesktopWindow();
      const draftId = "draft-unsaved";
      openDraftTab(draftId);
      const { key, intent } = stageLandingPick(draftId, "kept-on-refusal");
      installDesktopUndeliveredSends({
        call: () => ({ kind: "unavailable", reason: "file unreadable" }),
        onChange: () => ({ dispose: () => undefined }),
      });
      const { result, queryClient } = renderActions();
      try {
        submitDraft(result, draftId);
        await waitFor(() => {
          expect(toast.error).toHaveBeenCalledWith(
            "Couldn't create task.",
            expect.objectContaining({
              description: "Your message couldn't be saved. Try again.",
            }),
          );
        });
        expect(createCalls()).toEqual([]);
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toContain(draftId);
        expect(readStagedWorktreeIntent(key)).toEqual(intent);
        expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
        expect(landingMocks.navigate).not.toHaveBeenCalled();
      } finally {
        resetUndeliveredSendsForTests();
        queryClient.clear();
      }
    });

    it("keeps the draft and its staged worktree while the computer's owner is unread, then creates with that owner", async () => {
      await openDesktopWindow();
      const draftId = "draft-owner";
      openDraftTab(draftId);
      const { key, intent } = stageLandingPick(
        draftId,
        "kept-while-owner-unread",
      );
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 3 },
      });
      useAuthStore.setState({
        shareableTeams: [{ teamId: "t1", slug: "acme", avatarUrl: null }],
      });
      const ownership = deferred<{
        kind: "ok";
        host: {
          hostId: string;
          owner: { kind: "team"; id: string; name: string };
          kind: "machine";
          sharingGeneration: null;
          environmentId: null;
        };
      }>();
      const reads: string[] = [];
      const signIn = await createRealSignInBinding();
      landingMocks.writePressBinding = signIn.binding;
      vi.spyOn(signIn.auth, "readHostOwnership").mockImplementation(
        (hostId) => {
          reads.push(hostId);
          return ownership.promise;
        },
      );
      const { result, queryClient } = renderActions();
      try {
        await waitFor(() => expect(reads).toEqual([TEST_HOST_ID]));
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        submitDraft(result, draftId);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(createCalls()).toEqual([]);
        expect(toast.error).not.toHaveBeenCalled();
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toContain(draftId);
        expect(readStagedWorktreeIntent(key)).toEqual(intent);

        await act(() => {
          ownership.resolve({
            kind: "ok",
            host: {
              hostId: TEST_HOST_ID,
              owner: { kind: "team", id: "t1", name: "Acme" },
              kind: "machine",
              sharingGeneration: null,
              environmentId: null,
            },
          });
          return Promise.resolve();
        });
        // The 30s wait above is the proof. Drop the rest of the 90s deadline
        // without running it, then let the resolved read dispatch for real.
        vi.clearAllTimers();
        vi.useRealTimers();
        await waitFor(() => expect(createCalls()).toHaveLength(1));
        expect(createCalls()[0]?.[1]).toMatchObject({
          owner: { kind: "team", teamId: "t1" },
          chat: { worktreeIntent: intent },
        });
        await waitFor(() =>
          expect(landingMocks.navigate).toHaveBeenCalledTimes(1),
        );
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).not.toContain(draftId);
        expect(toast.error).not.toHaveBeenCalled();
      } finally {
        signIn.dispose();
        landingMocks.writePressBinding = null;
        useAuthStore.setState({ shareableTeams: [] });
        resetNegotiatedManifests();
        vi.clearAllTimers();
        vi.useRealTimers();
        queryClient.clear();
      }
    });

    it("keeps the draft when a create answer is lost, and gives it up when the 90 second look finds nothing", async () => {
      await openDesktopWindow();
      const draftId = "draft-held";
      openDraftTab(draftId);
      await flushLandingDraftProjection();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) => {
        if (method === "epic.create") return createGate.promise;
        if (method === "epic.getTaskContexts") {
          const epicId = createdEpicIdFromRequests();
          return Promise.resolve({
            tasks: { [epicId]: { status: "confirmed-absent" } },
          });
        }
        return Promise.resolve({});
      });
      const { result, queryClient } = renderActions();
      try {
        submitDraft(result, draftId);
        await flushUntil(() => createCalls().length === 1);
        await act(() => {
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
          return Promise.resolve();
        });
        expect(toast.error).not.toHaveBeenCalled();
        expect(
          draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
            .isSubmitting,
        ).toBe(true);
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toContain(draftId);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
        });
        await flushUntil(() => vi.mocked(toast.error).mock.calls.length > 0);
        expect(toast.error).toHaveBeenCalledWith("Couldn't create task.");
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toContain(draftId);
        expect(
          draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
            .isSubmitting,
        ).toBe(false);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
        queryClient.clear();
      }
    });

    it("places the task when a create that never answered is found after 90 seconds", async () => {
      await openDesktopWindow();
      const draftId = "draft-found";
      openDraftTab(draftId);
      await flushLandingDraftProjection();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      landingMocks.request.mockImplementation((method) => {
        if (method === "epic.create") return new Promise(() => undefined);
        if (method === "epic.getTaskContexts") {
          const epicId = createdEpicIdFromRequests();
          return Promise.resolve({
            tasks: {
              [epicId]: { status: "found", task: { id: epicId } },
            },
          });
        }
        return Promise.resolve({});
      });
      const { result, queryClient } = renderActions();
      try {
        submitDraft(result, draftId);
        await flushUntil(() => createCalls().length === 1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
        });
        await flushUntil(() => landingMocks.navigate.mock.calls.length === 1);
        expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
        expect(toast.error).not.toHaveBeenCalled();
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).not.toContain(draftId);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
        queryClient.clear();
      }
    });

    it("places the task when the create answers during the 90 second look, and a later absence does not take it back", async () => {
      await openDesktopWindow();
      const draftId = "draft-late-look";
      openDraftTab(draftId);
      await flushLandingDraftProjection();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const createReply = deferred<unknown>();
      const lookup = deferred<unknown>();
      landingMocks.request.mockImplementation((method) => {
        if (method === "epic.create") return createReply.promise;
        if (method === "epic.getTaskContexts") return lookup.promise;
        return Promise.resolve({});
      });
      const { result, queryClient } = renderActions();
      try {
        submitDraft(result, draftId);
        await flushUntil(() => createCalls().length === 1);
        const epicId = createdEpicIdFromRequests();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
        });
        await flushUntil(
          () =>
            landingMocks.request.mock.calls.filter(
              (call) => call[0] === "epic.getTaskContexts",
            ).length === 1,
        );
        await act(() => {
          createReply.resolve({ roomInfo: null, initialTurnStarted: true });
          return Promise.resolve();
        });
        await flushUntil(() => landingMocks.navigate.mock.calls.length === 1);
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).not.toContain(draftId);
        expect(toast.error).not.toHaveBeenCalled();

        await act(() => {
          lookup.resolve({
            tasks: { [epicId]: { status: "confirmed-absent" } },
          });
          return Promise.resolve();
        });
        await pump();
        expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
        expect(toast.error).not.toHaveBeenCalled();
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).not.toContain(draftId);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
        queryClient.clear();
      }
    });

    it("keeps a later edit in the same window when the create lands", async () => {
      await openDesktopWindow();
      const draftId = "draft-later";
      openDraftTab(draftId);
      const reply = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? reply.promise : Promise.resolve({}),
      );
      const { result, queryClient } = renderActions();
      try {
        submitDraft(result, draftId);
        await waitFor(() => expect(createCalls()).toHaveLength(1));
        const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
        if (runtime === null) throw new Error("draft runtime missing");
        const later = jsonContentForPrompt("A later edit");
        act(() => {
          runtime.setSnapshot(later, null);
        });
        await act(async () => {
          reply.resolve({ roomInfo: null, initialTurnStarted: true });
          await reply.promise;
        });
        await waitFor(() => {
          expect(toast.info).toHaveBeenCalledWith(
            "Task created in the background.",
          );
        });
        expect(runtime.store.getState().content).toEqual(later);
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toEqual([draftId]);
        expect(useTabsStore.getState().activeItemId).toBe(
          tabItemId({ kind: "draft", id: draftId }),
        );
        expect(landingMocks.navigate).not.toHaveBeenCalled();
      } finally {
        queryClient.clear();
      }
    });

    it("sends once when Send is pressed again while that create is still unanswered", async () => {
      await openDesktopWindow();
      const draftId = "draft-second-press";
      openDraftTab(draftId);
      const reply = deferred<{
        roomInfo: null;
        initialTurnStarted: boolean;
      }>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? reply.promise : Promise.resolve({}),
      );
      const { result, queryClient } = renderActions();
      const secondSettled = vi.fn();
      try {
        submitDraft(result, draftId);
        await waitFor(() => expect(createCalls()).toHaveLength(1));
        const epicId = createdEpicIdFromRequests();
        const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
        if (runtime === null) throw new Error("draft runtime missing");
        expect(runtime.store.getState().isSubmitting).toBe(true);
        expect(result.current.isPending).toBe(true);
        const handoffsForCreate = (): number =>
          Object.values(useInitialChatHandoffStore.getState().handoffs).filter(
            (handoff) => handoff.epicId === epicId,
          ).length;
        expect(handoffsForCreate()).toBe(1);

        act(() => {
          result.current.submit({
            draftId,
            editor: editorHandleForPrompt(SUBMITTED_PROMPT),
            slashCatalog: null,
            owner: null,
            settled: secondSettled,
            toolbar: defaultToolbar(),
          });
        });
        await act(async () => {
          await Promise.resolve();
        });
        expect(createCalls()).toHaveLength(1);
        expect(handoffsForCreate()).toBe(1);
        expect(secondSettled).toHaveBeenCalledTimes(1);
        expect(secondSettled).toHaveBeenCalledWith(false);
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        expect(runtime.store.getState().isSubmitting).toBe(true);

        await act(async () => {
          reply.resolve({ roomInfo: null, initialTurnStarted: true });
          await reply.promise;
        });
        await waitFor(() => {
          expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
          expect(runtime.store.getState().isSubmitting).toBe(false);
          expect(result.current.isPending).toBe(false);
        });
        expect(createCalls()).toHaveLength(1);
        expect(handoffsForCreate()).toBe(1);
      } finally {
        reply.resolve({ roomInfo: null, initialTurnStarted: true });
        queryClient.clear();
      }
    });

    describe("the early agent of a Send that cannot save its message", () => {
      beforeEach(() => {
        installPrestartHost();
      });

      afterEach(() => {
        closeAllNewChatPrestarts();
        removePrestartHost();
      });

      it("is closed when the message cannot be saved", async () => {
        await openDesktopWindow();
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
          expect(
            useLandingDraftStore.getState().drafts.map(({ id }) => id),
          ).toContain("draft-unsaved");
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
          bindAccountPreferences(null);
          stopAccountPreferenceEdge();
          stopAccountInstallWatch();
          queryClient.clear();
        }
      },
    );
  });
});
