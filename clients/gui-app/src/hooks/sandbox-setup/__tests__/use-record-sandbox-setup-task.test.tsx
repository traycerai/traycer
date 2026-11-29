import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  sandboxSetupEpicId,
  sandboxSetupEnvironmentId,
  sandboxSetupRepository,
  sandboxSetupSetupEpicId,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import type { DraftDocument } from "@traycer/protocol/host";
import { useRecordSandboxSetupTask } from "../use-record-sandbox-setup-task";
import { forkLandingDraftInPlace } from "@/lib/drafts/landing-draft-fork";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  adoptLandingDraft,
  applyLandingHostDocument,
  emptyLandingDraftWorkspaceSnapshot,
  landingDraftRememberSynced,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";

interface TestHostEntry {
  readonly hostId: string;
  readonly label: string;
  readonly kind: "local";
  readonly websocketUrl: string;
  readonly version: string;
  readonly transportDialability: "dialable";
}

interface TestHostClient {
  getRequestContext(): object;
  getRequestContextUserId(): string;
  createRequester(target: TestHostEntry): {
    readonly requestWithSignalRequiringHostMethodVersion: (
      method: string,
      params: unknown,
    ) => Promise<unknown>;
  };
}

interface TestBinding {
  readonly auth: {
    environmentCloud(): { readonly onOriginSignIn: () => boolean };
  };
  readonly directory: {
    findById(hostId: string): TestHostEntry | null;
  };
}

const state = vi.hoisted<{
  environments: Array<{
    readonly environmentId: string;
    readonly ownerKind: "user" | "organization";
    readonly ownerId: string;
  }>;
  requestedHostIds: string[];
  originSignIn: Mock<() => boolean>;
  recordRequest: Mock<(method: string, params: unknown) => Promise<unknown>>;
  binding: TestBinding | null;
  client: TestHostClient | null;
  toastFromHostError: Mock<(error: unknown, fallback: string) => void>;
}>(() => ({
  environments: [] as Array<{
    readonly environmentId: string;
    readonly ownerKind: "user" | "organization";
    readonly ownerId: string;
  }>,
  requestedHostIds: [] as string[],
  originSignIn: vi.fn<() => boolean>(),
  recordRequest: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
  binding: null,
  client: null,
  toastFromHostError: vi.fn<(error: unknown, fallback: string) => void>(),
}));

vi.mock("@/lib/host-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host-error-toast")>()),
  toastFromHostError: state.toastFromHostError,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => state.binding,
}));

vi.mock("@/lib/host/runtime", () => ({
  useOptionalHostClient: () => state.client,
}));

vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: state.environments },
  }),
}));

const ORIGIN = {
  hostId: "origin-host",
  epicId: sandboxSetupEpicId,
  environmentId: sandboxSetupEnvironmentId,
  repository: sandboxSetupRepository,
};
const DRAFT_ID = "origin-draft";
const PERSONAL_TARGET = {
  kind: "new" as const,
  configuration: { kind: "personal" as const },
  shape: {
    os: "linux" as const,
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "",
  wakeString: null,
};
const STAGE: StagedSandbox = {
  target: PERSONAL_TARGET,
  phase: "staged",
  clientRequestId: null,
  ownerId: null,
  createdSandboxId: null,
  createdHostId: null,
  startedAt: null,
  step: "creating",
  stepAt: null,
  failure: null,
  terminalLaunch: null,
  openTerminal: false,
  sendTaken: false,
};

function queryWrapper(queryClient: QueryClient) {
  return function QueryWrapper(props: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

const ORIGIN_DRAFT_CONTENT = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Set up" }] }],
};

function installOriginDraft(): void {
  const installed = useLandingDraftStore.getState().installLandingDraft({
    id: DRAFT_ID,
    content: ORIGIN_DRAFT_CONTENT,
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    composerMode: "chat",
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    sandboxSetupOrigin: ORIGIN,
    durability: "in-memory",
  });
  if (!installed) throw new Error("expected the setup-origin draft to install");
}

function configureOriginHost(): void {
  state.originSignIn.mockReset();
  state.originSignIn.mockReturnValue(true);
  state.recordRequest.mockReset();
  state.recordRequest.mockResolvedValue({ recorded: true });
  state.requestedHostIds.length = 0;
  state.toastFromHostError.mockReset();
  const host: TestHostEntry = {
    hostId: ORIGIN.hostId,
    label: "Origin host",
    kind: "local" as const,
    websocketUrl: "ws://127.0.0.1:4800/rpc",
    version: "test",
    transportDialability: "dialable" as const,
  };
  state.binding = {
    auth: {
      environmentCloud: () => ({ onOriginSignIn: state.originSignIn }),
    },
    directory: {
      findById: (hostId: string) => (hostId === host.hostId ? host : null),
    },
  };
  state.client = {
    getRequestContext: () =>
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "sandbox-setup-test-token",
      }),
    getRequestContextUserId: () => "viewer-1",
    createRequester: (target: TestHostEntry) => {
      state.requestedHostIds.push(target.hostId);
      return {
        requestWithSignalRequiringHostMethodVersion: state.recordRequest,
      };
    },
  };
}

beforeEach(() => {
  recordNegotiatedHostManifest(ORIGIN.hostId, {
    "sandboxSetup.recordTaskStarted": { major: 1, minor: 0 },
  });
  state.environments = [
    {
      environmentId: ORIGIN.environmentId,
      ownerKind: "user",
      ownerId: "viewer-1",
    },
  ];
  configureOriginHost();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer-1", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer-1", username: "Viewer" },
      [],
    );
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  useAuthStore.getState().setSignedOut();
});

/** Starts the setup task from `draftId` and waits for its origin record. */
async function expectOriginRecordedFrom(draftId: string): Promise<void> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const { result } = renderHook(() => useRecordSandboxSetupTask(draftId), {
    wrapper: queryWrapper(queryClient),
  });
  const onCreated = result.current(STAGE);

  expect(onCreated).toBeTypeOf("function");
  if (onCreated === undefined)
    throw new Error(
      "expected an origin record callback for the matching stage",
    );
  act(() => onCreated(sandboxSetupSetupEpicId));

  await waitFor(() => {
    expect(state.recordRequest).toHaveBeenCalledWith(
      "sandboxSetup.recordTaskStarted",
      {
        epicId: ORIGIN.epicId,
        repository: ORIGIN.repository,
        setupEpicId: sandboxSetupSetupEpicId,
      },
      undefined,
      {
        method: "sandboxSetup.recordTaskStarted",
        version: { major: 1, minor: 0 },
      },
    );
  });
  queryClient.clear();
}

/** The host's copy of the offered draft, as a session bootstrap lists it. */
function originDraftHostDocument(): DraftDocument {
  return {
    draftId: DRAFT_ID,
    kind: "landing",
    target: { epicId: null, chatId: null, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: ORIGIN.hostId,
    origin: "own",
    adoption: { state: "adopted", hostId: ORIGIN.hostId },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: ORIGIN_DRAFT_CONTENT,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

describe("useRecordSandboxSetupTask", () => {
  it("records the exact origin against the created setup task after the callback is invoked", async () => {
    installOriginDraft();
    await expectOriginRecordedFrom(DRAFT_ID);
    expect(state.originSignIn).toHaveBeenCalledOnce();
    expect(state.requestedHostIds).toEqual([ORIGIN.hostId]);
  });

  it("records the origin against a task started from the draft's fork", async () => {
    installOriginDraft();
    const forkId = forkLandingDraftInPlace(DRAFT_ID, () => undefined);
    if (forkId === null) throw new Error("expected the setup draft to fork");
    await expectOriginRecordedFrom(forkId);
  });

  it("records the origin after the host's copy of the published draft is applied", async () => {
    installOriginDraft();
    adoptLandingDraft(DRAFT_ID, ORIGIN.hostId);
    landingDraftRememberSynced(DRAFT_ID, 1, 1, ORIGIN.hostId);
    expect(
      applyLandingHostDocument(originDraftHostDocument(), ORIGIN_DRAFT_CONTENT),
    ).toBe(true);
    await expectOriginRecordedFrom(DRAFT_ID);
  });

  it("tells the person when linking the created task to its setup fails", async () => {
    installOriginDraft();
    state.recordRequest.mockRejectedValue(
      new Error("origin host refused the record"),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(() => useRecordSandboxSetupTask(DRAFT_ID), {
      wrapper: queryWrapper(queryClient),
    });
    const onCreated = result.current(STAGE);
    if (onCreated === undefined)
      throw new Error(
        "expected an origin record callback for the matching stage",
      );
    act(() => onCreated(sandboxSetupSetupEpicId));

    await waitFor(() =>
      expect(state.toastFromHostError).toHaveBeenCalledExactlyOnceWith(
        expect.any(Error),
        "Could not save setup.",
      ),
    );
    queryClient.clear();
  });

  it("does not record a link when only another host advertises the method", () => {
    recordNegotiatedHostManifest(ORIGIN.hostId, {});
    recordNegotiatedHostManifest("setup-host", {
      "sandboxSetup.recordTaskStarted": { major: 1, minor: 0 },
    });
    installOriginDraft();
    const queryClient = new QueryClient();
    const { result } = renderHook(() => useRecordSandboxSetupTask(DRAFT_ID), {
      wrapper: queryWrapper(queryClient),
    });

    expect(result.current(STAGE)).toBeUndefined();
    expect(state.recordRequest).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it("does not issue the origin record when the staged environment differs from the offered draft", () => {
    installOriginDraft();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const mismatchedStage: StagedSandbox = {
      ...STAGE,
      target: {
        ...PERSONAL_TARGET,
        configuration: { kind: "personal" },
      },
    };
    state.environments = [
      {
        environmentId: "another-environment",
        ownerKind: "user",
        ownerId: "viewer-1",
      },
    ];
    const { result } = renderHook(() => useRecordSandboxSetupTask(DRAFT_ID), {
      wrapper: queryWrapper(queryClient),
    });

    expect(result.current(mismatchedStage)).toBeUndefined();
    expect(state.originSignIn).not.toHaveBeenCalled();
    expect(state.requestedHostIds).toEqual([]);
    queryClient.clear();
  });
});
