import { createJSONStorage } from "zustand/middleware";
import { createDesktopRecordMapStorage } from "@/lib/persist/desktop-record-map-storage";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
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

import * as heldLandingSends from "@/lib/epics/held-landing-sends";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  finishLandingFixture,
  openBoundLandingWindow,
  type BoundLandingWindow,
} from "./bound-landing-window.fixture";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import {
  useLandingComposerActions,
  type LandingComposerActions,
  type LandingStagedSandboxResult,
} from "@/components/home/hooks/use-landing-composer-actions";
import {
  selectInitialChatHandoff,
  stopOpening,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { taskReservationsSnapshot } from "@/stores/home/pending-task";
import {
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useTabsStore } from "@/stores/tabs/store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import { tabItemId } from "@/stores/tabs/layout";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  readStagedWorktreeIntent,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { QueryClient } from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { installedAccountPreferences } from "@/lib/persist/preference-storage";
import { z } from "zod";
import { worktreeIntentStagingKey } from "@/lib/persist";
import {
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "@/lib/persist/undelivered-sends-port";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import { createRealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";

describe("useLandingComposerActions", () => {
  setupLandingComposerActions();

  describe("a window-owned desktop Send", () => {
    let testSignal: AbortSignal;
    beforeEach(({ signal }) => {
      testSignal = signal;
    });
    let currentWindow: BoundLandingWindow | null = null;

    async function openDesktopWindow(
      accountId: string,
      directory: string | null,
    ) {
      landingMocks.imagePartition = "w1";
      const bound = await openBoundLandingWindow(testSignal, {
        accountId,
        windowId: "w1",
        directory,
        bindSends: true,
      });
      currentWindow = bound;
      return bound;
    }

    afterEach(async () => {
      if (vi.isFakeTimers()) vi.useRealTimers();
      const bound = currentWindow;
      currentWindow = null;
      await bound?.close(false);
    });

    function openDraftTab(draftId: string): void {
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, jsonContentForPrompt(SUBMITTED_PROMPT), null);
      activateDraftTab(draftId);
    }

    function activateDraftTab(draftId: string): void {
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

    /** The press of Send: reserves the task and saves its first message. */
    function pressTask(
      result: { readonly current: LandingComposerActions },
      draftId: string,
    ): { readonly epicId: string } {
      const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
      if (runtime === null) throw new Error("expected the draft's runtime");
      act(() => {
        expect(
          result.current.beginTask({
            runtime,
            content: jsonContentForPrompt(SUBMITTED_PROMPT),
            hostId: TEST_HOST_ID,
            toolbar: defaultToolbar(),
            slashCatalog: null,
          }),
        ).toBe(true);
      });
      const reservation = taskReservationsSnapshot().get(draftId);
      if (reservation === undefined) throw new Error("expected a reservation");
      return { epicId: reservation.epicId };
    }

    function handoffOf(epicId: string) {
      return selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
        hostId: TEST_HOST_ID,
        userId: useAuthStore.getState().profile?.userId ?? null,
        epicId,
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

    async function drainMutations(client: QueryClient): Promise<void> {
      if (client.isMutating() === 0) return;
      const drained = Promise.withResolvers<void>();
      const stop = client.getMutationCache().subscribe(() => {
        if (client.isMutating() === 0) drained.resolve();
      });
      try {
        await drained.promise;
      } finally {
        stop();
      }
    }

    function watchAttempt(
      draftId: string,
      client: QueryClient,
      release: () => void,
    ) {
      const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
      if (runtime === null) throw new Error("expected the live draft");
      const finished = deferred<void>();
      const bound = currentWindow;
      if (bound === null) throw new Error("missing bound window");
      const decisions: Promise<string>[] = [];
      const decide = heldLandingSends.decideAtDeadline;
      const observer = vi
        .spyOn(heldLandingSends, "decideAtDeadline")
        .mockImplementation((target, deps, readyBy) => {
          const work = decide(target, deps, readyBy);
          decisions.push(work);
          return work;
        });
      const decision = async (): Promise<string> => {
        const work = decisions.at(0);
        if (work === undefined || decisions.length !== 1)
          throw new Error("expected one deadline decision");
        return untilAborted(work, testSignal);
      };
      const unsubscribe = runtime.store.subscribe((state, previous) => {
        if (previous.isSubmitting && !state.isSubmitting) finished.resolve();
      });
      const signal = testSignal;
      let closing: Promise<void> | null = null;
      const stop = (): Promise<void> => {
        closing ??= Promise.resolve().then(() =>
          finishLandingFixture(
            () => signal.removeEventListener("abort", release),
            release,
            () => {
              vi.useRealTimers();
            },
            () => untilAborted(drainMutations(client), signal),
            async () => {
              const results = await untilAborted(
                Promise.allSettled(decisions),
                signal,
              );
              for (const result of results)
                if (result.status === "rejected") throw result.reason;
              if (runtime.store.getState().isSubmitting || signal.aborted)
                throw new Error("Desktop Send deadline drain incomplete");
            },
            unsubscribe,
            () => {
              observer.mockRestore();
            },
            () => client.clear(),
          ),
        );
        return closing;
      };
      bound.beforeClose(stop);
      signal.addEventListener("abort", release, { once: true });
      signal.throwIfAborted();
      return { decision, finished, stop };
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
      await openDesktopWindow("user-landing", null);
      const draftId = "draft-unsaved";
      openDraftTab(draftId);
      const { key, intent } = stageLandingPick(draftId, "kept-on-refusal");
      installDesktopUndeliveredSends({
        call: () => ({ kind: "unavailable", reason: "file unreadable" }),
        onChange: () => ({ dispose: () => undefined }),
      });
      const { result, queryClient } = renderActions();
      const refused = deferred<void>();
      vi.mocked(toast.error).mockImplementationOnce(() => {
        refused.resolve();
        return 0;
      });
      try {
        submitDraft(result, draftId);
        await untilAborted(refused.promise, testSignal);
        expect(toast.error).toHaveBeenCalledWith(
          "Couldn't create task.",
          expect.objectContaining({
            description: "Your message couldn't be saved. Try again.",
          }),
        );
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
      const signIn = await createRealSignInBinding();
      onTestFinished(() => signIn.dispose());
      await openDesktopWindow("user-a", null);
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
      const answerOwner = (): void => {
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
      };
      const reads: string[] = [];
      const ownerRead = deferred<void>();
      landingMocks.writePressBinding = signIn.binding;
      vi.spyOn(signIn.auth, "readHostOwnership").mockImplementation(
        (hostId) => {
          reads.push(hostId);
          ownerRead.resolve();
          return ownership.promise;
        },
      );
      const createStarted = deferred<void>();
      const navigated = deferred<void>();
      const answerRequest = landingMocks.request.getMockImplementation();
      if (answerRequest === undefined)
        throw new Error("the host request mock has no answer");
      landingMocks.request.mockImplementation((method, payload) => {
        if (method === "epic.create") createStarted.resolve();
        return answerRequest(method, payload);
      });
      landingMocks.navigate.mockImplementation(() => navigated.resolve());
      const { result, queryClient } = renderActions();
      try {
        await untilAborted(ownerRead.promise, testSignal);
        expect(reads).toEqual([TEST_HOST_ID]);
        await flushLandingDraftProjection();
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
          answerOwner();
          return Promise.resolve();
        });
        vi.useRealTimers();
        await untilAborted(createStarted.promise, testSignal);
        expect(createCalls()).toHaveLength(1);
        expect(createCalls()[0]?.[1]).toMatchObject({
          owner: { kind: "team", teamId: "t1" },
          chat: { worktreeIntent: intent },
        });
        await untilAborted(navigated.promise, testSignal);
        expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).not.toContain(draftId);
        expect(toast.error).not.toHaveBeenCalled();
      } finally {
        answerOwner();
        landingMocks.writePressBinding = null;
        useAuthStore.setState({ shareableTeams: [] });
        resetNegotiatedManifests();
        if (vi.isFakeTimers()) vi.useRealTimers();
        await drainMutations(queryClient);
        queryClient.clear();
      }
    });

    // This file imports the store before the window binds its desktop bridge.
    // Use main for both the opening write and its synchronous read-back.
    async function bindDesktopHandoffs() {
      const sends = await UndeliveredSendsTestMain.startDefault();
      const { persist } = useInitialChatHandoffStore;
      const previous = persist.getOptions();
      onTestFinished(async () => {
        persist.setOptions(previous);
        resetUndeliveredSendsForTests();
        await sends.remove();
      });
      installDesktopUndeliveredSends(sends.bridgeFor("w1"));
      persist.setOptions({
        storage: createJSONStorage(() =>
          createDesktopRecordMapStorage(
            "handoffs",
            () => [],
            () => true,
          ),
        ),
      });
      await persist.rehydrate();
    }

    it("keeps the opening Stop when a desktop create reaches its deadline without an answer", async () => {
      await openDesktopWindow("user-landing", null);
      await bindDesktopHandoffs();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      onTestFinished(resetNegotiatedManifests);
      const draftId = "deadline-stop";
      openDraftTab(draftId);
      await flushLandingDraftProjection();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const reply = deferred<unknown>();
      const started = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method !== "epic.create") return Promise.resolve({});
        started.resolve();
        return reply.promise;
      });
      const { result, queryClient } = renderActions();
      const { finished, stop } = watchAttempt(draftId, queryClient, () =>
        reply.resolve({ roomInfo: null }),
      );
      try {
        const { epicId } = pressTask(result, draftId);
        submitDraft(result, draftId);
        await untilAborted(
          Promise.race([started.promise, finished.promise]),
          testSignal,
        );
        expect(createCalls()).toHaveLength(1);
        const reservation = taskReservationsSnapshot().get(draftId);
        if (!reservation?.userId) throw new Error("Expected the reserved task");
        const held = stopOpening({
          ...reservation,
          userId: reservation.userId,
        });
        onTestFinished(() => held.finish(false));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
        });
        await untilAborted(finished.promise, testSignal);
        expect(toast.error).not.toHaveBeenCalled();
        expect(
          draftRuntimeRegistry
            .getOrHydrate(draftId)
            ?.pendingTask.view.getState(),
        ).toMatchObject({
          failed: true,
          deliveryError: "Couldn’t confirm task creation. Retry to check.",
        });
        expect(handoffOf(epicId)?.opening?.committed).toBe(false);
        expect(taskReservationsSnapshot().has(draftId)).toBe(false);
        expect(
          useInitialChatHandoffStore
            .getState()
            .openingStops.map((entry) => entry.stop.id),
        ).toEqual([held.id]);
        expect(createCalls()).toHaveLength(1);
        expect(
          landingMocks.request.mock.calls.some(
            ([method]) => method === "epic.getTaskContexts",
          ),
        ).toBe(false);
      } finally {
        await stop();
      }
    });

    it.each([
      { entry: "a submit alone", pressed: false },
      {
        entry: "a press that reserved the task, then the submit",
        pressed: true,
      },
    ])(
      "keeps the draft when a create answer is lost, and gives it up when the 90 second look finds nothing, from $entry",
      async ({ pressed }) => {
        await openDesktopWindow("user-landing", null);
        const draftId = "draft-held";
        openDraftTab(draftId);
        await flushLandingDraftProjection();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        vi.mocked(toast).mockClear();
        const createGate = deferred<unknown>();
        const createStarted = deferred<void>();
        landingMocks.request.mockImplementation((method) => {
          if (method === "epic.create") {
            createStarted.resolve();
            return createGate.promise;
          }
          if (method === "epic.getTaskContexts") {
            const epicId = createdEpicIdFromRequests();
            return Promise.resolve({
              tasks: { [epicId]: { status: "confirmed-absent" } },
            });
          }
          return Promise.resolve({});
        });
        const { result, queryClient } = renderActions();
        const { decision, finished, stop } = watchAttempt(
          draftId,
          queryClient,
          () => {
            createGate.resolve({ roomInfo: null });
          },
        );
        try {
          const task = pressed ? pressTask(result, draftId) : null;
          submitDraft(result, draftId);
          await untilAborted(
            Promise.race([createStarted.promise, finished.promise]),
            testSignal,
          );
          if (task !== null) {
            // The Send went out under the ids the press reserved, record saved.
            expect(createdEpicIdFromRequests()).toBe(task.epicId);
            expect(handoffOf(task.epicId)).not.toBeNull();
          }
          expect(createCalls()).toHaveLength(1);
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
          expect(vi.mocked(toast)).not.toHaveBeenCalled();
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
          await untilAborted(finished.promise, testSignal);
          expect(await decision()).toBe("deadline-absent");
          expect(toast.error).toHaveBeenCalledTimes(1);
          expect(toast.error).toHaveBeenCalledWith("Couldn't create task.");
          expect(vi.mocked(toast)).not.toHaveBeenCalled();
          expect(landingMocks.navigate).not.toHaveBeenCalled();
          expect(
            useLandingDraftStore.getState().drafts.map(({ id }) => id),
          ).toContain(draftId);
          expect(
            draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
              .isSubmitting,
          ).toBe(false);
          // The create made nothing: its record is withdrawn, and the draft
          // keeps what was typed.
          if (task !== null) expect(handoffOf(task.epicId)).toBeNull();
          expect(
            useLandingDraftStore
              .getState()
              .drafts.find((draft) => draft.id === draftId)?.content,
          ).toEqual(jsonContentForPrompt(SUBMITTED_PROMPT));
        } finally {
          await stop();
        }
      },
    );

    it("places the task when a create that never answered is found after 90 seconds", async () => {
      const signal = testSignal;
      let phase = "bind-window";
      let receipt = false;
      let ack = false;
      let lookedUp = false;
      onTestFinished(() => {
        if (phase !== "done" || signal.aborted)
          throw new Error(
            `Desktop Send stopped at ${phase}, lookup=${lookedUp}, receipt=${receipt}, ack=${ack}`,
          );
      });
      const bound = await openDesktopWindow("user-landing", null);
      const observeWork = async (label: string, work: () => Promise<void>) => {
        phase = label;
        signal.throwIfAborted();
        const operation = work();
        bound.track(operation);
        await untilAborted(operation, signal);
      };
      const draftId = "draft-found";
      openDraftTab(draftId);
      useLandingDraftStore.getState().setDraftIntro(draftId, {
        kind: "task",
        badgeColor: null,
        openedAt: 7,
        accountId: "user-landing",
        hostId: TEST_HOST_ID,
      });
      useHostLocalTasksStore.setState(
        useHostLocalTasksStore.getInitialState(),
        true,
      );
      await observeWork("initial-projection", flushLandingDraftProjection);
      expect(bound.desktop.draftIds("w1")).toContain(draftId);
      expect(bound.desktop.store.retiredState(draftId)).toBe("live");
      phase = "start-driver";
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const acknowledged = deferred<void>();
      const call = bound.sends.call.bind(bound.sends);
      let receiptRevision: number | null = null;
      const observe = vi
        .spyOn(bound.sends, "call")
        .mockImplementation((request) => {
          const answer = call(request);
          if (
            request.kind === "retire-draft" &&
            request.draftId === draftId &&
            answer.kind === "draft-retired"
          ) {
            receipt = true;
            receiptRevision = answer.view.deliveryRevision;
          }
          if (
            request.kind === "ack" &&
            request.takenDraftIds === undefined &&
            request.revision === receiptRevision &&
            answer.kind === "acknowledged"
          ) {
            ack = true;
            acknowledged.resolve();
          }
          return answer;
        });
      const stopDeliveries = heldLandingSends.startHeldLandingSends({
        clientFor: () => null,
        deleteClientFor: () => null,
      });
      bound.beforeClose(() => {
        observe.mockRestore();
      });
      bound.beforeClose(stopDeliveries);
      const createReply = deferred<unknown>();
      const createStarted = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method === "epic.create") {
          createStarted.resolve();
          return createReply.promise;
        }
        if (method === "epic.getTaskContexts") {
          lookedUp = true;
          const epicId = createdEpicIdFromRequests();
          return Promise.resolve({
            tasks: {
              [epicId]: { status: "found", task: { id: epicId } },
            },
          });
        }
        return Promise.resolve({});
      });
      const syncingAtPlacement: unknown[] = [];
      landingMocks.navigate.mockImplementation(() => {
        syncingAtPlacement.push(
          useHostLocalTasksStore
            .getState()
            .syncingTasks.get(createdEpicIdFromRequests()),
        );
      });
      useFirstTaskGuideStore.getState().activate();
      onTestFinished(() =>
        useFirstTaskGuideStore.setState(
          useFirstTaskGuideStore.getInitialState(),
          true,
        ),
      );
      const { result, queryClient } = renderActions();
      const { decision, finished, stop } = watchAttempt(
        draftId,
        queryClient,
        () => {
          createReply.resolve({ roomInfo: null, initialTurnStarted: true });
        },
      );
      try {
        phase = "create-start";
        act(() => {
          result.current.submit({
            draftId,
            editor: editorHandleForPrompt(SUBMITTED_PROMPT),
            slashCatalog: null,
            owner: { teamId: "team-acme", slug: "acme" },
            settled: null,
            toolbar: defaultToolbar(),
          });
        });
        await untilAborted(
          Promise.race([createStarted.promise, finished.promise]),
          testSignal,
        );
        expect(createCalls()).toHaveLength(1);
        expect(createCalls()[0]?.[1]).toMatchObject({
          owner: { kind: "team", teamId: "team-acme" },
        });
        expect(landingMocks.ambientRequests).toContainEqual({
          hostId: TEST_HOST_ID,
          method: "epic.create",
        });
        const epicId = createdEpicIdFromRequests();
        await observeWork("before-deadline", async () => {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(
              HELD_LANDING_SEND_DEADLINE_MS - 1,
            );
          });
        });
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        expect(
          landingMocks.request.mock.calls.filter(
            ([method]) => method === "epic.getTaskContexts",
          ),
        ).toHaveLength(0);
        await observeWork("deadline", async () => {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(1);
          });
        });
        phase = "runtime-finish";
        await untilAborted(finished.promise, signal);
        phase = "decision";
        expect(await decision()).toBe("landed");
        phase = "confirmed-receipt";
        expect(receipt).toBe(true);
        phase = "ack";
        await untilAborted(acknowledged.promise, signal);
        phase = "placement";
        expect(useTabsStore.getState().stripOrder).toEqual([
          expect.objectContaining({ kind: "epic" }),
        ]);
        expect(
          landingMocks.request.mock.calls.filter(
            ([method]) => method === "epic.getTaskContexts",
          ),
        ).toEqual([["epic.getTaskContexts", { taskIds: [epicId] }]]);
        expect(landingMocks.ambientRequests).toContainEqual({
          hostId: TEST_HOST_ID,
          method: "epic.getTaskContexts",
        });
        expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
        const expectedTask: unknown = expect.objectContaining({
          hostId: TEST_HOST_ID,
          teamId: "team-acme",
        });
        expect(syncingAtPlacement).toEqual([expectedTask]);
        expect(toast.error).not.toHaveBeenCalled();
        // A task the lookup confirmed completes the first-task guide.
        expect(useFirstTaskGuideStore.getState().status).toBe("finished");
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).not.toContain(draftId);
        expect(bound.desktop.store.retiredState(draftId)).toBe("retired");
        expect(bound.desktop.draftIds("w1")).not.toContain(draftId);
        phase = "drain";
      } finally {
        await finishLandingFixture(
          () => stop(),
          () =>
            useHostLocalTasksStore.setState(
              useHostLocalTasksStore.getInitialState(),
              true,
            ),
        );
      }
      phase = "done";
    });

    it("places the task when the create answers during the 90 second look, and a later absence does not take it back", async () => {
      const bound = await openDesktopWindow("user-landing", null);
      const draftId = "draft-late-look";
      openDraftTab(draftId);
      await flushLandingDraftProjection();
      expect(bound.desktop.draftIds("w1")).toContain(draftId);
      expect(bound.desktop.store.retiredState(draftId)).toBe("live");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const createReply = deferred<unknown>();
      const lookup = deferred<unknown>();
      const lookupStarted = deferred<void>();
      const createStarted = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method === "epic.create") {
          createStarted.resolve();
          return createReply.promise;
        }
        if (method === "epic.getTaskContexts") {
          lookupStarted.resolve();
          return lookup.promise;
        }
        return Promise.resolve({});
      });
      const { result, queryClient } = renderActions();
      const { decision, finished, stop } = watchAttempt(
        draftId,
        queryClient,
        () => {
          createReply.resolve({ roomInfo: null, initialTurnStarted: true });
          lookup.resolve({ tasks: {} });
        },
      );
      try {
        submitDraft(result, draftId);
        await untilAborted(
          Promise.race([createStarted.promise, finished.promise]),
          testSignal,
        );
        expect(createCalls()).toHaveLength(1);
        const epicId = createdEpicIdFromRequests();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
        });
        await untilAborted(lookupStarted.promise, testSignal);
        expect(
          landingMocks.request.mock.calls.filter(
            ([method]) => method === "epic.getTaskContexts",
          ),
        ).toEqual([["epic.getTaskContexts", { taskIds: [epicId] }]]);
        expect(landingMocks.ambientRequests).toContainEqual({
          hostId: TEST_HOST_ID,
          method: "epic.getTaskContexts",
        });
        await act(() => {
          createReply.resolve({ roomInfo: null, initialTurnStarted: true });
          return Promise.resolve();
        });
        await untilAborted(finished.promise, testSignal);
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
        expect(await decision()).toBe("deadline-absent");
        expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
        expect(toast.error).not.toHaveBeenCalled();
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).not.toContain(draftId);
        expect(bound.desktop.store.retiredState(draftId)).toBe("retired");
        expect(bound.desktop.draftIds("w1")).not.toContain(draftId);
      } finally {
        await stop();
      }
    });

    it.for([
      {
        label: "ordinary with a durable late edit",
        marked: false,
        edit: "changed",
      },
      {
        label: "device-only with a durable late edit",
        marked: true,
        edit: "changed",
      },
      {
        label: "device-only edited and reverted",
        marked: true,
        edit: "reverted",
      },
      { label: "unchanged device-only", marked: true, edit: "none" },
      {
        label: "allocated device-only with an unflushed late edit",
        marked: true,
        edit: "pending",
      },
    ] as const)(
      "keeps the exact authored revision of the $label draft across Send and restart",
      async ({ marked, edit }, { signal }) => {
        let phase = "bind-window";
        onTestFinished(() => {
          if (phase !== "done" || signal.aborted)
            throw new Error(`Draft restart stopped at ${phase}`);
        });
        const bound = await openDesktopWindow("user-landing", null);
        const { desktop } = bound;
        const run = async (label: string, work: () => Promise<void>) => {
          phase = label;
          signal.throwIfAborted();
          const operation = work();
          bound.track(operation);
          await untilAborted(operation, signal);
        };
        const pendingEdit = edit === "pending";
        const draftId = pendingEdit
          ? useLandingDraftStore.getState().createDraft(null)
          : "draft-late-dictation";
        const initial = jsonContentForPrompt(SUBMITTED_PROMPT);
        const intro = {
          kind: "task" as const,
          badgeColor: null,
          openedAt: 7,
          accountId: "user-landing",
          hostId: TEST_HOST_ID,
        };
        if (pendingEdit) activateDraftTab(draftId);
        else openDraftTab(draftId);
        act(() => {
          if (marked) {
            useLandingDraftStore.getState().setDraftIntro(draftId, intro);
          }
          useLandingDraftStore
            .getState()
            .setDraftContent(draftId, initial, null);
        });
        await run("initial-projection", flushLandingDraftProjection);

        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const runtime = draftRuntimeRegistry.attach(draftId);
        if (runtime === null) {
          queryClient.clear();
          throw new Error("expected the draft runtime");
        }
        const editorRef: { current: ComposerPromptEditorHandle | null } = {
          current: null,
        };
        const ready = deferred<void>();
        const reply = deferred<unknown>();
        const runtimeIdle = deferred<void>();
        let sawSubmission = false;
        const stopRuntime = runtime.store.subscribe((state) => {
          if (state.isSubmitting) sawSubmission = true;
          else if (sawSubmission) runtimeIdle.resolve();
        });
        let unmountEditor = (): void => undefined;
        let unmountActions = (): void => undefined;
        const releaseReply = (): void => {
          reply.resolve({
            roomInfo: null,
            refusal: {
              kind: "local-store-unavailable",
              message: "Unable to create epic.",
              remedy: "Retry.",
            },
          });
        };
        let closing: Promise<void> | null = null;
        const release = (): Promise<void> => {
          closing ??= Promise.resolve().then(() =>
            finishLandingFixture(
              () => signal.removeEventListener("abort", releaseReply),
              releaseReply,
              () => {
                if (vi.isFakeTimers()) vi.useRealTimers();
              },
              () => untilAborted(drainMutations(queryClient), signal),
              async () => {
                if (sawSubmission)
                  await untilAborted(runtimeIdle.promise, signal);
              },
              stopRuntime,
              unmountEditor,
              unmountActions,
              () => draftRuntimeRegistry.detachRuntime(runtime),
              () => queryClient.clear(),
            ),
          );
          return closing;
        };
        bound.beforeClose(release);
        signal.addEventListener("abort", releaseReply, { once: true });
        try {
          signal.throwIfAborted();
          phase = "editor";
          const pickerStore = createComposerPickerStore();
          const editor = (disabled: boolean) => (
            <ComposerPromptEditor
              ref={(handle) => {
                editorRef.current = handle;
              }}
              initialContent={initial}
              initialSelection={null}
              pickerStore={pickerStore}
              placeholder="test"
              editorClassName={undefined}
              stabilizeImageAttachmentCaret={false}
              isActive
              disabled={disabled}
              slashProviderId={null}
              hasPastedImageBytes={null}
              ingestPastedComposerImages={null}
              onDocumentChange={(content, selection) =>
                runtime.setSnapshot(content, selection)
              }
              onSelectionChange={(selection, changed) => {
                if (!changed) runtime.setSelection(selection);
              }}
              onSubmit={() => undefined}
              onPaste={() => undefined}
              onDragOver={() => undefined}
              onDrop={() => undefined}
              onKeyDown={undefined}
              onFocus={() => undefined}
              onBlur={() => undefined}
              onEditorReady={() => ready.resolve()}
            />
          );
          const view = render(editor(false), {
            wrapper: queryClientWrapper(queryClient),
          });
          unmountEditor = view.unmount;
          const actions = renderHook(
            () => useLandingComposerActions(useTestPlacementTarget()),
            { wrapper: queryClientWrapper(queryClient) },
          );
          unmountActions = actions.unmount;
          const createStarted = deferred<void>();
          landingMocks.request.mockImplementation((method) => {
            if (method !== "epic.create") return Promise.resolve({});
            createStarted.resolve();
            return reply.promise;
          });
          await untilAborted(ready.promise, signal);
          const handle = editorRef.current;
          if (handle === null) throw new Error("expected the real editor");
          expect(handle.isReady()).toBe(true);
          const incarnation = handle.getEditorIncarnation();
          if (incarnation === null)
            throw new Error("expected the live editor incarnation");
          const editorElement = view.getByTestId("composer-editor");
          expect(view.container.contains(editorElement)).toBe(true);
          expect(editorElement.isConnected).toBe(true);
          expect(editorElement.getAttribute("contenteditable")).toBe("true");
          phase = "create";
          act(() => {
            actions.result.current.submit({
              draftId,
              editor: handle,
              slashCatalog: null,
              owner: null,
              settled: null,
              toolbar: defaultToolbar(),
            });
          });
          await untilAborted(
            Promise.race([createStarted.promise, runtimeIdle.promise]),
            signal,
          );
          expect(createCalls()).toHaveLength(1);
          const submitted = desktop.windows
            .get("w1")
            .landingDrafts.find((row) => row.id === draftId);
          if (submitted === undefined)
            throw new Error("draft missing at dispatch");
          if (marked)
            expect(submitted).toMatchObject({
              content: null,
              deviceOnly: { content: initial, intro },
            });
          else expect(submitted.content).toEqual(initial);
          if (pendingEdit)
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          expect(runtime.store.getState().isSubmitting).toBe(true);
          const revision = runtime.store.getState().contentRevision;
          view.rerender(editor(true));
          const currentHandle = editorRef.current;
          if (currentHandle === null)
            throw new Error("expected the current editor");
          expect(currentHandle.isReady()).toBe(true);
          expect(currentHandle.getEditorIncarnation()).toBe(incarnation);
          expect(view.getByTestId("composer-editor")).toBe(editorElement);
          expect(view.container.contains(editorElement)).toBe(true);
          expect(editorElement.isConnected).toBe(true);
          expect(editorElement.getAttribute("contenteditable")).toBe("false");
          const applyLateEdit = async (): Promise<void> => {
            if (edit === "none") {
              expect(runtime.store.getState().contentRevision).toBe(revision);
              return;
            }
            act(() => currentHandle.insertDictatedText("late dictated edit"));
            expect(runtime.store.getState().contentRevision).toBeGreaterThan(
              revision,
            );
            if (edit !== "reverted") return;
            runtime.flush();
            await run("late-edit", flushLandingDraftProjection);
            const changedRow = desktop.windows
              .get("w1")
              .landingDrafts.find(({ id }) => id === draftId);
            expect(changedRow).toMatchObject({
              content: null,
              deviceOnly: {
                content: runtime.store.getState().content,
                intro,
              },
            });
            expect(JSON.stringify(changedRow?.deviceOnly)).toContain(
              "late dictated edit",
            );
            const editedRevision = runtime.store.getState().contentRevision;
            act(() => currentHandle.setContent(initial, null));
            expect(runtime.store.getState().contentRevision).toBeGreaterThan(
              editedRevision,
            );
          };
          await applyLateEdit();
          const edited = runtime.store.getState().content;
          const expectEditedBeforeAnswer = async (): Promise<void> => {
            if (edit === "changed" || pendingEdit)
              expect(JSON.stringify(edited)).toContain("late dictated edit");
            else expect(edited).toEqual(initial);
            if (!pendingEdit) {
              runtime.flush();
              await run("before-reply", flushLandingDraftProjection);
            }
            const beforeAnswer = desktop.windows
              .get("w1")
              .landingDrafts.find((row) => row.id === draftId);
            if (marked) {
              expect(beforeAnswer).toMatchObject({
                content: null,
                deviceOnly: { content: pendingEdit ? initial : edited, intro },
              });
            } else expect(beforeAnswer?.content).toEqual(edited);
          };
          await expectEditedBeforeAnswer();
          await run("answer", async () => {
            await act(async () => {
              reply.resolve({ roomInfo: null, initialTurnStarted: true });
              if (pendingEdit) await vi.advanceTimersByTimeAsync(0);
              await untilAborted(runtimeIdle.promise, signal);
            });
          });
          expect(sawSubmission).toBe(true);
          if (pendingEdit) vi.useRealTimers();
          phase = "editor-drain";
          await release();
          await run("after-reply", flushLandingDraftProjection);
          await run("disk", () => desktop.disk.flush());
          // A real edit advances the submitted revision even if its text is then restored.
          const retained = edit !== "none";
          const expectSavedWindow = (): void => {
            const saved =
              desktop.disk.durableWindowSnapshots()?.["w1"]?.landingDrafts;
            if (saved === undefined)
              throw new Error("saved window is unavailable");
            expect(desktop.store.retiredState(draftId)).toBe(
              retained ? "live" : "retired",
            );
            expect(saved.map((row) => row.id)).toEqual(
              retained ? [draftId] : [],
            );
            if (!retained) return;
            if (marked)
              expect(saved[0]).toMatchObject({
                content: null,
                deviceOnly: { content: edited, intro },
              });
            else expect(saved[0]?.content).toEqual(edited);
          };
          expectSavedWindow();
          phase = "close";
          await bound.close(true);
          signal.throwIfAborted();
          currentWindow = null;
          draftRuntimeRegistry.resetForTesting();
          useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
          phase = "reopen";
          const reopened = await openDesktopWindow(
            "user-landing",
            desktop.directory,
          );
          expect(reopened.desktop.draftIds("w1")).toEqual(
            retained ? [draftId] : [],
          );
          const expectRestoredDrafts = (): void => {
            const restored = useLandingDraftStore.getState().drafts;
            if (!retained) {
              expect(restored).toEqual([]);
              return;
            }
            expect(restored).toHaveLength(1);
            expect(restored[0]?.id).toBe(draftId);
            expect(restored[0]?.content).toEqual(edited);
            if (marked) expect(restored[0]?.intro).toEqual(intro);
          };
          expectRestoredDrafts();
          expect(createCalls()).toHaveLength(1);
          phase = "done";
        } finally {
          await release();
        }
      },
    );

    it("keeps a later edit in the same window when the create lands", async () => {
      await openDesktopWindow("user-landing", null);
      const draftId = "draft-later";
      openDraftTab(draftId);
      const reply = deferred<unknown>();
      const createStarted = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method !== "epic.create") return Promise.resolve({});
        createStarted.resolve();
        return reply.promise;
      });
      const backgrounded = deferred<void>();
      vi.mocked(toast.info).mockImplementationOnce(() => {
        backgrounded.resolve();
        return 0;
      });
      const { result, queryClient } = renderActions();
      try {
        submitDraft(result, draftId);
        await untilAborted(createStarted.promise, testSignal);
        expect(createCalls()).toHaveLength(1);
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
        await untilAborted(backgrounded.promise, testSignal);
        expect(toast.info).toHaveBeenCalledWith(
          "Task created in the background.",
        );
        expect(runtime.store.getState().content).toEqual(later);
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toEqual([draftId]);
        expect(useTabsStore.getState().activeItemId).toBe(
          tabItemId({ kind: "draft", id: draftId }),
        );
        expect(landingMocks.navigate).not.toHaveBeenCalled();
      } finally {
        reply.resolve({ roomInfo: null, initialTurnStarted: true });
        await drainMutations(queryClient);
        queryClient.clear();
      }
    });

    it("sends once when Send is pressed again while that create is still unanswered", async () => {
      await openDesktopWindow("user-landing", null);
      const draftId = "draft-second-press";
      openDraftTab(draftId);
      const reply = deferred<{
        roomInfo: null;
        initialTurnStarted: boolean;
      }>();
      const createStarted = deferred<void>();
      landingMocks.request.mockImplementation((method) => {
        if (method !== "epic.create") return Promise.resolve({});
        createStarted.resolve();
        return reply.promise;
      });
      const navigated = deferred<void>();
      landingMocks.navigate.mockImplementation(() => navigated.resolve());
      const { result, queryClient } = renderActions();
      const secondSettled = vi.fn();
      try {
        submitDraft(result, draftId);
        await untilAborted(createStarted.promise, testSignal);
        // The hook's pending state reaches it on the query client's notify
        // flush, which nothing here can await.
        await waitFor(() => expect(result.current.isPending).toBe(true));
        expect(createCalls()).toHaveLength(1);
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
        const runtimeIdle = deferred<void>();
        onTestFinished(
          runtime.store.subscribe((state) => {
            if (!state.isSubmitting) runtimeIdle.resolve();
          }),
        );

        await act(async () => {
          reply.resolve({ roomInfo: null, initialTurnStarted: true });
          await reply.promise;
        });
        await untilAborted(navigated.promise, testSignal);
        await untilAborted(runtimeIdle.promise, testSignal);
        await act(() => drainMutations(queryClient));
        expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
        expect(runtime.store.getState().isSubmitting).toBe(false);
        expect(result.current.isPending).toBe(false);
        expect(createCalls()).toHaveLength(1);
        expect(handoffsForCreate()).toBe(1);
      } finally {
        reply.resolve({ roomInfo: null, initialTurnStarted: true });
        await drainMutations(queryClient);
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
        await openDesktopWindow("user-landing", null);
        openDraftTab("draft-unsaved");
        const { harness, session } = openPrestartedStream("draft-unsaved");
        installDesktopUndeliveredSends({
          call: () => ({ kind: "unavailable", reason: "file unreadable" }),
          onChange: () => ({ dispose: () => undefined }),
        });
        const sessionClosed = deferred<void>();
        const closeSession = session.close.bind(session);
        const closeSpy = vi.spyOn(session, "close").mockImplementation(() => {
          closeSession();
          sessionClosed.resolve();
        });
        onTestFinished(() => closeSpy.mockRestore());
        try {
          harness.send(null);
          await untilAborted(sessionClosed.promise, testSignal);
          expect(session.closed).toBe(true);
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

    it("creates nothing and keeps the draft and its unconsumed pick when a sandbox task's Send carries no desktop handoff", async () => {
      const { desktop } = await openDesktopWindow("user-landing", null);
      const draftId = "sandbox-task";
      openDraftTab(draftId);
      await flushLandingDraftProjection();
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
      expect(desktop.draftIds("w1")).toEqual([draftId]);
      const { result } = renderActions();
      const hand = vi.fn(() => ({
        sendId: "send-1",
        isCurrent: () => true,
        confirm: () => undefined,
        giveBack: () => null,
      }));
      let placement: LandingStagedSandboxResult = null;
      // A desktop window retires its draft only through the handoff main
      // proves. Without one, the Send must not fall back to the browser path.
      act(() => {
        placement = result.current.startTaskOnStagedSandbox({
          draftId,
          owner: null,
          text: SUBMITTED_PROMPT,
          hand,
        });
      });
      expect(placement).toBeNull();
      expect(hand).not.toHaveBeenCalled();
      expect(createCalls()).toEqual([]);
      await flushLandingDraftProjection();
      expect(desktop.draftIds("w1")).toEqual([draftId]);
      expect(desktop.store.retiredState(draftId)).toBe("live");
      await desktop.service.flush();
      expect(await readFile(path, "utf8")).toContain(slot);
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
        const {
          desktop,
          preferences: preferenceMain,
          preferenceBridge: preferences,
        } = await openDesktopWindow(accountId, null);
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const createReply = deferred<unknown>();
        let stopDraftWatch = (): void => undefined;
        let stopRecordWatch = (): void => undefined;
        const heldNotices: Array<() => void> = [];
        let restoreReceive = (): void => undefined;
        try {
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
          await untilAborted(createDispatched.promise, testSignal);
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
              await untilAborted(newerRecordObserved.promise, testSignal);
              expect(sawNewerRecord).toBe(true);
            } else {
              expect(sawNewerRecord).toBe(false);
            }
          }

          await act(async () => {
            createReply.resolve({ roomInfo: null, initialTurnStarted: true });
            await untilAborted(removedByDelivery.promise, testSignal);
          });
          expect(desktop.draftIds("w1")).not.toContain(draftId);
          expect((await savedIntentBySlot())[slot]).toEqual(
            siblingChange === "none" ? undefined : newerIntent,
          );
          restoreReceive();
          for (const deliver of heldNotices.splice(0)) deliver();
          if (siblingChange === "held") {
            await untilAborted(newerRecordObserved.promise, testSignal);
            expect(sawNewerRecord).toBe(true);
          }
        } finally {
          createReply.resolve({ roomInfo: null, initialTurnStarted: true });
          await finishLandingFixture(
            restoreReceive,
            ...heldNotices.splice(0),
            stopDraftWatch,
            stopRecordWatch,
            () => drainMutations(queryClient),
            () => queryClient.clear(),
          );
        }
      },
    );
  });
});
