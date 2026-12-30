import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ProviderAuthStatus } from "@traycer/protocol/host/provider-schemas";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { pendingTasks } from "@/stores/home/pending-task";
import { useAuthStore } from "@/stores/auth/auth-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import * as landingSendsPort from "@/lib/persist/landing-sends-port";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  createEpicResponseSchemaV16,
  type CreateEpicResponseV16,
} from "@traycer/protocol/host/epic/unary-schemas";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import {
  HOST_ID,
  LANDING_SURFACE,
  WORK_PROFILE,
  clickComposerSend,
  composerPlacedHostId,
  editComposerContent,
  mountComposer,
  prepareComposerContent,
  payloadAt,
  payloadProfileId,
  recordedProfiles,
  sharedComposerMocks,
  submitShownProfile,
  selectCodexHarness,
  setComposerPlacementFollowsEffective,
  setComposerPlacementHostless,
  setCodexProviderQuery,
  typeComposerContent,
  updateProvidersQuery,
  toolbar,
} from "./landing-composer-real-actions-harness";

import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { SIGNED_OUT_SEND_HINT } from "@/components/chat/composer/use-provider-reauth-gate";
import {
  ACCOUNTS_LOADING_HINT,
  ACCOUNT_PROBE_WAIT_MS,
} from "@/hooks/providers/use-signed-out-terminal-default-account";

const { host, createEpic } = sharedComposerMocks();

function reportAccounts(
  local: ProviderAuthStatus,
  work: ProviderAuthStatus,
  authPending: boolean,
): void {
  const provider = host.providers?.[0];
  if (provider === undefined) throw new Error("missing test provider");
  act(() =>
    updateProvidersQuery({
      providers: [
        {
          ...provider,
          authPending,
          auth: { ...provider.auth, status: local },
          profiles: provider.profiles.map((profile) => ({
            ...profile,
            auth: {
              ...profile.auth,
              status: profile.kind === "ambient" ? local : work,
            },
          })),
        },
      ],
    }),
  );
}

function startWhileChecking(): HTMLButtonElement {
  reportAccounts("unknown", "unknown", true);
  mountComposer(null, null);
  typeComposerContent();
  const send = screen.getByRole<HTMLButtonElement>("button", {
    name: "Submit landing",
  });
  expect(send.disabled).toBe(true);
  expect(host.sendDisabledHint).toBe(ACCOUNTS_LOADING_HINT);
  return send;
}

async function expectFirstMessage(profileId: string | null): Promise<void> {
  await clickComposerSend();
  await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
  expect(
    payloadAt(createEpic.mock.calls[0]?.[0], [
      "chat",
      "initialMessage",
      "settings",
      "profileId",
    ]),
  ).toBe(profileId);
}

describe("the first account check on the landing composer", () => {
  it("keeps an already connected computer Send on its single epic.create request", async () => {
    reportAccounts("authenticated", "authenticated", false);
    mountComposer(null, null);
    typeComposerContent();

    const calls: string[] = [];
    const record = (method: string) => {
      calls.push(method);
      return Promise.resolve({});
    };
    host.originClient = {
      getRequestContextUserId: () =>
        useAuthStore.getState().profile?.userId ?? null,
      request: record,
      requestWithSignalRequiringHostMethodVersion: record,
    };
    const create = createEpic.getMockImplementation();
    if (!create) throw new Error("Missing task host");
    createEpic.mockImplementation((input) => {
      calls.push("epic.create");
      return create(input);
    });
    await expectFirstMessage(null);
    expect(calls).toEqual(["epic.create"]);
    expect(host.createDispatchHostIds).toEqual([HOST_ID]);
    expect(readStagedSandbox(LANDING_SURFACE)).toBeNull();
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
  });

  it.each([
    ["unauthenticated", WORK_PROFILE],
    ["authenticated", null],
    ["unknown", null],
  ] as const)(
    "waits for the local check to finish with %s",
    async (local, expected) => {
      const send = startWhileChecking();
      fireEvent.click(send);
      expect(createEpic).not.toHaveBeenCalled();
      reportAccounts(local, "authenticated", false);
      expect(send.disabled).toBe(false);
      await expectFirstMessage(expected);
    },
  );

  it("offers sign-in when both checks finish signed out", () => {
    const send = startWhileChecking();
    reportAccounts("unauthenticated", "unauthenticated", false);
    expect(send.disabled).toBe(true);
    expect(host.sendDisabledHint).toBe(SIGNED_OUT_SEND_HINT);
  });

  it.each([
    { pick: true, pending: true },
    { pick: true, pending: false },
    { pick: false, pending: true },
  ])(
    "sends with a working local login, named pick $pick, pending check $pending",
    async ({ pick, pending }) => {
      reportAccounts(
        "authenticated",
        pending ? "unknown" : "authenticated",
        pending,
      );
      mountComposer(null, null);
      if (pick) act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
      typeComposerContent();
      await expectFirstMessage(pick ? WORK_PROFILE : null);
    },
  );

  it("respects a local pick during the checks", async () => {
    const send = startWhileChecking();
    act(() => commitProfileSelection(toolbar(), null));
    expect(send.disabled).toBe(false);
    await expectFirstMessage(null);
  });

  it("releases Send when the toolbar keeps its own selection", async () => {
    const send = startWhileChecking();
    const keepPick = vi.fn();
    act(() => {
      toolbar().setState({ setDefaultAccount: keepPick });
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("claude", WORK_PROFILE);
    });
    reportAccounts("authenticated", "authenticated", false);
    expect(keepPick).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: WORK_PROFILE }),
    );
    expect(toolbar().getState().selection.profileId).toBeNull();
    await waitFor(() => expect(send.disabled).toBe(false));
  });

  it("holds a new check after the previous default was settled for more than the limit", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mountComposer(null, null);
    typeComposerContent();
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE);
    expect(send.disabled).toBe(false);

    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    reportAccounts("unknown", "unknown", true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(createEpic).not.toHaveBeenCalled();
    reportAccounts("unauthenticated", "authenticated", false);
    expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE);
    expect(send.disabled).toBe(false);
  });

  it("gives all pending replies one deadline", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const send = startWhileChecking();
    act(() => {
      vi.advanceTimersByTime(ACCOUNT_PROBE_WAIT_MS - 1);
    });
    reportAccounts("unknown", "authenticated", true);
    expect(send.disabled).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(send.disabled).toBe(false);
    expect(host.sendDisabledHint).toBeNull();

    reportAccounts("unauthenticated", "authenticated", false);
    reportAccounts("unknown", "unknown", true);
    expect(send.disabled).toBe(true);
  });

  it("drops the pending check when its computer goes away", () => {
    const pins = useSurfaceHostSelectionStore.getState();
    pins.setSelection(LANDING_SURFACE, HOST_ID);
    startWhileChecking();
    setComposerPlacementHostless(true);
    act(() => pins.setSelection(LANDING_SURFACE, null));
    act(() => updateProvidersQuery({ providers: undefined, status: "error" }));
    expect(composerPlacedHostId()).toBeNull();
    expect(host.sendDisabledHint).not.toBe(ACCOUNTS_LOADING_HINT);
    expect(createEpic).not.toHaveBeenCalled();
  });
});

describe("a signed-out Terminal login submitted from the landing composer", () => {
  it("does not time a desktop press out while main's copy of the draft catches up", async () => {
    const flushStarted = Promise.withResolvers<void>();
    const flushGate = Promise.withResolvers<void>();
    const desktopSends = vi
      .spyOn(landingSendsPort, "desktopLandingSends")
      .mockReturnValue(true);
    setLandingDraftDesktopProjectionBridge({
      update: () => Promise.resolve(),
      flush: () => {
        flushStarted.resolve();
        return flushGate.promise;
      },
      dispose: () => undefined,
    });

    try {
      mountComposer(null, null);
      await prepareComposerContent();
      vi.useFakeTimers();
      vi.setSystemTime(10_000);

      fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
      await flushStarted.promise;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
      });
      // The Send's deadline starts at its create, after this wait.
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    } finally {
      flushGate.resolve();
      setLandingDraftDesktopProjectionBridge(null);
      desktopSends.mockRestore();
      vi.useRealTimers();
    }
  });

  it("creates a web task whose image read outlasts the Send deadline, which starts only once the content is final", async () => {
    const imageReadGate = Promise.withResolvers<void>();
    const imageReadStarted = Promise.withResolvers<void>();
    const desktopSends = vi
      .spyOn(landingSendsPort, "desktopLandingSends")
      .mockReturnValue(false);
    installFreshIndexedDb();
    const bytes = new Uint8Array([3, 5, 8, 13]);
    const imageWrite = landingImageStore.startImageWrite();
    const hash = await imageWrite.put(bytes);
    imageWrite.end();
    landingImageStore.releaseSession(hash);
    const imageContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "deadline-image",
                fileName: "deadline-image.png",
                hash,
                mimeType: "image/png",
                size: bytes.byteLength,
                byHashEligible: true,
              },
            },
            { type: "text", text: "send this image" },
          ],
        },
      ],
    };
    const readImageBytes = landingImageStore.getImageBytes;
    const imageReadCompleted = Promise.withResolvers<void>();
    const readSpy = vi
      .spyOn(landingImageStore, "getImageBytes")
      .mockImplementation(async (requestedHash) => {
        imageReadStarted.resolve();
        await imageReadGate.promise;
        // Settled either way; a rejected read still reaches the Send.
        try {
          return await readImageBytes(requestedHash);
        } finally {
          imageReadCompleted.resolve();
        }
      });

    try {
      mountComposer(null, null);
      await prepareComposerContent();
      editComposerContent(imageContent);
      await waitFor(() =>
        expect(useLandingDraftStore.getState().drafts[0]?.content).toEqual(
          imageContent,
        ),
      );
      const sendButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Submit landing",
      });
      await waitFor(() => expect(sendButton.disabled).toBe(false));
      vi.useFakeTimers({ toFake: ["Date"] });

      fireEvent.click(sendButton);
      await imageReadStarted.promise;
      vi.setSystemTime(Date.now() + HELD_LANDING_SEND_DEADLINE_MS + 1);

      await act(async () => {
        imageReadGate.resolve();
        await imageReadCompleted.promise;
      });
      await waitFor(() => expect(createEpic).toHaveBeenCalledOnce());
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    } finally {
      imageReadGate.resolve();
      readSpy.mockRestore();
      desktopSends.mockRestore();
      vi.useRealTimers();
    }
  });

  it("runs the first message on the signed-in profile and stores Terminal as last-run", async () => {
    mountComposer(null, null);
    const request = await submitShownProfile(WORK_PROFILE);

    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe(WORK_PROFILE);
    const epicId = payloadAt(request, ["epic", "id"]);
    if (typeof epicId !== "string") {
      throw new Error("epic.create did not name an epic");
    }
    expect(recordedProfiles(epicId)).toEqual({
      globalProfileId: null,
      epicProfileId: null,
    });
  });

  it("dispatches a placement that follows the effective host on that host", async () => {
    // The effective computer is not the harness's default placement host.
    const computer = {
      hostId: "effective-computer",
      kind: "remote",
      teamOwned: false,
      route: "relay",
    } as const;
    setComposerPlacementFollowsEffective(true);
    const authority = mountTestSelectionAuthority({
      hosts: [computer],
      readyComputers: [computer.hostId],
    });
    expect(authority.snapshot().effectiveHostId).toBe(computer.hostId);
    expect(host.placementHostId).not.toBe(computer.hostId);
    mountComposer(null, null);
    await submitShownProfile(WORK_PROFILE);

    expect(composerPlacedHostId()).toBe(computer.hostId);
    expect(host.createDispatchHostIds).toEqual([computer.hostId]);
  });

  it("records the profile in last-run when the person picked it", async () => {
    mountComposer(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    act(() => {
      commitProfileSelection(toolbar(), WORK_PROFILE);
    });

    const request = await submitShownProfile(WORK_PROFILE);
    const epicId = payloadAt(request, ["epic", "id"]);
    if (typeof epicId !== "string") {
      throw new Error("epic.create did not name an epic");
    }
    expect(recordedProfiles(epicId)).toEqual({
      globalProfileId: WORK_PROFILE,
      epicProfileId: WORK_PROFILE,
    });
  });

  it("opens from cached Codex rows during refetch with the same account at Send", async () => {
    setCodexProviderQuery("success", true);
    mountComposer(null, null);
    selectCodexHarness();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );

    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("keeps the named Codex account when the list arrives during refetch after first input", async () => {
    setCodexProviderQuery("pending", false);
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();

    act(() => setCodexProviderQuery("success", true));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("keeps Send blocked after an uncached provider-list error until retry returns the named account", async () => {
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    expect(send.disabled).toBe(true);

    act(() => setCodexProviderQuery("success", false));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    await waitFor(() => expect(send.disabled).toBe(false));

    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("holds a staged send on an uncached source error until the named account is available", async () => {
    // The harness signs user-a in; a staged send is handed to its task only
    // while this window's account stores are that account's too, as they are
    // once a person is signed in.
    const previousTarget = boundAccountPreferences();
    bindAccountPreferences({
      accountId: "user-a",
      legacyEmail: "user-a@example.com",
    });
    onTestFinished(() => bindAccountPreferences(previousTarget));
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(LANDING_SURFACE, STAGED_NEW_TARGET);
    });

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    expect(send.disabled).toBe(true);
    expect(readStagedSandbox(LANDING_SURFACE)?.chatLaunch).toBeUndefined();

    act(() => setCodexProviderQuery("success", false));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    await waitFor(() => expect(send.disabled).toBe(false));
    await clickComposerSend();

    await waitFor(() => {
      const send = Object.values(
        usePendingSandboxSendStore.getState().sends,
      ).at(0);
      expect(send?.settings.profileId).toBe("codex-one");
    });
  });

  it("allows a staged send without a source host while its provider list is unread", async () => {
    setComposerPlacementHostless(true);
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(LANDING_SURFACE, STAGED_NEW_TARGET);
    });

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    await waitFor(() => expect(send.disabled).toBe(false));
    await clickComposerSend();

    await waitFor(() =>
      expect(readStagedSandbox(LANDING_SURFACE)?.chatLaunch).toMatchObject({
        settings: { harnessId: "codex" },
      }),
    );
  });
});

describe("a web Send whose account signs out before a refusal answers", () => {
  it("dispatches epic.create for the edited draft after the same account signs back in", async () => {
    const desktopSends = vi
      .spyOn(landingSendsPort, "desktopLandingSends")
      .mockReturnValue(false);
    onTestFinished(() => desktopSends.mockRestore());
    const firstAnswer = Promise.withResolvers<CreateEpicResponseV16>();
    createEpic.mockImplementationOnce(() => firstAnswer.promise);
    createEpic.mockResolvedValueOnce(
      createEpicResponseSchemaV16.parse({ roomInfo: null }),
    );
    mountComposer(null, null);
    await prepareComposerContent();

    await clickComposerSend();
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));

    // Capture the sending task before sign-out clears the signed-out map.
    const task = [...pendingTasks.getState().values()].at(0);
    if (task === undefined) throw new Error("the Send began no pending task");
    const pressEnded = Promise.withResolvers<void>();
    const stopWatching = task.view.subscribe((view) => {
      if (view?.failed === true) pressEnded.resolve();
    });
    onTestFinished(stopWatching);
    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        contextMetadata: null,
        profile: null,
      });
    });
    await act(async () => {
      firstAnswer.resolve(
        createEpicResponseSchemaV16.parse({
          roomInfo: null,
          refusal: {
            kind: "local-store-unavailable",
            message: "Unable to create epic.",
            remedy: "Stop the other host and rebind.",
          },
        }),
      );
      await pressEnded.promise;
    });
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-a", username: "user-a" },
        profile: {
          userId: "user-a",
          userName: "user-a",
          email: "user-a@example.com",
        },
      });
    });
    editComposerContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello again" }] },
      ],
    });
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Submit landing",
        }).disabled,
      ).toBe(false),
    );

    await clickComposerSend();

    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(2));
    const draftId = useLandingDraftStore.getState().drafts[0]?.id ?? null;
    await waitFor(() =>
      expect(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
          .isSubmitting ?? false,
      ).toBe(false),
    );
  });

  it("mints fresh ids for the next identical Send after a mismatch refusal", async () => {
    const desktopSends = vi
      .spyOn(landingSendsPort, "desktopLandingSends")
      .mockReturnValue(false);
    onTestFinished(() => desktopSends.mockRestore());
    const firstAnswer = Promise.withResolvers<CreateEpicResponseV16>();
    createEpic.mockImplementationOnce(() => firstAnswer.promise);
    createEpic.mockResolvedValueOnce(
      createEpicResponseSchemaV16.parse({ roomInfo: null }),
    );
    mountComposer(null, null);
    await prepareComposerContent();

    await clickComposerSend();
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    const firstRequest = createEpic.mock.calls[0]?.[0];

    // Capture the sending runtime before sign-out retires it and empties the store.
    const draftId = useLandingDraftStore.getState().drafts[0]?.id ?? null;
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("the Send has no draft runtime");
    const pressEnded = Promise.withResolvers<void>();
    const stopWatching = runtime.store.subscribe((state) => {
      if (!state.isSubmitting) pressEnded.resolve();
    });
    onTestFinished(stopWatching);
    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        contextMetadata: null,
        profile: null,
      });
    });
    await act(async () => {
      firstAnswer.resolve(
        createEpicResponseSchemaV16.parse({
          roomInfo: null,
          refusal: {
            kind: "mismatch",
            message: "A different task already uses this id.",
            remedy: "Send the draft again.",
            destination: null,
          },
        }),
      );
      await pressEnded.promise;
    });
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-a", username: "user-a" },
        profile: {
          userId: "user-a",
          userName: "user-a",
          email: "user-a@example.com",
        },
      });
    });
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Submit landing",
        }).disabled,
      ).toBe(false),
    );

    await clickComposerSend();

    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
          .isSubmitting ?? false,
      ).toBe(false),
    );
    const secondRequest = createEpic.mock.calls[1]?.[0];
    const firstEpicId = payloadAt(firstRequest, ["epic", "id"]);
    const secondEpicId = payloadAt(secondRequest, ["epic", "id"]);
    const firstChatId = payloadAt(firstRequest, ["chat", "chatId"]);
    const secondChatId = payloadAt(secondRequest, ["chat", "chatId"]);
    const firstActionId = payloadAt(firstRequest, [
      "chat",
      "initialMessage",
      "clientActionId",
    ]);
    const secondActionId = payloadAt(secondRequest, [
      "chat",
      "initialMessage",
      "clientActionId",
    ]);
    expect(secondEpicId).toEqual(expect.any(String));
    expect(secondEpicId).not.toBe(firstEpicId);
    expect(secondChatId).toEqual(expect.any(String));
    expect(secondChatId).not.toBe(firstChatId);
    expect(secondActionId).toEqual(expect.any(String));
    expect(secondActionId).not.toBe(firstActionId);
  });
});
