import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  birch,
  installPayers,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  host,
  HOST_ID,
  SURFACE,
  resources,
  actionTestDisposers,
  PICK,
  NEW_STAGE,
  TYPED,
  composer,
  mount,
  draftById,
  draftSettings,
  toolbar,
  claudeListing,
  publishProviders,
  bindLandingActions,
  handOffDraft,
  handOffStart,
  waitingName,
  pressSend,
  recordingGuest,
} from "./landing-composer-stage-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import * as remoteSessions from "@traycer-clients/shared/host-transport/remote/index";
import { ACCOUNT_PROBE_WAIT_MS } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import type { LandingTaskBeginArgs } from "@/components/home/hooks/use-landing-composer-actions";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { authQueryKeys } from "@/lib/query-keys";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { openBoundLandingWindow } from "@/components/home/__tests__/bound-landing-window.fixture";
import { flushLandingDraftProjection } from "@/stores/home/landing-draft-store";
import { createRealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { draftBlobUploadsInFlight } from "@/lib/drafts/draft-blob-transport";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { commitSelection } from "@/stores/composer/commit-selection";
import {
  selectLandingDraftRunSelection,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import type { WorktreeIntent } from "@traycer/protocol/host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

describe("a staged Send Again uses the press deadline", () => {
  it("settles an owner-stalled resubmit, keeps its staged work, and sends once after Retry", async ({
    signal,
  }) => {
    let sawNotSent = false;
    host.harnesses = {
      harnesses: host.harnesses.harnesses.map((harness) => ({
        ...harness,
        enabled: harness.id === "claude",
      })),
    };
    const createStarted = Promise.withResolvers<void>();
    const account = createAccountHost({
      "epic.create": () => {
        createStarted.resolve();
        return { roomInfo: null, task: null };
      },
      "epic.getTaskContexts": ({ taskIds }) => {
        return {
          tasks: Object.fromEntries(
            taskIds.map((taskId) => [
              taskId,
              { status: "confirmed-absent" as const },
            ]),
          ),
        };
      },
    });
    resources.accountHost = account;
    account.signIn("user-a");
    const signIn = await createRealSignInBinding();
    resources.signIn = signIn;
    host.writePressBinding = signIn.binding;
    host.placementHostId = account.hostId;
    host.placementClient = account.client;
    recordNegotiatedHostManifest(account.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
    });

    const ownerResult = Promise.withResolvers<HostOwnershipResult>();
    vi.spyOn(signIn.auth, "readHostOwnership").mockImplementation(
      () => ownerResult.promise,
    );

    // A desktop Send is confirmed under main's preference admission for the
    // signed-in account, so the window is bound as the app binds it.
    await openBoundLandingWindow(signal, {
      accountId: "user-a",
      windowId: "staged-send",
      directory: null,
      bindSends: true,
    });
    resources.stopHeldLandingSends = startHeldLandingSends({
      clientFor: (hostId) =>
        hostId === account.hostId ? account.client : null,
    });

    const capturedSettings: ChatRunSettings = {
      ...PICK,
      harnessId: "claude",
      model: "sonnet-5.5",
    };
    const draftId = useLandingDraftStore
      .getState()
      .createDraft(capturedSettings);
    // On the desktop a draft's pick is the account's, served by main, and the
    // draft shell hands it to the composer.
    useComposerRunSettingsStore
      .getState()
      .setLandingDraftRunSelection(draftId, {
        settings: capturedSettings,
        followsDefault: false,
      });
    const shellSettings = (): ChatRunSettings | null =>
      selectLandingDraftRunSelection(
        useComposerRunSettingsStore.getState(),
        draftId,
      )?.settings ?? null;
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, {
      from: 1,
      to: 1,
    });

    const stagingKey = {
      surface: "landing" as const,
      hostId: account.hostId,
      draftId,
    };
    const worktreePick: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(stagingKey, worktreePick);
    await flushLandingDraftProjection();

    bindLandingActions(account);

    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: account.hostId,
      sandboxId: "sandbox-awake",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    // The sandbox is already coming up, so the Send rides on that boot.
    useStagedSandboxStore.getState().report(SURFACE, { phase: "creating" });
    publishProviders([
      claudeListing({
        terminalSignedIn: false,
        signedInProfileIds: ["claude-profile"],
      }),
    ]);
    const notSent = Promise.withResolvers<void>();
    const handoffCleared = Promise.withResolvers<void>();
    const stagedSubscription = useStagedSandboxStore.subscribe((state) => {
      const staged = state.bySurface[SURFACE];
      if (staged?.failure?.kind === "not-sent") {
        sawNotSent = true;
        notSent.resolve();
      } else if (sawNotSent && staged === undefined) {
        handoffCleared.resolve();
      }
    });
    actionTestDisposers.add(stagedSubscription);

    host.installEditorDuringRender = true;
    const view = mount(draftId, shellSettings());
    act(() => {
      host.installEditor?.();
    });
    view.rerender(composer(draftId, shellSettings()));

    // No host here can take the task: the Send captures its launch for the
    // sandbox the stage brings up.
    host.placementAdmits = false;
    await userEvent.click(
      screen.getByRole("button", { name: "Submit landing" }),
    );
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        ownerId: draftId,
        sendTaken: true,
        chatLaunch: { settings: capturedSettings },
      }),
    );
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);

    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("expected the live draft runtime");
    const resubmitStarted = Promise.withResolvers<void>();
    const resubmitSettled = Promise.withResolvers<void>();
    let sawResubmit = false;
    actionTestDisposers.add(
      runtime.store.subscribe((state) => {
        if (state.isSubmitting) {
          sawResubmit = true;
          resubmitStarted.resolve();
        } else if (sawResubmit) {
          resubmitSettled.resolve();
        }
      }),
    );

    // The sandbox is up: the draft is resubmitted there, under the deadline
    // of its own Send.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        phase: "handoff",
        createdHostId: account.hostId,
        createdSandboxId: "sandbox-awake",
        handedOffSandboxId: "sandbox-awake",
      });
    });
    const initialOutcome = await Promise.race([
      resubmitStarted.promise.then(() => "submitting" as const),
      notSent.promise.then(() => "not-sent" as const),
    ]);
    if (initialOutcome === "not-sent")
      throw new Error("staged Send Again settled before its real submission");
    const ownerQueryKey = authQueryKeys.hostOwnership(
      signIn.auth,
      "user-a",
      account.hostId,
    );
    const ownerQuery = account.queryClient.getQueryCache().find({
      queryKey: ownerQueryKey,
      exact: true,
    });
    if (ownerQuery?.promise === undefined)
      throw new Error(
        "the submitted draft is still waiting for host ownership",
      );
    const ownerQueryCompletion = ownerQuery.promise;
    expect(ownerQuery.state.status).toBe("pending");
    expect(ownerQuery.state.fetchStatus).toBe("fetching");
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS + 1);
    });
    await Promise.all([notSent.promise, resubmitSettled.promise]);
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      failure: { kind: "not-sent" },
      chatLaunch: { settings: capturedSettings },
    });
    expect(runtime.store.getState().isSubmitting).toBe(false);
    resources.stopHeldLandingSends();
    resources.stopHeldLandingSends = null;
    vi.useRealTimers();
    expect(draftById(draftId)?.content).toEqual(TYPED);
    expect(shellSettings()).toEqual(capturedSettings);
    expect(readStagedWorktreeIntent(stagingKey)).toEqual(worktreePick);
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);

    ownerResult.resolve({
      kind: "ok",
      host: {
        hostId: account.hostId,
        owner: { kind: "user", id: "user-a" },
        kind: "personal",
        sharingGeneration: null,
        environmentId: null,
      },
    });
    await ownerQueryCompletion;
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await createStarted.promise;
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([{ method: "epic.create", account: "user-a" }]);
    await handoffCleared.promise;
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });
});

describe("a real composer Send deadline during by-hash image preparation", () => {
  it("keeps a Send whose image bytes outlast its deadline, and creates once they arrive", async ({
    signal,
  }) => {
    host.harnesses = {
      harnesses: host.harnesses.harnesses.map((harness) => ({
        ...harness,
        enabled: harness.id === "claude",
      })),
    };
    let uploads = 0;
    const uploaded = Promise.withResolvers<void>();
    const created = Promise.withResolvers<void>();
    const account = createAccountHost({
      "drafts.putBlob": () => {
        uploads += 1;
        if (uploads === 3) uploaded.resolve();
        return { ok: true };
      },
      "epic.create": () => {
        created.resolve();
        return { roomInfo: null, task: null };
      },
      "epic.getTaskContexts": ({ taskIds }) => ({
        tasks: Object.fromEntries(
          taskIds.map((taskId) => [
            taskId,
            { status: "confirmed-absent" as const },
          ]),
        ),
      }),
    });
    resources.accountHost = account;
    account.signIn("user-a");
    const signIn = await createRealSignInBinding();
    resources.signIn = signIn;
    host.writePressBinding = signIn.binding;
    host.placementHostId = account.hostId;
    host.placementClient = account.client;
    vi.spyOn(signIn.auth, "readHostOwnership").mockResolvedValue({
      kind: "ok",
      host: {
        hostId: account.hostId,
        owner: { kind: "user", id: "user-a" },
        kind: "personal",
        sharingGeneration: null,
        environmentId: null,
      },
    });
    recordNegotiatedHostManifest(account.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
    });

    // A desktop Send is confirmed under main's preference admission for the
    // signed-in account, so the window is bound as the app binds it.
    await openBoundLandingWindow(signal, {
      accountId: "user-a",
      windowId: "by-hash-deadline",
      directory: null,
      bindSends: true,
    });
    resources.stopHeldLandingSends = startHeldLandingSends({
      clientFor: (hostId) =>
        hostId === account.hostId ? account.client : null,
    });

    installFreshIndexedDb();
    const imageHashes: string[] = [];
    const imageSizes: number[] = [];
    const bytesByHash = new Map<string, Uint8Array<ArrayBuffer>>();
    for (let index = 0; index < 3; index += 1) {
      const bytes = new Uint8Array([index + 1, 7, 9, 11]);
      const write = landingImageStore.startImageWrite();
      const hash = await write.put(bytes);
      imageHashes.push(hash);
      imageSizes.push(bytes.byteLength);
      bytesByHash.set(hash, bytes);
      write.end();
    }
    const imageContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            ...imageHashes.map((hash, index) => ({
              type: "imageAttachment" as const,
              attrs: {
                id: `deadline-image-${index + 1}`,
                fileName: `image-${index + 1}.png`,
                hash,
                mimeType: "image/png",
                size: imageSizes[index],
                byHashEligible: true,
              },
            })),
            { type: "text", text: "send these images" },
          ],
        },
      ],
    };
    const draftId = useLandingDraftStore.getState().createDraft(PICK);
    useLandingDraftStore.getState().setDraftContent(draftId, imageContent, {
      from: 1,
      to: 1,
    });
    await flushLandingDraftProjection();

    bindLandingActions(account);
    host.editorJSON = imageContent;
    const view = mount(draftId, draftSettings(draftId));
    act(() => {
      host.installEditor?.();
      host.editContent?.(imageContent, { from: 1, to: 1 });
    });
    view.rerender(composer(draftId, draftSettings(draftId)));
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Submit landing",
        }).disabled,
      ).toBe(false),
    );
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("expected the live draft runtime");

    const reads = Array.from({ length: 3 }, () => ({
      started: Promise.withResolvers<void>(),
      bytes: Promise.withResolvers<Uint8Array<ArrayBuffer>>(),
      hash: "",
    }));
    let readCount = 0;
    const readImageBytes = landingImageStore.getImageBytes;
    const readSpy = vi
      .spyOn(landingImageStore, "getImageBytes")
      .mockImplementation((hash) => {
        const index = readCount;
        readCount += 1;
        if (index >= reads.length) return readImageBytes(hash);
        const held = reads[index];
        held.hash = hash;
        held.started.resolve();
        return held.bytes.promise;
      });

    try {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const sendButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Submit landing",
      });
      fireEvent.click(sendButton);
      await Promise.all(reads.map(({ started }) => started.promise));
      expect(draftBlobUploadsInFlight(account.hostId)).toBe(3);
      expect(
        account
          .sent()
          .filter(
            ({ method }) =>
              method === "drafts.putBlob" || method === "epic.create",
          ),
      ).toEqual([]);

      // The Send's deadline starts at its create, once its content is final:
      // reads that outlast it do not end the Send.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
      });
      vi.useRealTimers();
      expect(runtime.store.getState().isSubmitting).toBe(true);
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();

      const removed = Promise.withResolvers<void>();
      onTestFinished(
        useLandingDraftStore.subscribe(() => {
          if (draftById(draftId) === undefined) removed.resolve();
        }),
      );
      for (const read of reads) {
        const bytes = bytesByHash.get(read.hash);
        if (bytes === undefined) throw new Error("expected a held image read");
        read.bytes.resolve(bytes);
      }
      await uploaded.promise;
      expect(uploads).toBe(3);
      await created.promise;
      expect(
        account.sent().filter(({ method }) => method === "epic.create"),
      ).toHaveLength(1);
      await removed.promise;
      expect(draftById(draftId)).toBeUndefined();
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    } finally {
      for (const read of reads)
        read.bytes.resolve(new Uint8Array([1, 7, 9, 11]));
      readSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("Start once hands an unsent draft to the awake sandbox", () => {
  it.for(["missing", "empty", "failed"] as const)(
    "keeps the text when Company’s model answer is %s",
    async (result, { signal }) => {
      const { answerProviders, redraw, id } = await handOffDraft(
        signal,
        "codex",
      );
      pressSend();
      answerProviders("company");
      host.companyModels = result;
      redraw();
      expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
      host.companyModels = "luna";
      redraw();
      expect(host.submit).not.toHaveBeenCalled();
      expect(draftById(id)?.content).toEqual(TYPED);
    },
  );

  it.for([
    "edit",
    "undo",
    "pick",
    "effort",
    "folder",
    "computer",
    "disconnect",
    "close",
    "unmount",
    "missing",
    "error",
    "signed-out",
    "expired",
  ] as const)(
    "retires the press on %s even if answers come later",
    async (step, { signal }) => {
      const changed = vi.fn<() => void>();
      const subscribe = vi
        .spyOn(remoteSessions, "subscribeRemoteSessionReadiness")
        .mockImplementation((listen) => {
          changed.mockImplementation(listen);
          return () => {
            changed.mockReset();
          };
        });
      onTestFinished(() => {
        subscribe.mockRestore();
      });
      const { view, answerProviders, redraw, ready, id } = await handOffDraft(
        signal,
        "codex",
      );
      const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
      host.realBeginTask = begin;
      pressSend();
      const edit = host.editContent;
      if (!edit) throw new Error("missing document handler");
      act(() => {
        switch (step) {
          case "undo":
          case "edit":
            edit(
              {
                ...TYPED,
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "changed" }],
                  },
                ],
              },
              { from: 1, to: 1 },
            );
            if (step === "undo") edit(TYPED, { from: 1, to: 1 });
            break;
          case "pick":
            commitSelection(toolbar(), "codex", "gpt-6-luna", null);
            break;
          case "effort":
            toolbar().getState().setReasoning("high");
            break;
          case "folder":
            useWorktreeIntentStagingStore.getState().setIntent(
              { surface: "landing", hostId: "guest-awake", draftId: id },
              {
                entries: [
                  {
                    kind: "local",
                    workspacePath: "/other",
                    repoIdentifier: null,
                    isPrimary: true,
                  },
                ],
              },
            );
            break;
          case "computer":
            host.placementHostId = HOST_ID;
            redraw();
            break;
          case "disconnect":
            ready.mockReturnValue(false);
            changed();
            ready.mockReturnValue(true);
            break;
          case "close":
            useLandingDraftStore.getState().closeDraft(id);
            break;
          case "unmount":
            view.unmount();
            break;
          case "missing":
            host.providers = [];
            redraw();
            break;
          case "error":
            host.providersStatus = "error";
            redraw();
            break;
          case "signed-out":
            answerProviders("signed-out");
            break;
          case "expired": {
            const now = Date.now() + ACCOUNT_PROBE_WAIT_MS + 1;
            const clock = vi.spyOn(Date, "now").mockReturnValue(now);
            onTestFinished(() => {
              clock.mockRestore();
            });
            host.localModels = "luna";
            redraw();
            break;
          }
        }
      });
      expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
      if (step !== "unmount") {
        host.providersStatus = "success";
        host.placementHostId = "guest-awake";
        host.companyModels = "luna";
        answerProviders("company");
      }
      expect(begin).not.toHaveBeenCalled();
      expect(host.submit).not.toHaveBeenCalled();
      expect(host.startTask).not.toHaveBeenCalled();
    },
  );

  it("withdraws a waiting press when another window delivers the draft", async ({
    signal,
  }) => {
    const { id, bound, answerProviders } = await handOffDraft(signal, "codex");
    resources.stopHeldLandingSends = startHeldLandingSends({
      clientFor: () => null,
    });
    await flushLandingDraftProjection();
    const peer = bound.desktop.openWindow("other-window");
    const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
    host.realBeginTask = begin;
    pressSend();
    bound.desktop.loseNextReply("other-window", "retire-draft");
    act(() => {
      expect(
        peer.landingSends.call({
          kind: "retire-draft",
          draftId: id,
          clearRevision: 0,
          deleteTarget: { hostId: "guest-awake", accountId: "user-a" },
          hostDeleted: false,
          hostDelivered: true,
        }).kind,
      ).toBe("unavailable");
    });
    host.companyModels = "luna";
    answerProviders("company");
    expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
    expect(begin).not.toHaveBeenCalled();
    expect(host.submit).not.toHaveBeenCalled();
  });

  it("uses the ordinary admission deadline once the account is ready", async ({
    signal,
  }) => {
    const { requests, answerProviders, removed, account } =
      await recordingGuest(signal);
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const admission = Promise.withResolvers<null>();
    host.admission.mockReturnValueOnce(admission.promise);
    pressSend();
    vi.setSystemTime(start + ACCOUNT_PROBE_WAIT_MS - 1000);
    host.companyModels = "luna";
    answerProviders("company");
    expect(host.admission).toHaveBeenCalledTimes(1);
    expect(host.submittedHost).not.toHaveBeenCalled();
    vi.setSystemTime(start + ACCOUNT_PROBE_WAIT_MS + 1000);
    await act(async () => {
      admission.resolve(null);
      await admission.promise;
    });
    expect(host.submittedHost.mock.calls).toEqual([[account.hostId]]);
    await removed.promise;
    expect(requests).toHaveLength(1);
    expect(host.startTask).not.toHaveBeenCalled();
  });

  it.for(["personal", "team"] as const)(
    "accepts a positive Local answer after an automatic %s start",
    async (kind, { signal }) => {
      const key =
        kind === "team" ? JSON.stringify(["user-a", "team-1"]) : "user-a";
      useSandboxShapeMemoryStore.getState().setAutoStart(key, true);
      onTestFinished(() => {
        useSandboxShapeMemoryStore.getState().setAutoStart(key, false);
      });
      const target: StagedSandboxTarget =
        kind === "personal"
          ? NEW_STAGE
          : {
              ...NEW_STAGE,
              configuration: {
                kind: "team",
                teamId: "team-1",
                teamName: "acme",
              },
            };
      const { redraw } = await handOffStart(signal, "codex", target);
      pressSend();
      const local: ProvidersListResponse["providers"][number] = {
        ...providerRow("codex", null),
        localSignIn: { status: "signed-in", needsSignIn: false },
      };
      host.providers = [local];
      host.localModels = "luna";
      redraw();
      await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
      expect(host.submit.mock.calls[0]?.[0].toolbar.selection).toEqual({
        harnessId: "codex",
        modelSlug: "gpt-6-luna",
        profileId: null,
      });
      expect(host.startTask).not.toHaveBeenCalled();
    },
  );

  it("never takes Local on expiry of a pending login", async ({ signal }) => {
    const { redraw, answerProviders, id } = await handOffDraft(signal, "codex");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    pressSend();
    host.providers = [{ ...providerRow("codex", null), authPending: true }];
    host.localModels = "luna";
    redraw();
    expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACCOUNT_PROBE_WAIT_MS);
    });
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(draftById(id)?.content).toEqual(TYPED);
    host.companyModels = "luna";
    answerProviders("company");
    expect(host.submit).not.toHaveBeenCalled();
  });

  it.for(["permission", "effort", "environment", "tier"] as const)(
    "cancels a changed effective %s before task admission",
    async (change, { signal }) => {
      host.delayGuestHarnesses = true;
      host.priority = change === "tier";
      const { requests, id, redraw, answerProviders } =
        await recordingGuest(signal);
      if (!host.realBeginTask) throw new Error("missing task admission");
      const begin = vi.fn(host.realBeginTask);
      host.realBeginTask = begin;
      expect(toolbar().getState()).toMatchObject({
        permission: "supervised",
        reasoning: "low",
        serviceTier: change === "tier" ? "priority" : "",
      });
      pressSend();
      host.environment = "environment-a";
      answerProviders("company");
      expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
      if (change === "environment") host.environment = "environment-b";
      host.companyModels = change === "effort" ? "high" : "luna";
      redraw();
      host.delayGuestHarnesses = false;
      if (change === "permission") {
        const row = {
          id: "codex",
          available: true,
          enabled: true,
          error: null,
          supportedPermissionModes: ["full_access"],
        };
        host.harnesses = { harnesses: [row] };
      }
      redraw();
      if (change === "permission")
        expect(toolbar().getState().permission).toBe("full_access");
      if (change === "tier") expect(toolbar().getState().serviceTier).toBe("");
      if (change === "effort")
        expect(toolbar().getState().reasoning).toBe("high");
      expect(begin).not.toHaveBeenCalled();
      expect(requests).toEqual([]);
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
      expect(draftById(id)?.content).toEqual(TYPED);
    },
  );

  it.for([true, false])(
    "wakes on the final harness answer alone (provisional available %s)",
    async (available, { signal }) => {
      const { requests, redraw, answerProviders, removed } =
        await recordingGuest(signal);
      pressSend();
      const row = {
        id: "codex",
        enabled: true,
        available,
        availabilityPending: true,
        error: null,
      };
      host.harnesses = { harnesses: [row] };
      answerProviders("company");
      host.companyModels = "luna";
      redraw();
      expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
      expect(toolbar().getState().handoffLabel).toBeNull();
      const ready = { ...row, available: true, availabilityPending: false };
      host.harnesses = { harnesses: [ready] };
      redraw();
      expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
      await removed.promise;
      expect(requests).toHaveLength(1);
    },
  );

  it("withdraws a waiting Send only when the remembered Traycer payer changes", async ({
    signal,
  }) => {
    const { answerProviders, redraw, id } = await handOffDraft(signal, "codex");
    act(() => installPayers("guest-awake", birch));
    pressSend();
    const memory = useComposerHarnessMemoryStore.getState();
    act(() =>
      memory.recordExplicitProfilePick("traycer", "traycer:team:team-b"),
    );
    expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
    act(() =>
      memory.recordExplicitProfilePick("traycer", "traycer:team:team-a"),
    );
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    answerProviders("company");
    host.companyModels = "luna";
    redraw();
    expect(host.submit).not.toHaveBeenCalled();
    expect(draftById(id)?.content).toEqual(TYPED);
  });

  it.for(["login", "payer"] as const)(
    "cancels a press when the %s changes before Company’s models arrive",
    async (change, { signal }) => {
      const { messages, id, answerProviders, redraw } =
        await recordingGuest(signal);
      const original = useAccountContextStore.getState().accountContext;
      expect(original).toEqual({ type: "PERSONAL" });
      const { shareableTeams } = useAuthStore.getState();
      useAuthStore.setState({
        shareableTeams: [{ teamId: "org-acme", slug: "acme", avatarUrl: null }],
      });
      onTestFinished(() => {
        useAccountContextStore.setState({ accountContext: original });
        useAuthStore.setState({ shareableTeams });
      });
      if (!host.realBeginTask) throw new Error("missing task admission");
      const begin = vi.fn(host.realBeginTask);
      host.realBeginTask = begin;
      pressSend();
      if (change === "payer")
        act(() =>
          useAccountContextStore
            .getState()
            .setAccountContext({ type: "TEAM", teamId: "org-acme" }),
        );
      answerProviders("company");
      expect(toolbar().getState().selection.profileId).toBe("company");
      if (change === "login") {
        expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
        const row = host.providers?.[0];
        if (!row) throw new Error("missing Company provider");
        const local: ProvidersListResponse["providers"][number] = {
          ...row,
          localSignIn: { status: "signed-in", needsSignIn: false },
        };
        host.providers = [local];
        host.localModels = "luna";
      } else host.companyModels = "luna";
      redraw();
      expect(toolbar().getState().selection.profileId).toBe(
        change === "login" ? null : "company",
      );
      expect(begin).not.toHaveBeenCalled();
      expect(messages).toEqual([]);
      expect(host.submittedHost).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
      expect(draftById(id)?.content).toEqual(TYPED);
    },
  );

  it.for(["empty", "missing", "failed"] as const)(
    "waits past a provisional %s list for Company’s model",
    async (result, { signal }) => {
      const { answerProviders, redraw } = await handOffDraft(signal, "codex");
      const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
      host.realBeginTask = begin;
      pressSend();
      host.localModels = result;
      redraw();
      expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
      answerProviders("company");
      expect(begin).not.toHaveBeenCalled();
      host.companyModels = "luna";
      redraw();
      await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
      expect(begin).toHaveBeenCalledTimes(1);
      expect(begin.mock.calls[0]?.[0].toolbar.selection).toEqual({
        harnessId: "codex",
        modelSlug: "gpt-6-luna",
        profileId: "company",
      });
    },
  );

  it("does not offer an early press on a provisional replacement", async ({
    signal,
  }) => {
    const { redraw, read } = await handOffDraft(signal, "codex");
    host.localModels = "missing";
    redraw();
    expect(read().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
  });

  it("waits for the harness list even when Company and its model have answered", async ({
    signal,
  }) => {
    host.delayGuestHarnesses = true;
    onTestFinished(() => {
      host.delayGuestHarnesses = false;
    });
    const { answerProviders, redraw } = await handOffDraft(signal, "codex");
    const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
    host.realBeginTask = begin;
    expect(toolbar().getState().catalog.harnesses).toBeUndefined();
    pressSend();
    answerProviders("company");
    host.companyModels = "luna";
    redraw();
    expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
    expect(begin).not.toHaveBeenCalled();
    host.delayGuestHarnesses = false;
    redraw();
    await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
    expect(begin).toHaveBeenCalledTimes(1);
  });
});
