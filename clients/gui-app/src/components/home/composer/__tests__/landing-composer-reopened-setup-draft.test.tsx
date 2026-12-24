import "fake-indexeddb/auto";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOST_ID,
  TYPED,
  clickComposerSend,
  mountComposer,
  mountComposerWithHostBinding,
  payloadAt,
  prepareComposerContent,
  setComposerPlacementUnavailable,
  sharedComposerMocks,
  toolbar,
  WORK_PROFILE,
} from "./landing-composer-real-actions-harness";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import type { SandboxCreateRequest } from "@traycer/protocol/host/sandbox-control";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  createLandingAttachmentFixture,
  type LandingAttachmentFixture,
} from "../../__tests__/landing-attachment-fixture";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { landingDraftKey } from "@/lib/persist";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { budgetCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";
import type { StoredReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import type { SandboxSetupDraftStage } from "@/lib/sandboxes/sandbox-setup-draft-stage";
import {
  handPendingSandboxSend,
  pickedRunSettings,
  returnPendingSandboxSendOnItsSandbox,
} from "@/lib/sandboxes/pending-sandbox-send";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import * as writePressModule from "@/hooks/use-write-press";
import type { WritePress } from "@/hooks/use-write-press";

const FIRST_SANDBOX_ID = "setup-first-sandbox";
const SECOND_SANDBOX_ID = "setup-second-sandbox";
const DRAFT_ID = "reopened-setup-offer";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey("user-a");
const PERSONAL_NEW: Extract<StagedSandboxTarget, { kind: "new" }> = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: 4_320,
  },
  name: "",
  wakeString: null,
};
const EXISTING_PICK: StagedSandboxTarget = {
  kind: "existing",
  hostId: HOST_ID,
  sandboxId: "picked-existing-sandbox",
  name: "picked sandbox",
  configuration: { kind: "personal" },
  verb: "resume",
};
const ORIGIN = {
  hostId: HOST_ID,
  epicId: "setup-origin-task",
  environmentId: "environment-1",
  repository: { owner: "acme", repo: "api" },
} as const;

const { host, createEpic } = sharedComposerMocks();

let disposeAttachments: Array<() => void> = [];

interface CreateOutcome {
  readonly id: string;
  readonly acceptedState: "creating" | "awake";
  readonly listedState: "failed" | "awake";
}

interface SandboxApiOptions {
  readonly creates: ReadonlyArray<CreateOutcome>;
  readonly makePlacementAvailableOnCreate: number | null;
}

async function installAccount(
  userId: string,
  environmentOwnerId: string,
): Promise<LandingAttachmentFixture> {
  const attachment = await createLandingAttachmentFixture({
    userId,
    token: `setup-draft-token-${userId}`,
    hostId: HOST_ID,
    teamEnvironments: [],
  });
  disposeAttachments.push(attachment.dispose);

  const hostEntry = {
    hostId: HOST_ID,
    label: "Local",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: MINIMUM_HOST_VERSION,
    transportDialability: "dialable",
  } as const;
  const directory = {
    findById: () => hostEntry,
    refresh: () => Promise.resolve([]),
    getLocalHostId: () => HOST_ID,
    onChange: () => ({ dispose: () => undefined }),
  };
  host.binding = { auth: attachment.auth, directory };
  host.environments = [
    {
      environmentId: ORIGIN.environmentId,
      ownerKind: "user",
      ownerId: environmentOwnerId,
      label: "Personal",
    },
  ];
  host.originClient = {
    getRequestContextUserId: () => userId,
    request: (method: string) =>
      method === "environment.status"
        ? Promise.reject(
            new HostRpcError({
              code: "E_HOST_UNSUPPORTED",
              message: "Unsupported.",
              requestId: "request-1",
              method: "environment.status",
              fatalDetails: null,
            }),
          )
        : Promise.resolve({}),
    requestWithSignalRequiringHostMethodVersion: (
      method: string,
      payload: unknown,
    ) => {
      host.recordedHostRequests.push({ method, payload });
      return Promise.resolve({});
    },
  };
  recordNegotiatedHostManifest(HOST_ID, {
    "sandboxSetup.recordTaskStarted": { major: 1, minor: 0 },
  });
  act(() =>
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
      profile: { userId, userName: userId, email: `${userId}@example.test` },
    }),
  );
  return attachment;
}

function installSandboxApi(
  auth: LandingAttachmentFixture["auth"],
  options: SandboxApiOptions,
) {
  const createRequests: SandboxCreateRequest[] = [];
  let latest: CreateOutcome | null = null;
  vi.spyOn(auth, "getSandboxCatalogue").mockResolvedValue({
    kind: "ok",
    catalogue: budgetCatalogue(1_000),
  });
  vi.spyOn(auth, "createSandbox").mockImplementation((request) => {
    createRequests.push(request);
    const outcome = options.creates.find(
      (_candidate, index) => index === createRequests.length - 1,
    );
    if (outcome === undefined) {
      throw new Error("unexpected sandbox create");
    }
    latest = outcome;
    if (createRequests.length === options.makePlacementAvailableOnCreate) {
      setComposerPlacementUnavailable(false);
    }
    return Promise.resolve(createAnswer(outcome.id, outcome.acceptedState));
  });
  vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
    const sandboxes =
      latest === null
        ? []
        : [
            sandboxSummaryFixture({
              id: latest.id,
              hostId: HOST_ID,
              state: latest.listedState,
              guestConfigured: latest.listedState === "awake",
              phase: latest.listedState === "awake" ? "ready" : null,
            }),
          ];
    return Promise.resolve({ kind: "ok", response: { sandboxes } });
  });
  const runSandboxVerb = vi
    .spyOn(auth, "runSandboxVerb")
    .mockImplementation((_sandboxId, verb) =>
      Promise.resolve({
        kind: "ok",
        settled: true,
        state: verb === "stop" ? "stopped" : "awake",
      }),
    );
  return { createRequests, runSandboxVerb };
}

function installSetupDraft(input: {
  readonly id: string;
  readonly origin: typeof ORIGIN | null;
  readonly stage: Extract<StagedSandboxTarget, { kind: "new" }>;
  readonly picked?: SandboxSetupDraftStage["picked"];
  readonly returnedSandbox?: StoredReturnedSandbox;
  readonly closed: boolean;
}): string {
  const installed = useLandingDraftStore.getState().installLandingDraft({
    id: input.id,
    content: TYPED,
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: input.closed,
    returnedSandbox: input.returnedSandbox ?? null,
    namedHostId: null,
    ...(input.origin === null ? {} : { sandboxSetupOrigin: input.origin }),
    sandboxSetupStage: { opened: input.stage, picked: input.picked ?? null },
    durability: "in-memory",
  });
  if (!installed) throw new Error("expected the setup draft to install");
  if (!input.closed) {
    act(() => useLandingDraftStore.getState().openDraft(input.id));
  }
  return landingDraftOwnSurfaceKey(input.id);
}

async function simulateWindowReload(draftId: string): Promise<void> {
  const saved = localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  if (saved !== null) localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, saved);
  await useLandingDraftStore.persist.rehydrate();
  expect(
    useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId),
  ).toBeDefined();
}

async function expectSetupTaskRecorded(taskId: string): Promise<void> {
  await waitFor(() =>
    expect(
      host.recordedHostRequests.some(
        (entry) => entry.method === "sandboxSetup.recordTaskStarted",
      ),
    ).toBe(true),
  );
  expect(host.recordedHostRequests).toContainEqual({
    method: "sandboxSetup.recordTaskStarted",
    payload: {
      epicId: ORIGIN.epicId,
      repository: ORIGIN.repository,
      setupEpicId: taskId,
    },
  });
}

function createAnswer(
  sandboxId: string,
  state: "creating" | "awake",
): SandboxCreateFetchResult {
  return {
    kind: "ok",
    accepted: {
      sandboxId,
      hostId: HOST_ID,
      sandbox: sandboxSummaryFixture({
        id: sandboxId,
        hostId: HOST_ID,
        state,
        guestConfigured: state === "awake",
        phase: state === "awake" ? "ready" : null,
      }),
    },
  };
}

async function startFailedSetupDraft(
  draftId: string,
  origin: typeof ORIGIN | null,
) {
  const attachment = await installAccount("user-a", "user-a");
  const sandbox = installSandboxApi(attachment.auth, {
    creates: [
      {
        id: FIRST_SANDBOX_ID,
        acceptedState: "creating",
        listedState: "failed",
      },
      {
        id: SECOND_SANDBOX_ID,
        acceptedState: "awake",
        listedState: "awake",
      },
    ],
    makePlacementAvailableOnCreate: 2,
  });
  createEpic.mockResolvedValue({ roomInfo: null });
  const ownKey = installSetupDraft({
    id: draftId,
    origin,
    stage: PERSONAL_NEW,
    closed: false,
  });
  setComposerPlacementUnavailable(true);
  const composer = mountComposerWithHostBinding(
    draftId,
    null,
    attachment.binding,
  );
  act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
  await waitFor(() =>
    expect(readStagedSandbox(ownKey)?.target).toMatchObject({
      kind: "new",
      configuration: PERSONAL_NEW.configuration,
      shape: PERSONAL_NEW.shape,
    }),
  );
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  const sandboxSetupOrigin = draft?.sandboxSetupOrigin;
  const sandboxSetupStage = draft?.sandboxSetupStage;
  if (sandboxSetupOrigin === undefined || sandboxSetupStage === undefined) {
    throw new Error("expected the opened setup draft to retain its record");
  }
  await prepareComposerContent();
  await clickComposerSend();
  await waitFor(() => expect(sandbox.createRequests).toHaveLength(1));
  await waitFor(() =>
    expect(readStagedSandbox(ownKey)?.failure?.kind).toBe("failed"),
  );
  expect(readStagedSandbox(ownKey)?.createdSandboxId).toBe(FIRST_SANDBOX_ID);
  return {
    attachment,
    composer,
    ownKey,
    sandbox,
    sandboxSetupOrigin,
    sandboxSetupStage,
  };
}

async function reopenSetupDraft(
  draftId: string,
  ownKey: string,
  binding: LandingAttachmentFixture["binding"],
) {
  act(() => useLandingDraftStore.getState().openDraft(draftId));
  const composer = mountComposerWithHostBinding(draftId, null, binding);
  act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
  await waitFor(() =>
    expect(readStagedSandbox(ownKey)?.target).toMatchObject({
      kind: "new",
      configuration: PERSONAL_NEW.configuration,
      shape: PERSONAL_NEW.shape,
    }),
  );
  expect(readStagedSandbox(ownKey)?.createdSandboxId).toBeNull();
  const target = readStagedSandbox(ownKey)?.target;
  if (target?.kind !== "new") {
    throw new Error("expected the reopened setup stage to have a new target");
  }
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  expect(draft?.returnedSandbox).toBeNull();
  expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
  expect(screen.getByTestId("sandbox-staged-readiness").textContent).toBe(
    "This create takes about 1 minute.",
  );
  return composer;
}

beforeEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  localStorage.removeItem(LANDING_DRAFT_PERSIST_KEY);
  host.recordedHostRequests.length = 0;
  disposeAttachments = [];
  resetNegotiatedManifests();
});

afterEach(() => {
  for (const dispose of disposeAttachments) dispose();
  disposeAttachments = [];
  host.binding = null;
  host.originClient = null;
  host.environments = [];
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  localStorage.removeItem(LANDING_DRAFT_PERSIST_KEY);
  resetNegotiatedManifests();
  vi.restoreAllMocks();
});

// The host here is an automation sandbox: its guest and phase report ready, and
// it rejects environment.status as unsupported, so a send goes as main hands it.
describe("a restored setup draft sent from the landing composer", () => {
  it("does not hand off after same-user re-entry while staged readiness is held", async () => {
    const attachment = await installAccount("user-a", "user-a");
    const sandbox = installSandboxApi(attachment.auth, {
      creates: [
        {
          id: SECOND_SANDBOX_ID,
          acceptedState: "awake",
          listedState: "awake",
        },
      ],
      makePlacementAvailableOnCreate: 1,
    });
    const readinessStarted = Promise.withResolvers<void>();
    const readiness = Promise.withResolvers<{
      readonly data: null;
      readonly isError: true;
    }>();
    host.authUserRefetch.mockImplementation(() => {
      readinessStarted.resolve();
      return readiness.promise;
    });
    setComposerPlacementUnavailable(true);
    const ownKey = installSetupDraft({
      id: DRAFT_ID,
      origin: null,
      stage: PERSONAL_NEW,
      closed: false,
    });
    const composer = mountComposerWithHostBinding(
      DRAFT_ID,
      null,
      attachment.binding,
    );
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)?.phase).toBe("staged"),
    );
    await prepareComposerContent();

    const createStarted = Promise.withResolvers<void>();
    createEpic.mockImplementation(() => {
      createStarted.resolve();
      return Promise.resolve({ roomInfo: null });
    });
    let allowPostReadPressCheck = false;
    const postReadPressCheck = Promise.withResolvers<void>();
    const capturedPress = Promise.withResolvers<WritePress>();
    let pressForGuard: WritePress | null = null;
    const originalWritePressEnded = writePressModule.writePressEnded;
    vi.spyOn(writePressModule, "writePressEnded").mockImplementation(
      (press: WritePress) => {
        if (pressForGuard === null) {
          pressForGuard = press;
          capturedPress.resolve(press);
        }
        const ended = originalWritePressEnded(press);
        if (allowPostReadPressCheck && press === pressForGuard && ended)
          postReadPressCheck.resolve();
        return ended;
      },
    );

    await clickComposerSend();
    await readinessStarted.promise;
    const originalPress = await capturedPress.promise;
    expect(originalPress.signIn).not.toBeNull();
    expect(sandbox.createRequests).toEqual([]);
    expect(Object.values(usePendingSandboxSendStore.getState().sends)).toEqual(
      [],
    );

    await act(async () => {
      await attachment.signInAs("user-a", "setup-draft-token-user-a-next");
    });
    expect(originalPress.signIn?.isCurrent()).toBe(false);
    allowPostReadPressCheck = true;
    await act(async () => {
      readiness.resolve({ data: null, isError: true });
      await readiness.promise;
    });
    const completion = await Promise.race([
      postReadPressCheck.promise.then(() => "press-check" as const),
      createStarted.promise.then(() => "create" as const),
    ]);
    expect(completion).toBe("press-check");

    expect(sandbox.createRequests).toEqual([]);
    expect(Object.values(usePendingSandboxSendStore.getState().sends)).toEqual(
      [],
    );
    expect(readStagedSandbox(ownKey)).toMatchObject({
      phase: "staged",
      target: PERSONAL_NEW,
      sendTaken: false,
    });
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === DRAFT_ID)
        ?.content,
    ).toEqual(TYPED);
    composer.unmount();
  });

  it("hands off staged readiness when the original sign-in remains current", async () => {
    const attachment = await installAccount("user-a", "user-a");
    const sandbox = installSandboxApi(attachment.auth, {
      creates: [
        {
          id: SECOND_SANDBOX_ID,
          acceptedState: "awake",
          listedState: "awake",
        },
      ],
      makePlacementAvailableOnCreate: 1,
    });
    const readinessStarted = Promise.withResolvers<void>();
    const readiness = Promise.withResolvers<{
      readonly data: null;
      readonly isError: true;
    }>();
    host.authUserRefetch.mockImplementation(() => {
      readinessStarted.resolve();
      return readiness.promise;
    });
    setComposerPlacementUnavailable(true);
    const ownKey = installSetupDraft({
      id: DRAFT_ID,
      origin: null,
      stage: PERSONAL_NEW,
      closed: false,
    });
    const composer = mountComposerWithHostBinding(
      DRAFT_ID,
      null,
      attachment.binding,
    );
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)?.phase).toBe("staged"),
    );
    await prepareComposerContent();

    createEpic.mockResolvedValue({ roomInfo: null });
    const capturedPress = Promise.withResolvers<WritePress>();
    const originalWritePressEnded = writePressModule.writePressEnded;
    vi.spyOn(writePressModule, "writePressEnded").mockImplementation(
      (press: WritePress) => {
        capturedPress.resolve(press);
        return originalWritePressEnded(press);
      },
    );
    await clickComposerSend();
    await readinessStarted.promise;
    const originalPress = await capturedPress.promise;
    expect(originalPress.signIn).not.toBeNull();
    expect(originalPress.signIn?.isCurrent()).toBe(true);
    expect(createEpic).not.toHaveBeenCalled();
    expect(sandbox.createRequests).toEqual([]);

    await act(async () => {
      readiness.resolve({ data: null, isError: true });
      await readiness.promise;
    });

    await waitFor(() => expect(sandbox.createRequests).toHaveLength(1));
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    const createRequest = createEpic.mock.calls[0]?.[0];
    expect(payloadAt(createRequest, ["chat", "hostId"])).toBe(HOST_ID);
    expect(
      payloadAt(createRequest, ["chat", "initialMessage", "content"]),
    ).toEqual(TYPED);
    expect(host.createDispatchHostIds).toEqual([HOST_ID]);
    await waitFor(() => expect(readStagedSandbox(ownKey)).toBeNull());
    composer.unmount();
  });

  it("creates a fresh sandbox after the offer draft is reopened", async () => {
    const {
      attachment,
      composer: firstComposer,
      ownKey,
      sandbox,
    } = await startFailedSetupDraft(DRAFT_ID, ORIGIN);
    act(() => useLandingDraftStore.getState().closeDraft(DRAFT_ID));
    firstComposer.unmount();
    await waitFor(() =>
      expect(sandbox.runSandboxVerb).toHaveBeenCalledTimes(1),
    );
    expect(sandbox.runSandboxVerb).toHaveBeenCalledWith(
      FIRST_SANDBOX_ID,
      "stop",
      null,
      expect.any(Number),
    );

    const reopenedComposer = await reopenSetupDraft(
      DRAFT_ID,
      ownKey,
      attachment.binding,
    );

    await prepareComposerContent();
    await clickComposerSend();
    await waitFor(() => expect(sandbox.createRequests).toHaveLength(2));
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    const createdTaskId = payloadAt(createEpic.mock.calls[0]?.[0], [
      "epic",
      "id",
    ]);
    if (typeof createdTaskId !== "string")
      throw new Error("expected the restored draft's Send to create a task");
    await waitFor(() =>
      expect(
        host.recordedHostRequests.some(
          (entry) => entry.method === "sandboxSetup.recordTaskStarted",
        ),
      ).toBe(true),
    );

    expect(
      sandbox.createRequests.map(({ clientRequestId }) => clientRequestId),
    ).toEqual([expect.any(String), expect.any(String)]);
    expect(sandbox.createRequests[0]?.clientRequestId).not.toBe(
      sandbox.createRequests[1]?.clientRequestId,
    );
    expect(sandbox.runSandboxVerb).toHaveBeenCalledTimes(1);
    await expectSetupTaskRecorded(createdTaskId);
    reopenedComposer.unmount();
  });

  it("restages a null-origin setup draft reopened from Drafts", async () => {
    const attachment = await installAccount("user-a", "user-a");
    const sandbox = installSandboxApi(attachment.auth, {
      creates: [
        {
          id: SECOND_SANDBOX_ID,
          acceptedState: "awake",
          listedState: "awake",
        },
      ],
      makePlacementAvailableOnCreate: 1,
    });
    createEpic.mockResolvedValue({ roomInfo: null });
    const ownKey = installSetupDraft({
      id: DRAFT_ID,
      origin: null,
      stage: PERSONAL_NEW,
      closed: true,
    });

    setComposerPlacementUnavailable(true);
    act(() => useLandingDraftStore.getState().openDraft(DRAFT_ID));
    const composer = mountComposerWithHostBinding(
      DRAFT_ID,
      null,
      attachment.binding,
    );
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)).toMatchObject({
        phase: "staged",
        target: PERSONAL_NEW,
        createdSandboxId: null,
      }),
    );
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    expect(screen.getByTestId("sandbox-staged-readiness")).toBeDefined();

    await prepareComposerContent();
    await clickComposerSend();
    await waitFor(() => expect(sandbox.createRequests).toHaveLength(1));
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    expect(sandbox.runSandboxVerb).not.toHaveBeenCalled();
    expect(host.recordedHostRequests).toEqual([]);
    composer.unmount();
  });

  it("recreates the sandbox after a reload and keeps the old sandbox on its idle timer", async () => {
    const { attachment, composer, ownKey, sandbox } =
      await startFailedSetupDraft(DRAFT_ID, ORIGIN);
    composer.unmount();
    await simulateWindowReload(DRAFT_ID);

    const reopenedComposer = await reopenSetupDraft(
      DRAFT_ID,
      ownKey,
      attachment.binding,
    );
    await prepareComposerContent();
    await clickComposerSend();
    await waitFor(() => expect(sandbox.createRequests).toHaveLength(2));
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));

    const createdTaskId = payloadAt(createEpic.mock.calls[0]?.[0], [
      "epic",
      "id",
    ]);
    if (typeof createdTaskId !== "string")
      throw new Error("expected the reloaded draft's Send to create a task");
    expect(sandbox.createRequests[0]?.clientRequestId).not.toBe(
      sandbox.createRequests[1]?.clientRequestId,
    );
    expect(sandbox.runSandboxVerb).not.toHaveBeenCalled();
    await expectSetupTaskRecorded(createdTaskId);
    reopenedComposer.unmount();
  });

  it("restages the opener's target for another account when clearAll removes the draft stage", async () => {
    const accountA = await installAccount("user-a", "user-a");
    installSandboxApi(accountA.auth, {
      creates: [],
      makePlacementAvailableOnCreate: null,
    });
    const ownKey = installSetupDraft({
      id: DRAFT_ID,
      origin: ORIGIN,
      stage: PERSONAL_NEW,
      closed: false,
    });
    const composer = mountComposerWithHostBinding(
      DRAFT_ID,
      null,
      accountA.binding,
    );
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)?.phase).toBe("staged"),
    );
    await act(async () => {
      await useStagedSandboxStore
        .getState()
        .pick(ownKey, EXISTING_PICK, HOST_ID);
    });
    await waitFor(() =>
      expect(
        useLandingDraftStore.getState().drafts[0]?.sandboxSetupStage?.picked,
      ).toMatchObject({ target: EXISTING_PICK, userId: "user-a" }),
    );

    const picked =
      useLandingDraftStore.getState().drafts[0]?.sandboxSetupStage?.picked;
    if (!picked) throw new Error("expected the selected setup sandbox");
    const accountB = await installAccount("user-b", "user-a");
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    // A separately installed draft may carry a pick made by another person.
    act(() => {
      installSetupDraft({
        id: DRAFT_ID,
        origin: ORIGIN,
        stage: PERSONAL_NEW,
        closed: false,
        picked,
      });
    });
    const sandboxB = installSandboxApi(accountB.auth, {
      creates: [
        {
          id: SECOND_SANDBOX_ID,
          acceptedState: "awake",
          listedState: "awake",
        },
      ],
      makePlacementAvailableOnCreate: 1,
    });
    createEpic.mockResolvedValue({ roomInfo: null });
    setComposerPlacementUnavailable(true);
    act(() => useStagedSandboxStore.getState().clearAll());
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)).toMatchObject({
        phase: "staged",
        target: PERSONAL_NEW,
        createdSandboxId: null,
      }),
    );

    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await prepareComposerContent();
    await clickComposerSend();
    await waitFor(() => expect(sandboxB.createRequests).toHaveLength(1));
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    expect(sandboxB.createRequests[0]?.clientRequestId).toEqual(
      expect.any(String),
    );
    expect(host.recordedHostRequests).toEqual([]);
    composer.unmount();
  });

  it("sends ordinarily after the person picks the computer", async () => {
    const attachment = await installAccount("user-a", "user-a");
    const sandbox = installSandboxApi(attachment.auth, {
      creates: [],
      makePlacementAvailableOnCreate: null,
    });
    createEpic.mockResolvedValue({ roomInfo: null });
    const ownKey = installSetupDraft({
      id: DRAFT_ID,
      origin: ORIGIN,
      stage: PERSONAL_NEW,
      closed: false,
    });
    const composer = mountComposer(DRAFT_ID, null);
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)?.phase).toBe("staged"),
    );
    await act(async () => {
      await useStagedSandboxStore.getState().pick(ownKey, null, HOST_ID);
    });
    await waitFor(() =>
      expect(
        useLandingDraftStore.getState().drafts[0]?.sandboxSetupStage,
      ).toBeUndefined(),
    );

    setComposerPlacementUnavailable(false);
    await prepareComposerContent();
    await clickComposerSend();
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    expect(sandbox.createRequests).toEqual([]);
    expect(host.recordedHostRequests).toEqual([]);
    composer.unmount();
  });

  it("keeps a picked existing sandbox through reload and refuses when it is gone", async () => {
    const attachment = await installAccount("user-a", "user-a");
    const sandbox = installSandboxApi(attachment.auth, {
      creates: [],
      makePlacementAvailableOnCreate: null,
    });
    const ownKey = installSetupDraft({
      id: DRAFT_ID,
      origin: ORIGIN,
      stage: PERSONAL_NEW,
      closed: false,
    });
    const firstComposer = mountComposer(DRAFT_ID, null);
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)?.phase).toBe("staged"),
    );
    await act(async () => {
      await useStagedSandboxStore
        .getState()
        .pick(ownKey, EXISTING_PICK, HOST_ID);
    });
    await waitFor(() =>
      expect(
        useLandingDraftStore.getState().drafts[0]?.sandboxSetupStage?.picked,
      ).toMatchObject({ target: EXISTING_PICK, userId: "user-a" }),
    );
    firstComposer.unmount();
    await simulateWindowReload(DRAFT_ID);

    const reopenedComposer = mountComposer(DRAFT_ID, null);
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)).toMatchObject({
        phase: "staged",
        target: EXISTING_PICK,
      }),
    );
    setComposerPlacementUnavailable(true);
    await prepareComposerContent();
    await clickComposerSend();
    // A sandbox missing from the list has no price here, so Send asks first.
    expect(
      (await screen.findByTestId("sandbox-wake-offer")).textContent,
    ).toContain("Its price isn't known here.");
    expect(sandbox.runSandboxVerb).not.toHaveBeenCalled();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 501);
    await clickComposerSend();
    clock.mockRestore();
    await waitFor(() =>
      expect(screen.getByTestId("sandbox-setup-line").textContent).toContain(
        "Couldn't resume picked sandbox",
      ),
    );
    expect(readStagedSandbox(ownKey)?.target).toEqual(EXISTING_PICK);
    expect(sandbox.createRequests).toEqual([]);
    expect(createEpic).not.toHaveBeenCalled();
    reopenedComposer.unmount();
  });

  it("sends a closed setup draft reopened from Drafts as a second setup task", async () => {
    const attachment = await installAccount("user-a", "user-a");
    const sandbox = installSandboxApi(attachment.auth, {
      creates: [
        {
          id: SECOND_SANDBOX_ID,
          acceptedState: "awake",
          listedState: "awake",
        },
      ],
      makePlacementAvailableOnCreate: 1,
    });
    createEpic.mockResolvedValue({ roomInfo: null });
    const ownKey = installSetupDraft({
      id: DRAFT_ID,
      origin: ORIGIN,
      stage: PERSONAL_NEW,
      closed: true,
    });
    setComposerPlacementUnavailable(true);
    act(() => useLandingDraftStore.getState().openDraft(DRAFT_ID));
    const composer = mountComposerWithHostBinding(
      DRAFT_ID,
      null,
      attachment.binding,
    );
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(ownKey)?.phase).toBe("staged"),
    );
    await prepareComposerContent();
    await clickComposerSend();
    await waitFor(() => expect(sandbox.createRequests).toHaveLength(1));
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));

    const createdTaskId = payloadAt(createEpic.mock.calls[0]?.[0], [
      "epic",
      "id",
    ]);
    if (typeof createdTaskId !== "string")
      throw new Error("expected the closed draft's Send to create a task");
    expect(createdTaskId).not.toBe(ORIGIN.epicId);
    await expectSetupTaskRecorded(createdTaskId);
    composer.unmount();
  });

  it("uses the opener target after an unconfirmed setup send returns across accounts", async () => {
    const {
      composer,
      ownKey,
      sandbox: sandboxA,
      sandboxSetupOrigin,
      sandboxSetupStage,
    } = await startFailedSetupDraft(DRAFT_ID, ORIGIN);
    const pendingId = handPendingSandboxSend({
      fromSurfaceKey: ownKey,
      epicId: ORIGIN.epicId,
      request: { kind: "chat", parentId: null, placement: null },
      content: TYPED,
      sandboxSetupOrigin,
      sandboxSetupStage,
      text: "Set up this environment.",
      settings: pickedRunSettings(toolbar().getState()),
      epicConfirmed: false,
      now: 10,
    });
    if (pendingId === null)
      throw new Error("expected the failed setup send to enter give-back");
    const returned = returnPendingSandboxSendOnItsSandbox(pendingId);
    if (returned.kind !== "landing-draft")
      throw new Error("expected the unconfirmed setup send to create a draft");
    const returnedDraftId = returned.draftId;
    const returnedDraft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === returnedDraftId);
    expect(returnedDraft).toMatchObject({
      closed: true,
      sandboxSetupOrigin,
      sandboxSetupStage,
      returnedSandbox: {
        target: {
          kind: "existing",
          sandboxId: FIRST_SANDBOX_ID,
        },
        userId: "user-a",
      },
    });
    const verbsAfterGiveBack = sandboxA.runSandboxVerb.mock.calls.length;
    composer.unmount();

    const accountB = await installAccount("user-b", "user-a");
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    if (!returnedDraft?.returnedSandbox)
      throw new Error("expected the given-back draft to retain its sandbox");
    installSetupDraft({
      id: returnedDraftId,
      origin: ORIGIN,
      stage: PERSONAL_NEW,
      closed: true,
      returnedSandbox: returnedDraft.returnedSandbox,
    });
    const sandboxB = installSandboxApi(accountB.auth, {
      creates: [
        {
          id: SECOND_SANDBOX_ID,
          acceptedState: "awake",
          listedState: "awake",
        },
      ],
      makePlacementAvailableOnCreate: 1,
    });
    createEpic.mockClear();
    host.recordedHostRequests.length = 0;
    setComposerPlacementUnavailable(true);
    act(() => useLandingDraftStore.getState().openDraft(returnedDraftId));
    const returnedOwnKey = landingDraftOwnSurfaceKey(returnedDraftId);
    const returnedComposer = mountComposerWithHostBinding(
      returnedDraftId,
      null,
      accountB.binding,
    );
    act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
    await waitFor(() =>
      expect(readStagedSandbox(returnedOwnKey)).toMatchObject({
        phase: "staged",
        target: PERSONAL_NEW,
        createdSandboxId: null,
      }),
    );
    await prepareComposerContent();
    await clickComposerSend();
    await waitFor(() => expect(sandboxB.createRequests).toHaveLength(1));
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    expect(sandboxB.createRequests[0]?.clientRequestId).not.toBe(
      sandboxA.createRequests[0]?.clientRequestId,
    );
    expect(sandboxA.createRequests).toHaveLength(1);
    expect(sandboxA.runSandboxVerb).toHaveBeenCalledTimes(verbsAfterGiveBack);
    expect(host.recordedHostRequests).toEqual([]);
    returnedComposer.unmount();
  });
});
