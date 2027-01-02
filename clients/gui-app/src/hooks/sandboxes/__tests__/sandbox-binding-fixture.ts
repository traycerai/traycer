import type { StagedSandboxRunDeps } from "@/lib/sandboxes/staged-sandbox-run";
import { vi, type Mock } from "vitest";
import type { AuthService, ChosenSignIn } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import type {
  SandboxAutomationFetchResult,
  SandboxAutomationOpenFetchResult,
  SandboxCancelWakeFetchResult,
  SandboxControlFailure,
  SandboxCreateFetchResult,
  SandboxDestroyGuard,
  SandboxFetchResult,
  SandboxListFetchResult,
  SandboxVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxPatchRequest,
} from "@traycer/protocol/host/sandbox-control";

type ListSandboxes = () => Promise<SandboxListFetchResult>;
type GetSandbox = (sandboxId: string) => Promise<SandboxFetchResult>;
type CreateSandbox = (
  request: SandboxCreateRequest,
) => Promise<SandboxCreateFetchResult>;
type RunSandboxVerb = AuthService["runSandboxVerb"];
type GetSandboxAutomation = (
  environmentId: string | null,
) => Promise<SandboxAutomationFetchResult>;
type OpenSandboxAutomation = (
  target: SandboxAutomationOpenTarget | null,
) => Promise<SandboxAutomationOpenFetchResult>;
type DestroySandbox = (
  sandboxId: string,
  onlyIfIdle: SandboxDestroyGuard,
  answerOnceRecorded: boolean | void,
) => Promise<SandboxVerbFetchResult>;
type PatchSandbox = (
  sandboxId: string,
  request: SandboxPatchRequest,
) => Promise<SandboxVerbFetchResult>;
type KeepSandbox = (sandboxId: string) => Promise<SandboxVerbFetchResult>;

type StagedSandboxAuth = StagedSandboxRunDeps["auth"];

/** The AuthService methods used by staged runs, sandbox mutations and tab-open wake. */
export interface FakeSandboxAuth extends StagedSandboxAuth {
  readonly getSandboxBookings: Mock<AuthService["getSandboxBookings"]>;
  readonly getSandboxBookingOffers: Mock<
    AuthService["getSandboxBookingOffers"]
  >;
  readonly chosenSignIn: () => ChosenSignIn;
  readonly signInCurrent: (chosen: ChosenSignIn) => boolean;
  readonly supportsCapacityWait: Mock<() => boolean>;
  readonly cancelSandboxWake: Mock<
    (
      sandboxId: string,
      operationId: string,
    ) => Promise<SandboxCancelWakeFetchResult>
  >;
  readonly getTeamEnvironment: Mock<
    (teamId: string) => Promise<TeamEnvironmentFetchResult>
  >;
  readonly listSandboxes: Mock<ListSandboxes>;
  readonly getSandbox: Mock<GetSandbox>;
  readonly createSandbox: Mock<CreateSandbox>;
  readonly runSandboxVerb: Mock<RunSandboxVerb>;
  readonly destroySandbox: Mock<DestroySandbox>;
  readonly patchSandbox: Mock<PatchSandbox>;
  readonly keepSandbox: Mock<KeepSandbox>;
  readonly getSandboxAutomation: Mock<GetSandboxAutomation>;
  readonly openSandboxAutomation: Mock<OpenSandboxAutomation>;
}

export interface FakeSandboxBinding {
  /**
   * The fake's sign-in, which follows the auth store's account. A test that
   * ends a sign-in without changing the account (A to B to A) advances
   * `accountGeneration`, as the auth service does.
   */
  readonly signIn: { accountGeneration: number };
  readonly auth: FakeSandboxAuth;
  readonly directory: {
    readonly refresh: Mock<() => void>;
    readonly refreshAfterJoinedMiss: StagedSandboxRunDeps["directory"]["refreshAfterJoinedMiss"];
    /** A wake reads the host's sandbox facts (a team's asks first); none by default. */
    readonly findById: Mock<(hostId: string) => HostDirectoryEntry | null>;
    /** No computer of this machine's own: whether one is unavailable reads it. */
    readonly getLocalHostId: () => string | null;
    readonly getLocalEntry: () => HostDirectoryEntry | null;
    readonly onChange: () => { readonly dispose: () => void };
    readonly isRefreshing: () => boolean;
    readonly onRefreshStateChange: () => { readonly dispose: () => void };
  };
}

export function createFakeSandboxBinding(): FakeSandboxBinding {
  const signIn = { accountGeneration: 0 };
  const userId = (): string | null =>
    useAuthStore.getState().contextMetadata?.userId ?? null;
  return {
    signIn,
    auth: {
      chosenSignIn: () => ({
        identityGeneration: 0,
        accountGeneration: signIn.accountGeneration,
        sessionFamily: null,
        userId: userId(),
      }),
      signInCurrent: (chosen) =>
        chosen.accountGeneration === signIn.accountGeneration &&
        chosen.userId === userId(),
      supportsCapacityWait: vi.fn(() => false),
      cancelSandboxWake: vi.fn<
        (
          sandboxId: string,
          operationId: string,
        ) => Promise<SandboxCancelWakeFetchResult>
      >(() => Promise.resolve({ kind: "ok" })),
      getAccountGeneration: () => 0,
      getSandboxBookings: vi.fn<AuthService["getSandboxBookings"]>(() =>
        Promise.resolve({ kind: "ok", bookings: [] }),
      ),
      getSandboxBookingOffers: vi.fn<AuthService["getSandboxBookingOffers"]>(
        () => Promise.resolve({ kind: "ok", offers: [] }),
      ),
      getSandboxCatalogue: () =>
        Promise.resolve({ kind: "ok", catalogue: { providers: [] } }),
      getTeamEnvironment: vi.fn<
        (teamId: string) => Promise<TeamEnvironmentFetchResult>
      >(() => Promise.resolve({ kind: "not-a-member" })),
      listSandboxes: vi.fn<ListSandboxes>(() =>
        Promise.resolve({ kind: "ok", response: { sandboxes: [] } }),
      ),
      // A fake that holds no such row: the server's answer for one the
      // viewer cannot read, which is also its answer for one that never existed.
      getSandbox: vi.fn<GetSandbox>(() =>
        Promise.resolve(refusal(404, "sandbox_not_found")),
      ),
      createSandbox: vi.fn<CreateSandbox>(() =>
        Promise.resolve({
          kind: "network-error",
          detail: "createSandbox was not scripted",
        }),
      ),
      runSandboxVerb: vi.fn<RunSandboxVerb>(() =>
        Promise.resolve({ kind: "ok", settled: true, state: null }),
      ),
      destroySandbox: vi.fn<DestroySandbox>(() =>
        Promise.resolve({ kind: "ok", settled: true }),
      ),
      patchSandbox: vi.fn<PatchSandbox>(() =>
        Promise.resolve({ kind: "ok", settled: true }),
      ),
      keepSandbox: vi.fn<KeepSandbox>(() =>
        Promise.resolve({ kind: "ok", settled: true }),
      ),
      getSandboxAutomation: vi.fn<GetSandboxAutomation>(() =>
        Promise.resolve({
          kind: "ok",
          automation: { available: false, sandbox: null, pods: [] },
        }),
      ),
      openSandboxAutomation: vi.fn<OpenSandboxAutomation>(() =>
        Promise.resolve({
          kind: "network-error",
          detail: "openSandboxAutomation was not scripted",
        }),
      ),
    },
    directory: {
      refresh: vi.fn<() => void>(),
      refreshAfterJoinedMiss: () => undefined,
      findById: vi.fn<(hostId: string) => HostDirectoryEntry | null>(
        () => null,
      ),
      getLocalHostId: () => null,
      getLocalEntry: () => null,
      onChange: () => ({ dispose: () => undefined }),
      isRefreshing: () => false,
      onRefreshStateChange: () => ({ dispose: () => undefined }),
    },
  };
}

/** A typed refusal as the shared client hands it back. */
export function refusal(
  status: number,
  code: string,
): Extract<SandboxControlFailure, { kind: "refused" }> {
  return {
    kind: "refused",
    status,
    code,
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}
