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
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { sandboxSetupSetupEpicId } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import { useRecordSandboxSetupTask } from "../use-record-sandbox-setup-task";
import {
  installSetupOriginDraft,
  SETUP_ORIGIN as ORIGIN,
  setupOriginBinding,
  setupOriginClient,
  type SetupOriginBinding,
  type SetupOriginClient,
  type SetupOriginEnvironment,
  type SetupOriginRecordRequest,
} from "./sandbox-setup-origin-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";

const state = vi.hoisted<{
  environments: SetupOriginEnvironment[];
  requestedHostIds: string[];
  originSignIn: Mock<() => boolean>;
  recordRequest: Mock<SetupOriginRecordRequest>;
  binding: SetupOriginBinding | null;
  client: SetupOriginClient | null;
  toastFromHostError: Mock<(error: unknown, fallback: string) => void>;
}>(() => ({
  environments: [] as SetupOriginEnvironment[],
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
  useHostBinding: () => null,
  useOptionalHostClient: () => state.client,
}));

vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: state.environments },
  }),
}));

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
  handedOffSandboxId: null,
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

function configureOriginHost(): void {
  state.originSignIn.mockReset();
  state.originSignIn.mockReturnValue(true);
  state.recordRequest.mockReset();
  state.recordRequest.mockResolvedValue({ recorded: true });
  state.requestedHostIds.length = 0;
  state.toastFromHostError.mockReset();
  state.binding = setupOriginBinding(state.originSignIn);
  state.client = setupOriginClient(
    "viewer-1",
    state.recordRequest,
    state.requestedHostIds,
  );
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
  useAuthStore.getState().setSignedOut();
});

describe("useRecordSandboxSetupTask", () => {
  it("records the exact origin against the created setup task after the callback is invoked", async () => {
    installSetupOriginDraft(DRAFT_ID, ORIGIN);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(() => useRecordSandboxSetupTask(DRAFT_ID), {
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
    expect(state.originSignIn).toHaveBeenCalledOnce();
    expect(state.requestedHostIds).toEqual([ORIGIN.hostId]);
    queryClient.clear();
  });

  it("tells the person when linking the created task to its setup fails", async () => {
    installSetupOriginDraft(DRAFT_ID, ORIGIN);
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
    installSetupOriginDraft(DRAFT_ID, ORIGIN);
    const queryClient = new QueryClient();
    const { result } = renderHook(() => useRecordSandboxSetupTask(DRAFT_ID), {
      wrapper: queryWrapper(queryClient),
    });

    expect(result.current(STAGE)).toBeUndefined();
    expect(state.recordRequest).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it("does not issue the origin record when the staged environment differs from the offered draft", () => {
    installSetupOriginDraft(DRAFT_ID, ORIGIN);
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
