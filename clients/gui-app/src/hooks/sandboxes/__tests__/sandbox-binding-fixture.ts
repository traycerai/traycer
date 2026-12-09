import type { ChosenSignIn } from "@/lib/auth/auth-service";
import type { StagedSandboxRunDeps } from "@/lib/sandboxes/staged-sandbox-run";
import { vi, type Mock } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import type {
  SandboxAutomationFetchResult,
  SandboxAutomationOpenFetchResult,
  SandboxControlFailure,
  SandboxCreateFetchResult,
  SandboxFetchResult,
  SandboxListFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxAutomationOpenTarget,
  SandboxCreateRequest,
  SandboxLifecycleVerb,
  SandboxPatchRequest,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";

type ListSandboxes = () => Promise<SandboxListFetchResult>;
type GetSandbox = (sandboxId: string) => Promise<SandboxFetchResult>;
type CreateSandbox = (
  request: SandboxCreateRequest,
) => Promise<SandboxCreateFetchResult>;
type RunSandboxVerb = (
  sandboxId: string,
  verb: SandboxLifecycleVerb,
  gesture: SandboxVerbGesture | null,
  timeoutMs: number,
) => Promise<SandboxLifecycleVerbFetchResult>;
type GetSandboxAutomation = (
  environmentId: string | null,
) => Promise<SandboxAutomationFetchResult>;
type OpenSandboxAutomation = (
  target: SandboxAutomationOpenTarget | null,
) => Promise<SandboxAutomationOpenFetchResult>;
type DestroySandbox = (
  sandboxId: string,
  onlyIfIdle: boolean,
) => Promise<SandboxVerbFetchResult>;
type PatchSandbox = (
  sandboxId: string,
  request: SandboxPatchRequest,
) => Promise<SandboxVerbFetchResult>;
type KeepSandbox = (sandboxId: string) => Promise<SandboxVerbFetchResult>;

type StagedSandboxAuth = StagedSandboxRunDeps["auth"];

/** The AuthService methods used by staged runs, sandbox mutations and tab-open wake. */
export interface FakeSandboxAuth extends StagedSandboxAuth {
  /** The sign-in a press takes: one signed-in user, current throughout. */
  readonly chosenSignIn: () => ChosenSignIn;
  readonly isIdentityCurrent: (generation: number) => boolean;
  /** `null` is a build that can reach the control plane; a string is why not. */
  readonly sandboxControlUnavailableReason: Mock<() => string | null>;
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
  readonly auth: FakeSandboxAuth;
  readonly directory: {
    readonly refresh: Mock<() => void>;
    /** A wake reads the host's sandbox facts (a team's asks first); none by default. */
    readonly findById: Mock<(hostId: string) => HostDirectoryEntry | null>;
  };
}

export function createFakeSandboxBinding(): FakeSandboxBinding {
  return {
    auth: {
      chosenSignIn: () => ({ identityGeneration: 1, userId: "user-1" }),
      isIdentityCurrent: (generation) => generation === 1,
      getSandboxSessionGeneration: () => 0,
      getSandboxCatalogue: () =>
        Promise.resolve({ kind: "ok", catalogue: { providers: [] } }),
      sandboxControlUnavailableReason: vi.fn<() => string | null>(() => null),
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
      findById: vi.fn<(hostId: string) => HostDirectoryEntry | null>(
        () => null,
      ),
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
