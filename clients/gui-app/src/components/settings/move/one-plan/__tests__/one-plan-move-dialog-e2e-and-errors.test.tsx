import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  RetryableTransportError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { markMayHaveReachedHost } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  MoveCloudEnvironmentSnapshot,
  MoveDirection,
  MoveOperation,
  MoveStoredTeamSource,
} from "@traycer/protocol/environment/move-plan";
import type { HostEffectiveSettingsSnapshot } from "@traycer/protocol/host/environment/effective-settings-contracts";
import type { EnvironmentMovePersonalProfile } from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { providerState } from "@/components/providers/__tests__/profile-pin-fixtures";
import { needsUpdateSubtitle } from "@/components/settings/environment/environment-picker-model";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import {
  buildEnvironmentClient,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { unavailableSignInRequestAuthService } from "@/lib/auth/__tests__/provider-sign-in-request-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { emptyHostDirectory } from "@/lib/host/__tests__/empty-host-directory-fixture";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostPageTarget } from "@/stores/settings/hosts-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import {
  openMoveDialog,
  useOnePlanMoveStore,
  type MoveDestination,
  type OpenMoveDialogArgs,
} from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useStopNotesStore } from "@/stores/settings/stop-notes-store";
import {
  createFakeEnvironmentCloudAuth,
  createFakeEnvironmentCloudTransport,
  createFakeRunnerHost,
  jsonEnvironmentAnswer,
} from "../../../../../../__tests__/create-fake-runner-host";
import {
  applyPlanOperationsToEffectiveSnapshot,
  buildServerMovePlanResponse,
  fullHostManifest,
  legacyHostManifest,
  makeCloudSnapshot,
  makeEffectiveSnapshot,
  makeEnvironmentDescriptor,
  makeRegisteredHostItem,
  personalDescriptor,
  TEST_ACCEPTANCE_ID,
  TEST_HOST_ID,
  TEST_HOST_NAME,
  TEST_PERSONAL_ENV_ID,
  TEST_TEAM_A_ENV_ID,
  TEST_TEAM_A_ID,
  TEST_TEAM_B_ENV_ID,
  TEST_TEAM_B_ID,
  TEST_USER_ID,
} from "./one-plan-move-test-fixtures";

const TEST_TEAM_C_ID = "44444444-4444-4444-8444-444444444444";
const TEST_TEAM_C_ENV_ID = "env-team-gamma";

const boundary = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    auth: unknown;
    registeredHosts: HostListItem[];
    openedHostTargets: HostPageTarget[];
  } => ({
    client: null,
    auth: null,
    registeredHosts: [],
    openedHostTargets: [],
  }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => unavailableSignInRequestAuthService(),
  useHostBinding: () => ({
    auth: boundary.auth,
    directory: {
      ...emptyHostDirectory(),
      getLocalHostId: () => TEST_HOST_ID,
      getLocalEntry: () => null,
    },
  }),
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useAuthService: () => unavailableSignInRequestAuthService(),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => boundary.client,
  useHostDirectoryEntryForHostId: () => ({
    ...hostEntryFixture(TEST_HOST_ID),
    label: TEST_HOST_NAME,
    version: "1.6.0",
  }),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEST_USER_ID,
}));

vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: { hosts: boundary.registeredHosts },
  }),
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    const readyScope = () =>
      hostScopeFixture({
        status: "ready",
        host: hostScopeOptionFixture({
          hostId: TEST_HOST_ID,
          name: TEST_HOST_NAME,
        }),
      });
    return {
      ...actual,
      useNamedHostScope: () => readyScope(),
      useHostScopeFor: () => readyScope(),
    };
  },
);

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => {
    // use-host-scope and this module import each other. Loading the real
    // host-scope module binds this one to the real useHostScopeFor, which
    // reads a host runtime this file does not provide. The picker only reads
    // the Personal count.
    const membership = {
      hosts: [],
      isMemberAtDispatch: () => false,
      thisComputerUnread: false,
      state: "ready" as const,
      readFailed: false,
      retry: () => undefined,
    };
    return {
      useHostsRunningPersonal: () => membership,
      useHostsRunningConfiguration: () => membership,
      useHostsRunningConfigurationRead: () => ({
        membership,
        listEntryHash: null,
        refusalIdentity: null,
        refusalCount: 0,
      }),
    };
  },
);

vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/settings/hosts-page-store")>();
  return {
    ...actual,
    openHostPage: (target: HostPageTarget) => {
      boundary.openedHostTargets.push(target);
      actual.openHostPage(target);
    },
  };
});

vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: vi.fn(),
}));

interface E2eHarness {
  /** How many times the account's environment list has been read. */
  readonly environmentListReads: () => number;
  readonly plansServed: Array<{
    readonly planId: string;
    readonly planHash: string;
    readonly sharingGeneration: number;
    readonly operations: readonly MoveOperation[];
  }>;
  /** Every move-plan call, including a refusal that served no plan. */
  readonly planCalls: Array<{
    readonly direction: MoveDirection;
    readonly sourceEnvironmentId: string | null;
  }>;
  readonly acceptanceRequests: Array<Record<string, unknown>>;
  readonly executeRequests: Array<Record<string, unknown>>;
  readonly cancelRequests: Array<Record<string, unknown>>;
  readonly setSnapshot: (next: HostEffectiveSettingsSnapshot) => void;
  /** Holds the next acceptance at the transport until `release`. */
  readonly holdAcceptance: () => {
    readonly reached: Promise<void>;
    readonly release: () => void;
  };
}

/**
 * Runs `run` with TanStack's scheduled observer notifications held, so a press
 * made inside it meets no pending state a notification would have drawn, then
 * lets them go.
 */
async function holdingNotifications(run: () => Promise<void>): Promise<void> {
  const held: Array<() => void> = [];
  notifyManager.setScheduler((callback) => {
    held.push(callback);
  });
  try {
    await run();
  } finally {
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    for (const callback of held) callback();
  }
}

function handleE2eMovePlan(
  rawBody: unknown,
  ctx: {
    readonly planIndex: number;
    readonly registeredOwner: HostListItem["owner"];
    readonly environments: readonly EnvironmentDescriptorV11[];
    readonly destSnapshot: MoveCloudEnvironmentSnapshot | null;
    readonly storedSourceTeamSnapshot: MoveStoredTeamSource | null;
    readonly plansServed: Array<{
      readonly planId: string;
      readonly planHash: string;
      readonly sharingGeneration: number;
      readonly operations: readonly MoveOperation[];
    }>;
  },
) {
  const body = rawBody as {
    readonly direction: MoveDirection;
    readonly sourceSnapshot: HostEffectiveSettingsSnapshot | null;
    readonly isThisHost: boolean;
  };
  const owner = ctx.registeredOwner;
  const sourceEnv =
    owner?.kind === "team"
      ? ctx.environments.find(
          (env) => env.kind === "team" && env.ownerId === owner.id,
        )
      : undefined;
  const built = buildServerMovePlanResponse({
    planIndex: ctx.planIndex,
    hostId: TEST_HOST_ID,
    hostName: TEST_HOST_NAME,
    sourceHostOs: "macos",
    direction: body.direction,
    sourceEnvironmentId:
      body.sourceSnapshot?.environmentId ?? sourceEnv?.environmentId ?? null,
    sourceEnvironmentLabel: sourceEnv?.label ?? null,
    sourceTeamId:
      body.sourceSnapshot?.teamId ?? (owner?.kind === "team" ? owner.id : null),
    sourceSnapshot: body.sourceSnapshot,
    destSnapshot: ctx.destSnapshot,
    storedSourceTeamSnapshot: ctx.storedSourceTeamSnapshot,
    isThisHost: body.isThisHost,
    sourceOnline: true,
  });
  ctx.plansServed.push({
    planId: built.response.planId,
    planHash: built.response.planHash,
    sharingGeneration: built.response.sharingGeneration,
    operations: built.operations,
  });
  return jsonEnvironmentAnswer(built.response);
}

function handleE2eMoveAcceptance(
  acceptanceAttempt: number,
  body: Record<string, unknown>,
  acceptanceResponder: (
    attemptNumber: number,
    body: Record<string, unknown>,
  ) => { readonly status: number; readonly body: unknown } | null,
) {
  const custom = acceptanceResponder(acceptanceAttempt, body);
  if (custom !== null) {
    return { status: custom.status, text: JSON.stringify(custom.body) };
  }
  return {
    status: 201,
    text: JSON.stringify({
      acceptanceId: TEST_ACCEPTANCE_ID,
      expiresAt: "2026-12-18T00:10:00.000Z",
      planHash: body.expectedPlanHash,
      requiresExecutableWrite: false,
      commit:
        body.commitNow === true
          ? {
              acceptanceId: TEST_ACCEPTANCE_ID,
              direction: body.direction,
              environmentId: TEST_TEAM_A_ENV_ID,
              targetEnvironmentId: null,
              teamId: TEST_TEAM_A_ID,
              sharingGeneration: 3,
              destRevision: null,
              overrideRevision: "2",
              credentialHandoff: null,
              profileMode: null,
              hostOperations: [],
            }
          : null,
    }),
  };
}

function mountE2eDialog(input: {
  readonly initialSnapshot: HostEffectiveSettingsSnapshot;
  readonly destSnapshot: MoveCloudEnvironmentSnapshot | null;
  readonly storedSourceTeamSnapshot: MoveStoredTeamSource | null;
  readonly environments: readonly EnvironmentDescriptorV11[];
  readonly registeredOwner: HostListItem["owner"];
  readonly manifest: Record<string, { major: number; minor: number }>;
  /** A non-null answer replaces the computed plan. Index starts at 1. */
  readonly planResponder?: (
    index: number,
    body: { readonly direction: MoveDirection },
  ) => { readonly status: number; readonly body: unknown } | null;
  /**
   * Hosts for `GET .../hosts?include=`. An environment left out keeps the
   * transport's empty include list.
   */
  readonly hostsByEnvironmentId?: Readonly<
    Record<string, readonly Record<string, unknown>[]>
  >;
  readonly acceptanceResponder: (
    attemptNumber: number,
    body: Record<string, unknown>,
  ) => { readonly status: number; readonly body: unknown } | null;
  readonly executeResponder:
    | ((
        attemptNumber: number,
        request: RequestOfMethod<HostRpcRegistry, "environment.move.execute">,
      ) => ResponseOfMethod<HostRpcRegistry, "environment.move.execute">)
    | null;
  readonly extraHostHandlers: MockHandlerMap<HostRpcRegistry>;
}): E2eHarness {
  let currentSnapshot = input.initialSnapshot;
  let planIndex = 0;
  let acceptanceAttempt = 0;
  let executeAttempt = 0;
  let environmentListReads = 0;
  const plansServed: Array<{
    readonly planId: string;
    readonly planHash: string;
    readonly sharingGeneration: number;
    readonly operations: readonly MoveOperation[];
  }> = [];
  const planCalls: Array<{
    readonly direction: MoveDirection;
    readonly sourceEnvironmentId: string | null;
  }> = [];
  const acceptanceRequests: Array<Record<string, unknown>> = [];
  const executeRequests: Array<Record<string, unknown>> = [];
  const cancelRequests: Array<Record<string, unknown>> = [];
  let armedHold: {
    readonly mark: () => void;
    readonly wait: Promise<void>;
  } | null = null;

  const { client } = buildEnvironmentClient({
    hostId: TEST_HOST_ID,
    handlers: {
      "host.effectiveSettings.read": () => currentSnapshot,
      "environment.move.execute": (request) => {
        executeAttempt += 1;
        const record = Object.fromEntries(Object.entries(request));
        executeRequests.push(record);
        if (input.executeResponder === null) {
          throw new Error("Unexpected environment.move.execute call");
        }
        return input.executeResponder(executeAttempt, request);
      },
      "providers.cancelLogin": (request) => {
        cancelRequests.push(Object.fromEntries(Object.entries(request)));
        return { cancelled: true };
      },
      ...input.extraHostHandlers,
    },
  });
  boundary.client = client;
  boundary.registeredHosts = [
    makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: input.registeredOwner,
      connectivity: "connectable",
    }),
  ];
  recordNegotiatedHostManifest(TEST_HOST_ID, input.manifest);

  boundary.auth = createFakeEnvironmentCloudAuth({
    listEnvironments: () => {
      environmentListReads += 1;
      return Promise.resolve({
        kind: "ok" as const,
        list: { environments: [...input.environments] },
      });
    },
    transport: createFakeEnvironmentCloudTransport({
      environments: () => input.environments,
      onRequest: async (request) => {
        const pathname = new URL(request.url).pathname;
        if (pathname.endsWith("/move-plan")) {
          planIndex += 1;
          const body = request.body as {
            readonly direction: MoveDirection;
            readonly sourceSnapshot: {
              readonly environmentId?: string | null;
            } | null;
          };
          planCalls.push({
            direction: body.direction,
            sourceEnvironmentId: body.sourceSnapshot?.environmentId ?? null,
          });
          const refused = input.planResponder?.(planIndex, body) ?? null;
          if (refused !== null) {
            return {
              status: refused.status,
              text: JSON.stringify(refused.body),
            };
          }
          return handleE2eMovePlan(request.body, {
            planIndex,
            registeredOwner: input.registeredOwner,
            environments: input.environments,
            destSnapshot: input.destSnapshot,
            storedSourceTeamSnapshot: input.storedSourceTeamSnapshot,
            plansServed,
          });
        }
        const listed = listedHosts(request.url, input.hostsByEnvironmentId);
        if (listed !== null) return jsonEnvironmentAnswer({ hosts: listed });
        if (pathname.endsWith("/move-acceptances")) {
          acceptanceAttempt += 1;
          const body = Object.fromEntries(
            Object.entries(request.body as Record<string, unknown>),
          );
          acceptanceRequests.push(body);
          const hold = armedHold;
          armedHold = null;
          if (hold !== null) {
            hold.mark();
            await hold.wait;
          }
          return handleE2eMoveAcceptance(
            acceptanceAttempt,
            body,
            input.acceptanceResponder,
          );
        }
        return null;
      },
    }),
  });

  const shareableTeams = input.environments
    .filter((env) => env.kind === "team")
    .map((env) => ({
      teamId: env.ownerId,
      slug: env.providerHandle ?? "team",
      avatarUrl: null,
    }));
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: TEST_USER_ID, username: TEST_USER_ID },
    shareableTeams,
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider client={queryClient}>
        <OnePlanMoveDialog />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );

  return {
    environmentListReads: () => environmentListReads,
    plansServed,
    planCalls,
    acceptanceRequests,
    executeRequests,
    cancelRequests,
    setSnapshot: (next) => {
      currentSnapshot = next;
    },
    holdAcceptance: () => {
      let mark = (): void => undefined;
      const reached = new Promise<void>((resolve) => {
        mark = resolve;
      });
      let release = (): void => undefined;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      armedHold = { mark, wait };
      return { reached, release };
    },
  };
}

function listedHosts(
  rawUrl: string,
  hostsByEnvironmentId:
    | Readonly<Record<string, readonly Record<string, unknown>[]>>
    | undefined,
): readonly Record<string, unknown>[] | null {
  if (hostsByEnvironmentId === undefined) return null;
  const url = new URL(rawUrl);
  if (!url.searchParams.has("include")) return null;
  const match = /\/api\/v3\/environments\/([^/]+)\/hosts$/u.exec(url.pathname);
  if (match === null) return null;
  const id = decodeURIComponent(match[1]);
  if (!Object.hasOwn(hostsByEnvironmentId, id)) return null;
  return hostsByEnvironmentId[id];
}

function authnListedHost(hostId: string): Record<string, unknown> {
  return {
    hostId,
    hostName: TEST_HOST_NAME,
    hostKind: "personal",
    reportedAt: null,
    online: true,
    purgePending: false,
    items: [],
  };
}

function localMoveSnapshot(): HostEffectiveSettingsSnapshot {
  return makeEffectiveSnapshot({
    hostId: TEST_HOST_ID,
    hostOs: "macos",
    bindingKind: "local",
    environmentId: null,
    teamId: null,
    detectedPathVersions: {},
    declarative: { variables: { FIRST_VAR: "one" } },
  });
}

function mountConfirmableLocalToPersonal(): E2eHarness {
  return mountE2eDialog({
    initialSnapshot: makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: { variables: { FIRST_VAR: "one" } },
    }),
    destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
    storedSourceTeamSnapshot: null,
    environments: [personalDescriptor(0)],
    registeredOwner: undefined,
    manifest: fullHostManifest(),
    acceptanceResponder: () => null,
    executeResponder: (_attempt, request) => ({
      outcome: "completed",
      newEnvironmentId: request.targetEnvironmentId,
      newSharingGeneration: 3,
      profileResults: [],
    }),
    extraHostHandlers: {},
  });
}

/** Mounts the dialog on a local-to-personal move whose execute answers `conflict`. */
const ANY_COUNT: unknown = expect.any(Number);

function mountConflict(reason: string | undefined): E2eHarness {
  return mountE2eDialog({
    initialSnapshot: localMoveSnapshot(),
    destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
    storedSourceTeamSnapshot: null,
    environments: [personalDescriptor(0)],
    registeredOwner: undefined,
    manifest: fullHostManifest(),
    acceptanceResponder: () => null,
    executeResponder: () => ({
      outcome: "conflict",
      newEnvironmentId: null,
      ...(reason === undefined ? {} : { reason }),
    }),
    extraHostHandlers: {},
  });
}

async function confirmConflict(reason: string | undefined): Promise<{
  readonly harness: E2eHarness;
  /** Reads of the environment list made before Confirm was pressed. */
  readonly listReadsBeforeConfirm: number;
}> {
  const harness = mountConflict(reason);
  openFor({
    hostId: TEST_HOST_ID,
    from: "local",
    to: { kind: "personal" },
  });
  await screen.findByTestId("one-plan-move-confirm");
  const listReadsBeforeConfirm = harness.environmentListReads();
  fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
  return { harness, listReadsBeforeConfirm };
}

function openFor(args: OpenMoveDialogArgs): void {
  act(() => {
    openMoveDialog(args);
  });
}

beforeEach(() => {
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useMoveProgressDialogStore.setState({ target: null });
  useMoveSheetStore.setState({ target: null });
  useStopNotesStore.setState({ notes: [] });
  boundary.openedHostTargets = [];
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  boundary.client = null;
  boundary.auth = null;
  boundary.registeredHosts = [];
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useMoveProgressDialogStore.setState({ target: null });
  useMoveSheetStore.setState({ target: null });
  useStopNotesStore.setState({ notes: [] });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("<OnePlanMoveDialog /> one-plan invariant, staleness, handoffs, and legacy fallback", () => {
  it("One-Plan Invariant E2E: renders only server plan rows, sends planHash (no operations) to accept+execute, and post-move snapshot matches every after row with zero drift", async () => {
    const customPath = "/usr/local/bin/codex-custom";
    const initialSnapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: { [customPath]: "0.9.1" },
      declarative: {
        providerEnabled: { claude: true, codex: true, antigravity: true },
        cliSelections: {
          claude: { selection: "bundled", path: null, pinnedVersion: "1.5.0" },
          codex: { selection: "custom", path: customPath, pinnedVersion: null },
        },
        autoJudge: { claude: "provider" },
        providerOptions: { claude: { nativeMemory: true } },
        variables: {
          SHARED_KEEP: "same-value",
          MOVING_VAR: "moved-value",
          OVERRIDDEN_VAR: "old-local-value",
        },
        shell: { path: "/bin/zsh", args: ["-l"] },
        mcpServers: [
          {
            scope: "environment",
            name: "docs",
            transport: "http",
            url: "https://docs.example",
            enabledByHarness: { claude: true, codex: true },
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-only-mcp",
            transport: "stdio",
            command: "local-cmd",
            args: [],
            enabled: true,
          },
        ],
        skills: [
          {
            scope: "environment",
            skillKey: "git-review",
            name: "git-review",
            enabledByHarness: { claude: true, codex: true },
          },
        ],
        modelProviders: [],
      },
    });
    const destSnapshot = makeCloudSnapshot({
      hostCount: 1,
      items: [
        {
          kind: "pack_policy",
          key: "codex",
          os: "any",
          value: { pinnedVersion: "1.2.0", autoDownload: true },
        },
        {
          kind: "variable",
          key: "SHARED_KEEP",
          os: "any",
          value: { value: "same-value" },
        },
        {
          kind: "variable",
          key: "OVERRIDDEN_VAR",
          os: "any",
          value: { value: "personal-authoritative" },
        },
        {
          kind: "variable",
          key: "PERSONAL_GAIN",
          os: "any",
          value: { value: "from-personal" },
        },
      ],
    });

    const harness = mountE2eDialog({
      initialSnapshot,
      destSnapshot,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      acceptanceResponder: () => null,
      executeResponder: (_attempt, request) => ({
        outcome: "completed",
        newEnvironmentId: request.targetEnvironmentId,
        newSharingGeneration: 3,
        profileResults: [],
      }),
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const body = await screen.findByTestId("one-plan-move-review-body");
    expect(harness.plansServed).toHaveLength(1);
    const served = harness.plansServed.at(0);
    if (served === undefined) throw new Error("Expected a served plan");

    // Rendered UI reflects only server rows.
    const replaced = within(body).getByTestId("one-plan-move-section-replaced");
    expect(within(replaced).getByText("Codex CLI")).toBeTruthy();
    expect(within(replaced).getByText("Managed · 1.2.0")).toBeTruthy();
    expect(within(replaced).getByText("OVERRIDDEN_VAR")).toBeTruthy();
    expect(within(replaced).getByText("personal-authoritative")).toBeTruthy();
    expect(
      within(body).getByTestId("one-plan-move-section-gain").textContent,
    ).toContain("PERSONAL_GAIN");
    expect(
      within(body).getByTestId("one-plan-move-section-stay").textContent,
    ).toContain("host-only-mcp");
    expect(
      within(body).getByTestId("one-plan-move-section-move").textContent,
    ).toContain("MOVING_VAR");
    expect(
      within(body).getByTestId("one-plan-move-section-same").textContent,
    ).toContain("SHARED_KEEP");

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );

    // Acceptance and execute payloads carry only the reviewed planId/planHash, never operations.
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.acceptanceRequests[0]).toMatchObject({
      expectedPlanHash: served.planHash,
      direction: "local_to_personal",
      profileMode: null,
    });
    expect(
      Object.hasOwn(harness.acceptanceRequests[0] ?? {}, "operations"),
    ).toBe(false);

    expect(harness.executeRequests).toHaveLength(1);
    expect(harness.executeRequests[0]).toEqual({
      planId: served.planId,
      planHash: served.planHash,
      acceptanceId: TEST_ACCEPTANCE_ID,
      direction: "local_to_personal",
      targetEnvironmentId: TEST_PERSONAL_ENV_ID,
      targetTeamId: null,
      expectedSourceSnapshotHash: initialSnapshot.snapshotHash,
      expectedSharingGeneration: 2,
      profileMode: null,
      profileSignIns: [],
    });

    // Apply the exact server-stored operations and verify zero drift from rendered after-state.
    const postMove = applyPlanOperationsToEffectiveSnapshot({
      sourceDeclarative: initialSnapshot.declarative,
      destSnapshot,
      operations: served.operations,
      hostOs: "macos",
    });
    expect(postMove.boundTargetKind).toBe("personal");
    expect(postMove.boundEnvironmentId).toBe(TEST_PERSONAL_ENV_ID);
    expect(postMove.declarative.cliSelections.codex).toEqual({
      selection: "bundled",
      path: null,
      pinnedVersion: "1.2.0",
    });
    expect(postMove.declarative.variables).toEqual({
      SHARED_KEEP: "same-value",
      OVERRIDDEN_VAR: "personal-authoritative",
      PERSONAL_GAIN: "from-personal",
      MOVING_VAR: "moved-value",
    });
    expect(postMove.declarative.shell).toEqual({
      path: "/bin/zsh",
      args: ["-l"],
    });
    expect(
      postMove.declarative.mcpServers.map((server) => server.name).sort(),
    ).toEqual(["docs", "host-only-mcp"]);
    expect(postMove.declarative.skills.map((skill) => skill.name)).toEqual([
      "git-review",
    ]);

    // Post-confirm pick & navigation.
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(boundary.openedHostTargets).toEqual([
      {
        hostId: TEST_HOST_ID,
        tab: "overview",
        providerId: null,
        segment: null,
        focusKey: null,
        returnTo: null,
        hostFilter: null,
        hostFilterLabel: null,
      },
    ]);
  });

  it("recomputes and reshows with inline banner on authn 409 E_MOVE_PLAN_STALE, then confirms with fresh attemptId", async () => {
    const firstSnapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: { variables: { FIRST_VAR: "one" } },
    });
    const updatedSnapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        variables: { FIRST_VAR: "one", SECOND_VAR: "added-concurrently" },
      },
    });

    const harness = mountE2eDialog({
      initialSnapshot: firstSnapshot,
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      acceptanceResponder: (attempt) => {
        if (attempt === 1) {
          harness.setSnapshot(updatedSnapshot);
          return { status: 409, body: { code: "E_MOVE_PLAN_STALE" } };
        }
        return null;
      },
      executeResponder: (_attempt, request) => ({
        outcome: "completed",
        newEnvironmentId: request.targetEnvironmentId,
        newSharingGeneration: 3,
        profileResults: [],
      }),
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    await screen.findByText("FIRST_VAR");
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    const banner = await screen.findByTestId("one-plan-move-stale-banner");
    expect(banner.textContent).toBe(
      "Settings changed while this review was open — review the updated plan before confirming.",
    );
    expect(await screen.findByText(/SECOND_VAR/)).toBeTruthy();
    expect(harness.executeRequests).toEqual([]);
    expect(useOnePlanMoveStore.getState().request).not.toBeNull();
    expect(harness.plansServed).toHaveLength(2);

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );

    expect(harness.acceptanceRequests).toHaveLength(2);
    expect(harness.acceptanceRequests[1]?.expectedPlanHash).toBe(
      harness.plansServed[1]?.planHash,
    );
    expect(harness.acceptanceRequests[1]?.attemptId).not.toBe(
      harness.acceptanceRequests[0]?.attemptId,
    );
    expect(harness.executeRequests).toHaveLength(1);
    expect(harness.executeRequests[0]?.planId).toBe(
      harness.plansServed[1]?.planId,
    );
  });

  it("shows the picker when the computer is already at the chosen place, then plans the pick", async () => {
    const harness = mountE2eDialog({
      initialSnapshot: localMoveSnapshot(),
      destSnapshot: makeCloudSnapshot({ hostCount: 1 }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      hostsByEnvironmentId: {
        [TEST_PERSONAL_ENV_ID]: [authnListedHost(TEST_HOST_ID)],
      },
      planResponder: (index) =>
        index === 1
          ? { status: 409, body: { code: "move_direction_mismatch" } }
          : null,
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    expect(await screen.findByTestId("move-destination-picker")).toBeTruthy();
    expect(screen.queryByText("The settings request was refused.")).toBeNull();
    expect(harness.planCalls.map((call) => call.direction)).toEqual([
      "local_to_personal",
    ]);

    fireEvent.click(screen.getByTestId("move-destination-local"));
    await screen.findByTestId("one-plan-move-review-body");
    expect(harness.planCalls.map((call) => call.direction)).toEqual([
      "local_to_personal",
      "personal_to_local",
    ]);
    expect(screen.queryByText("The settings request was refused.")).toBeNull();
  });

  it("loads the plan from the team the computer is on, with the changed-plan banner", async () => {
    const harness = mountE2eDialog({
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
        detectedPathVersions: {},
        declarative: { variables: { FIRST_VAR: "one" } },
      }),
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
        }),
      ],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      hostsByEnvironmentId: {
        [TEST_TEAM_A_ENV_ID]: [authnListedHost(TEST_HOST_ID)],
      },
      planResponder: (index) =>
        index === 1
          ? { status: 409, body: { code: "move_direction_mismatch" } }
          : null,
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const banner = await screen.findByTestId("one-plan-move-stale-banner");
    expect(banner.textContent).toBe(
      "Settings changed while this review was open — review the updated plan before confirming.",
    );
    await waitFor(() =>
      expect(harness.planCalls.map((call) => call.direction)).toEqual([
        "local_to_personal",
        "team_to_personal",
      ]),
    );
    expect(screen.queryByText("The settings request was refused.")).toBeNull();
    expect(screen.queryByTestId("move-destination-picker")).toBeNull();
  });

  it("loads the plan from the other team under the changed-plan banner", async () => {
    const onTeamB = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "team",
      environmentId: TEST_TEAM_B_ENV_ID,
      teamId: TEST_TEAM_B_ID,
      detectedPathVersions: {},
      declarative: { variables: { SECOND_VAR: "from-team-b" } },
    });
    const harness = mountE2eDialog({
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
        detectedPathVersions: {},
        declarative: { variables: { FIRST_VAR: "one" } },
      }),
      destSnapshot: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_C_ENV_ID,
        label: "Gamma",
        teamId: TEST_TEAM_C_ID,
        hostCount: 0,
      }),
      storedSourceTeamSnapshot: null,
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_B_ENV_ID,
          label: "Beta",
          ownerId: TEST_TEAM_B_ID,
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_C_ENV_ID,
          label: "Gamma",
          ownerId: TEST_TEAM_C_ID,
        }),
      ],
      registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
      manifest: fullHostManifest(),
      hostsByEnvironmentId: {
        [TEST_TEAM_B_ENV_ID]: [authnListedHost(TEST_HOST_ID)],
      },
      planResponder: (index) => {
        if (index !== 1) return null;
        harness.setSnapshot(onTeamB);
        return { status: 409, body: { code: "move_direction_mismatch" } };
      },
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "team",
      to: { kind: "team", teamId: TEST_TEAM_C_ID },
    });

    const banner = await screen.findByTestId("one-plan-move-stale-banner");
    expect(banner.textContent).toBe(
      "Settings changed while this review was open — review the updated plan before confirming.",
    );
    expect(await screen.findByText("SECOND_VAR")).toBeTruthy();
    expect(screen.queryByText("The settings request was refused.")).toBeNull();
    expect(screen.queryByTestId("move-destination-picker")).toBeNull();
    expect(harness.planCalls).toEqual([
      {
        direction: "team_to_team",
        sourceEnvironmentId: TEST_TEAM_A_ENV_ID,
      },
      {
        direction: "team_to_team",
        sourceEnvironmentId: TEST_TEAM_B_ENV_ID,
      },
    ]);
  });

  it("shows the picker when the computer is already in the team it would move to", async () => {
    const harness = mountE2eDialog({
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_B_ENV_ID,
        teamId: TEST_TEAM_B_ID,
        detectedPathVersions: {},
        declarative: { variables: { FIRST_VAR: "one" } },
      }),
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_B_ENV_ID,
          label: "Beta",
          ownerId: TEST_TEAM_B_ID,
        }),
      ],
      registeredOwner: { kind: "team", id: TEST_TEAM_B_ID, name: "Beta" },
      manifest: fullHostManifest(),
      hostsByEnvironmentId: {
        [TEST_TEAM_B_ENV_ID]: [authnListedHost(TEST_HOST_ID)],
      },
      planResponder: (index) =>
        index === 1
          ? { status: 409, body: { code: "move_target_is_source" } }
          : null,
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "team",
      to: { kind: "team", teamId: TEST_TEAM_B_ID },
    });

    expect(await screen.findByTestId("move-destination-picker")).toBeTruthy();
    expect(screen.queryByText("The settings request was refused.")).toBeNull();
    expect(useOnePlanMoveStore.getState().request).toMatchObject({
      from: "team",
      to: null,
      picked: null,
    });
    expect(harness.planCalls).toEqual([
      {
        direction: "team_to_team",
        sourceEnvironmentId: TEST_TEAM_B_ENV_ID,
      },
    ]);

    fireEvent.click(screen.getByTestId("move-destination-local"));
    await screen.findByTestId("one-plan-move-review-body");
    expect(harness.planCalls.map((call) => call.direction)).toEqual([
      "team_to_team",
      "team_to_local",
    ]);
    expect(screen.queryByText("The settings request was refused.")).toBeNull();
  });

  it("stops after one reread when the computer is still not where that plan starts", async () => {
    const harness = mountE2eDialog({
      initialSnapshot: localMoveSnapshot(),
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
        }),
      ],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      hostsByEnvironmentId: {
        [TEST_TEAM_A_ENV_ID]: [authnListedHost(TEST_HOST_ID)],
      },
      planResponder: () => ({
        status: 409,
        body: { code: "move_direction_mismatch" },
      }),
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const alert = await screen.findByTestId("one-plan-move-plan-error");
    expect(alert.textContent).toBe("The settings request was refused.");
    await waitFor(() => expect(harness.planCalls).toHaveLength(2));
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.planCalls.map((call) => call.direction)).toEqual([
      "local_to_personal",
      "team_to_personal",
    ]);
  });

  it("does not show the stale plan code, and reviews the plan it reads again", async () => {
    const harness = mountE2eDialog({
      initialSnapshot: localMoveSnapshot(),
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      planResponder: (index) =>
        index === 1
          ? { status: 409, body: { code: "E_MOVE_PLAN_STALE" } }
          : null,
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const banner = await screen.findByTestId("one-plan-move-stale-banner");
    expect(banner.textContent).toBe(
      "Settings changed while this review was open — review the updated plan before confirming.",
    );
    expect(screen.queryByText("E_MOVE_PLAN_STALE")).toBeNull();
    expect(await screen.findByText("FIRST_VAR")).toBeTruthy();
    expect(harness.planCalls).toHaveLength(2);
  });

  it("shows the refused sentence when a reread of the plan is still stale", async () => {
    const harness = mountE2eDialog({
      initialSnapshot: localMoveSnapshot(),
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      planResponder: () => ({
        status: 409,
        body: { code: "E_MOVE_PLAN_STALE" },
      }),
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const alert = await screen.findByTestId("one-plan-move-plan-error");
    expect(alert.textContent).toBe("The settings request was refused.");
    expect(screen.queryByText("E_MOVE_PLAN_STALE")).toBeNull();
    await waitFor(() => expect(harness.planCalls).toHaveLength(2));
    expect(harness.planCalls).toHaveLength(2);
  });

  it("says this computer cannot be moved when its platform is not macOS, Linux, or Windows, and posts no acceptance", async () => {
    const harness = mountE2eDialog({
      initialSnapshot: localMoveSnapshot(),
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      planResponder: () => ({
        status: 409,
        body: { code: "host_platform_unknown" },
      }),
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const alert = await screen.findByTestId("one-plan-move-plan-error");
    expect(alert.textContent).toBe(
      "Traycer cannot move this computer because its platform is not macOS, Linux, or Windows.",
    );
    expect(screen.queryByText("The settings request was refused.")).toBeNull();
    expect(screen.queryByText("host_platform_unknown")).toBeNull();
    expect(screen.queryByTestId("one-plan-move-review-body")).toBeNull();
    expect(screen.queryByTestId("one-plan-move-confirm")).toBeNull();
    expect(harness.acceptanceRequests).toEqual([]);
    expect(harness.planCalls).toHaveLength(1);
  });

  it("sends one acceptance when Confirm is pressed twice before the pending paint", async () => {
    const harness = mountConfirmableLocalToPersonal();
    const held = harness.holdAcceptance();
    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });
    await screen.findByTestId("one-plan-move-confirm");

    await holdingNotifications(async () => {
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
      await held.reached;
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    });
    await act(async () => {
      held.release();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );

    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.executeRequests).toHaveLength(1);
  });

  it("sends the acceptance in the press's own turn, before any timer runs", async () => {
    const harness = mountConfirmableLocalToPersonal();
    const held = harness.holdAcceptance();
    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });
    await screen.findByTestId("one-plan-move-confirm");

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    const first = await Promise.race([
      held.reached.then(() => "sent"),
      new Promise<string>((resolve) => {
        setTimeout(() => {
          resolve("a timer ran first");
        }, 0);
      }),
    ]);
    expect(first).toBe("sent");

    await act(async () => {
      held.release();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );
    expect(harness.acceptanceRequests).toHaveLength(1);
  });

  it("keeps a newer dialog when a held confirm completes after Escape", async () => {
    const harness = mountConfirmableLocalToPersonal();
    const held = harness.holdAcceptance();
    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });
    await screen.findByTestId("one-plan-move-confirm");
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await held.reached;

    fireEvent.keyDown(screen.getByTestId("one-plan-move-dialog"), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );

    openFor({
      hostId: "host-b",
      from: "local",
      to: { kind: "personal" },
    });
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request?.hostId).toBe("host-b"),
    );

    await act(async () => {
      held.release();
      await Promise.resolve();
    });
    await waitFor(() => expect(harness.executeRequests).toHaveLength(1));
    await act(async () => {
      await Promise.resolve();
    });

    expect(useOnePlanMoveStore.getState().request?.hostId).toBe("host-b");
    expect(screen.getByTestId("one-plan-move-dialog")).toBeTruthy();
    expect(boundary.openedHostTargets).toEqual([]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.executeRequests).toHaveLength(1);
  });

  it("recomputes and reshows with inline banner on host plan_stale, applying nothing before reconfirm", async () => {
    const firstSnapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: { variables: { INITIAL_VAR: "one" } },
    });
    const updatedSnapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        variables: { INITIAL_VAR: "one", HOST_DRIFT_VAR: "two" },
      },
    });

    const harness = mountE2eDialog({
      initialSnapshot: firstSnapshot,
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      acceptanceResponder: () => null,
      executeResponder: (attempt, request) => {
        if (attempt === 1) {
          harness.setSnapshot(updatedSnapshot);
          return { outcome: "plan_stale", newEnvironmentId: null };
        }
        return {
          outcome: "completed",
          newEnvironmentId: request.targetEnvironmentId,
          newSharingGeneration: 3,
          profileResults: [],
        };
      },
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    await screen.findByText("INITIAL_VAR");
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    expect(
      (await screen.findByTestId("one-plan-move-stale-banner")).textContent,
    ).toBe(
      "Settings changed while this review was open — review the updated plan before confirming.",
    );
    expect(await screen.findByText(/HOST_DRIFT_VAR/)).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(boundary.openedHostTargets).toEqual([]);

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );
    expect(harness.executeRequests).toHaveLength(2);
    expect(harness.executeRequests[1]?.planHash).toBe(
      harness.plansServed[1]?.planHash,
    );
  });

  it("embeds PersonalLeaveAccounts on personal_to_local, passes signed-in/skip/untouched choices, and releases stale admissions on sign-ins-stale", async () => {
    const workProfile: EnvironmentMovePersonalProfile = {
      providerId: "codex",
      profileId: "work",
      label: "Work",
      signIn: "offered",
      shared: true,
    };
    const skipProfile: EnvironmentMovePersonalProfile = {
      providerId: "codex",
      profileId: "spare",
      label: "Spare",
      signIn: "offered",
      shared: true,
    };
    const untouchedProfile: EnvironmentMovePersonalProfile = {
      providerId: "claude-code",
      profileId: "hobby",
      label: "Hobby",
      signIn: "offered",
      shared: false,
    };
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "personal",
      environmentId: TEST_PERSONAL_ENV_ID,
      teamId: null,
      detectedPathVersions: {},
      declarative: { variables: { API_BASE: "https://api.example" } },
    });

    const harness = mountE2eDialog({
      initialSnapshot: snapshot,
      destSnapshot: null,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      acceptanceResponder: () => null,
      executeResponder: (attempt, request) => {
        if (attempt === 1) {
          return {
            outcome: "sign-ins-stale",
            newEnvironmentId: TEST_PERSONAL_ENV_ID,
            staleSignIns: [
              {
                providerId: "codex",
                profileId: "work",
                admissionId: "held-admission-work",
              },
            ],
          };
        }
        return {
          outcome: "completed",
          newEnvironmentId: request.targetEnvironmentId,
          newSharingGeneration: 3,
          profileResults: [
            {
              providerId: "codex",
              profileId: "spare",
              signIn: "skipped",
            },
            {
              providerId: "claude-code",
              profileId: "hobby",
              signIn: "not-needed",
            },
          ],
        };
      },
      extraHostHandlers: {
        "environment.move.stopPreview": () => ({
          managed: [],
          needsChoice: [],
          personalProfiles: [workProfile, skipProfile, untouchedProfile],
        }),
        "providers.list": () => ({
          providers: [
            {
              ...providerState({
                providerId: "codex",
                authStatus: "unauthenticated",
                profiles: [],
              }),
              cliBinaryResolved: true,
              candidates: [
                {
                  kind: "bundled",
                  path: "/usr/bin/codex",
                  version: "1.0.0",
                  available: true,
                  versionPending: false,
                },
              ],
            },
            {
              ...providerState({
                providerId: "claude-code",
                authStatus: "unauthenticated",
                profiles: [],
              }),
              cliBinaryResolved: true,
              candidates: [
                {
                  kind: "bundled",
                  path: "/usr/bin/claude",
                  version: "1.0.0",
                  available: true,
                  versionPending: false,
                },
              ],
            },
          ],
          native: null,
          removedProfiles: [],
        }),
        "providers.startLogin": () => ({
          url: null,
          started: true,
          profileId: "held-admission-work",
          userCode: null,
          failure: null,
          pending: null,
          pack: null,
          targetRefusal: null,
          acceptsCode: null,
        }),
        "providers.awaitLogin": () => ({
          state: null,
          existingProfileId: null,
          codeRejected: false,
          refusal: null,
          installation: null,
          profileOutcome: { kind: "staged-for-leave", profileId: "work" },
        }),
      },
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "personal",
      to: { kind: "local" },
    });

    const workRow = await screen.findByTestId("personal-leave-codex-work");
    const spareRow = screen.getByTestId("personal-leave-codex-spare");
    fireEvent.click(within(workRow).getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await within(workRow).findByText("Signed in");

    fireEvent.click(within(spareRow).getByRole("button", { name: "Skip" }));
    expect(
      within(spareRow).getByText("Skipped. Not kept on this computer."),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    const errorBanner = await screen.findByTestId("one-plan-move-error");
    expect(errorBanner.textContent).toBe(
      "A sign-in expired before the move ran. Sign in again or skip it to continue.",
    );
    expect(useOnePlanMoveStore.getState().request).not.toBeNull();
    expect(harness.executeRequests[0]).toMatchObject({
      profileMode: "keep-personal",
      profileSignIns: [
        {
          providerId: "codex",
          profileId: "work",
          signIn: { kind: "signed-in", admissionId: "held-admission-work" },
        },
        {
          providerId: "codex",
          profileId: "spare",
          signIn: { kind: "skip" },
        },
        {
          providerId: "claude-code",
          profileId: "hobby",
          signIn: { kind: "untouched" },
        },
      ],
    });
    await waitFor(() =>
      expect(harness.cancelRequests.length).toBeGreaterThanOrEqual(1),
    );
    expect(
      within(screen.getByTestId("personal-leave-codex-work")).getByRole(
        "button",
        { name: "Sign in" },
      ),
    ).toBeTruthy();

    // Confirm again after stale release: work is now untouched.
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );
    expect(harness.executeRequests[1]).toMatchObject({
      profileMode: "keep-personal",
      profileSignIns: [
        {
          providerId: "codex",
          profileId: "work",
          signIn: { kind: "untouched" },
        },
        {
          providerId: "codex",
          profileId: "spare",
          signIn: { kind: "skip" },
        },
        {
          providerId: "claude-code",
          profileId: "hobby",
          signIn: { kind: "untouched" },
        },
      ],
    });
  });

  it("closes dialog and opens MoveProgressDialog keyed by planId when execute fails with unknown transport outcome", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: { variables: { VAR_A: "1" } },
    });
    const teamA = makeEnvironmentDescriptor({
      environmentId: TEST_TEAM_A_ENV_ID,
      ownerId: TEST_TEAM_A_ID,
      label: "Alpha",
    });

    const harness = mountE2eDialog({
      initialSnapshot: snapshot,
      destSnapshot: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
      }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1), teamA],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      acceptanceResponder: () => null,
      executeResponder: () => {
        const lostError = new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "The relay did not answer.",
          requestId: "req-lost",
          method: "environment.move.execute",
          fatalDetails: null,
        });
        markMayHaveReachedHost(lostError);
        throw lostError;
      },
      extraHostHandlers: {},
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "team", teamId: TEST_TEAM_A_ID },
    });

    await screen.findByTestId("one-plan-move-review-body");
    const planId = harness.plansServed[0]?.planId;
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );
    expect(useMoveProgressDialogStore.getState().target).toEqual({
      hostId: TEST_HOST_ID,
      hostName: TEST_HOST_NAME,
      planId,
      destinationLabel: "Alpha",
      destinationKind: "team",
      movedCount: ANY_COUNT,
      // The answer was lost, so the commit's generation is the plan's plus one.
      commitGeneration: (harness.plansServed[0]?.sharingGeneration ?? 0) + 1,
      // What the dialog takes back should the move never have committed: a
      // Local computer started from no environment, and a move to a team
      // records no Keep local.
      commitKnown: false,
      sourceEnvironmentId: null,
      keptLocal: false,
    });
  });

  describe("an answer that lands after the account changed", () => {
    function switchAccount(): void {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-next", username: "user-next" },
      });
    }

    function localSnapshot(): HostEffectiveSettingsSnapshot {
      return makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: { variables: { VAR_A: "1" } },
      });
    }

    it("opens no progress dialog for a lost answer", async () => {
      const teamA = makeEnvironmentDescriptor({
        environmentId: TEST_TEAM_A_ENV_ID,
        ownerId: TEST_TEAM_A_ID,
        label: "Alpha",
      });
      mountE2eDialog({
        initialSnapshot: localSnapshot(),
        destSnapshot: makeCloudSnapshot({
          kind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
          teamId: TEST_TEAM_A_ID,
        }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(1), teamA],
        registeredOwner: undefined,
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: () => {
          switchAccount();
          const lostError = new RetryableTransportError({
            replaySafetyFromKey: false,
            code: "RPC_ERROR",
            message: "The relay did not answer.",
            requestId: "req-lost",
            method: "environment.move.execute",
            fatalDetails: null,
          });
          markMayHaveReachedHost(lostError);
          throw lostError;
        },
        extraHostHandlers: {},
      });
      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "team", teamId: TEST_TEAM_A_ID },
      });
      await screen.findByTestId("one-plan-move-review-body");
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      await waitFor(() =>
        expect(useAuthStore.getState().contextMetadata?.userId).toBe(
          "user-next",
        ),
      );
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      expect(useMoveProgressDialogStore.getState().target).toBeNull();
    });

    it("writes no pick, remembers no Keep local and opens no host page for a completed move", async () => {
      mountE2eDialog({
        initialSnapshot: localSnapshot(),
        destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(0)],
        registeredOwner: undefined,
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: (_attempt, request) => {
          switchAccount();
          return {
            outcome: "completed",
            newEnvironmentId: request.targetEnvironmentId,
            newSharingGeneration: 3,
            profileResults: [],
          };
        },
        extraHostHandlers: {},
      });
      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
      await screen.findByTestId("one-plan-move-confirm");
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      await waitFor(() =>
        expect(useAuthStore.getState().contextMetadata?.userId).toBe(
          "user-next",
        ),
      );
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
      expect(useMoveProgressDialogStore.getState().target).toBeNull();
      expect(boundary.openedHostTargets).toEqual([]);
    });
  });

  // A move that restarts its host loses execute's answer and is committed all
  // the same: Settings follows the computer, so the saved pick (what a reload
  // opens on) names the destination and its Hosts page opens on the computer.
  it.each<{
    readonly name: string;
    readonly to: MoveDestination;
    readonly dest: MoveCloudEnvironmentSnapshot | null;
    readonly pick: EnvironmentPick;
  }>([
    {
      name: "team → team",
      to: { kind: "team", teamId: TEST_TEAM_B_ID },
      dest: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_B_ENV_ID,
        label: "Beta",
        teamId: TEST_TEAM_B_ID,
      }),
      pick: { kind: "team", environmentId: TEST_TEAM_B_ENV_ID },
    },
    {
      name: "team → Personal",
      to: { kind: "personal" },
      dest: makeCloudSnapshot({ hostCount: 0 }),
      pick: { kind: "personal" },
    },
    {
      name: "team → Local",
      to: { kind: "local" },
      dest: null,
      pick: { kind: "local", hostId: TEST_HOST_ID, hostName: TEST_HOST_NAME },
    },
  ])(
    "$name with execute's answer lost: the pick names the destination and its Hosts page opens on the computer",
    async (spec) => {
      const harness = mountE2eDialog({
        initialSnapshot: makeEffectiveSnapshot({
          hostId: TEST_HOST_ID,
          hostOs: "macos",
          bindingKind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
          teamId: TEST_TEAM_A_ID,
          detectedPathVersions: {},
          declarative: { variables: { VAR_A: "1" } },
        }),
        destSnapshot: spec.dest,
        storedSourceTeamSnapshot: null,
        environments: [
          personalDescriptor(1),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_A_ENV_ID,
            ownerId: TEST_TEAM_A_ID,
            label: "Alpha",
          }),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_B_ENV_ID,
            ownerId: TEST_TEAM_B_ID,
            label: "Beta",
          }),
        ],
        registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: () => {
          const lostError = new RetryableTransportError({
            replaySafetyFromKey: false,
            code: "RPC_ERROR",
            message: "The relay did not answer.",
            requestId: "req-lost",
            method: "environment.move.execute",
            fatalDetails: null,
          });
          markMayHaveReachedHost(lostError);
          throw lostError;
        },
        extraHostHandlers: {},
      });

      openFor({ hostId: TEST_HOST_ID, from: "team", to: spec.to });
      await screen.findByTestId("one-plan-move-review-body");
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      await waitFor(() =>
        expect(useOnePlanMoveStore.getState().request).toBeNull(),
      );
      expect(harness.executeRequests).toHaveLength(1);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        spec.pick,
      );
      expect(boundary.openedHostTargets).toEqual([
        {
          hostId: TEST_HOST_ID,
          tab: "overview",
          providerId: null,
          segment: null,
          focusKey: null,
          returnTo: null,
          hostFilter: null,
          hostFilterLabel: null,
        },
      ]);
      // A move to Local answers the upgrade card, as a completed one does.
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
      ).toBe(spec.to.kind === "local");
      expect(useMoveProgressDialogStore.getState().target?.planId).toBe(
        harness.plansServed.at(-1)?.planId,
      );
      // Should the move turn out never to have committed, the progress dialog
      // takes both back: the team it started from, and this move's Keep local.
      expect(useMoveProgressDialogStore.getState().target).toMatchObject({
        commitKnown: false,
        sourceEnvironmentId: TEST_TEAM_A_ENV_ID,
        keptLocal: spec.to.kind === "local",
      });
    },
  );

  describe("environment.move.execute conflict reasons", () => {
    it.each(["owed", "not_followed"])(
      "%s follows a commit the cloud made: the review closes, the environment list is read again and the progress dialog opens for the plan",
      async (reason) => {
        const { harness, listReadsBeforeConfirm } =
          await confirmConflict(reason);
        await waitFor(() =>
          expect(useOnePlanMoveStore.getState().request).toBeNull(),
        );
        expect(useMoveProgressDialogStore.getState().target).toEqual({
          hostId: TEST_HOST_ID,
          hostName: TEST_HOST_NAME,
          planId: harness.plansServed[0]?.planId,
          destinationLabel: "Personal",
          destinationKind: "personal",
          movedCount: ANY_COUNT,
          commitGeneration:
            (harness.plansServed[0]?.sharingGeneration ?? 0) + 1,
          // The host said the cloud committed it: never read as uncommitted.
          commitKnown: true,
          sourceEnvironmentId: null,
          keptLocal: false,
        });
        await waitFor(() =>
          expect(harness.environmentListReads()).toBeGreaterThan(
            listReadsBeforeConfirm,
          ),
        );
      },
    );

    it("hands the progress dialog the sharing generation the host says it committed", async () => {
      mountE2eDialog({
        initialSnapshot: makeEffectiveSnapshot({
          hostId: TEST_HOST_ID,
          hostOs: "macos",
          bindingKind: "local",
          environmentId: null,
          teamId: null,
          detectedPathVersions: {},
          declarative: { variables: { V1: "1" } },
        }),
        destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(0)],
        registeredOwner: undefined,
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: () => ({
          outcome: "conflict",
          newEnvironmentId: null,
          reason: "owed",
          newSharingGeneration: 7,
        }),
        extraHostHandlers: {},
      });
      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
      await screen.findByTestId("one-plan-move-confirm");
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      await waitFor(() =>
        expect(
          useMoveProgressDialogStore.getState().target?.commitGeneration,
        ).toBe(7),
      );
    });

    it("hands the progress dialog the number of moves the review promised", async () => {
      const six = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {
          variables: {
            V1: "1",
            V2: "2",
            V3: "3",
            V4: "4",
            V5: "5",
            V6: "6",
          },
        },
      });
      mountE2eDialog({
        initialSnapshot: six,
        destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(0)],
        registeredOwner: undefined,
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: () => ({
          outcome: "conflict",
          newEnvironmentId: null,
          reason: "owed",
        }),
        extraHostHandlers: {},
      });
      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
      await screen.findByTestId("one-plan-move-confirm");
      expect(screen.getByText(/^6 move/)).toBeTruthy();
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      await waitFor(() =>
        expect(useMoveProgressDialogStore.getState().target?.movedCount).toBe(
          6,
        ),
      );
    });

    it.each([
      "refused",
      "move_owed",
      "move_direction_mismatch",
      "choices_missing",
      "commit_mismatch",
      "not_a_host_conflict_reason",
      undefined,
    ])("%s keeps the review open on the refused sentence", async (reason) => {
      await confirmConflict(reason);
      const alert = await screen.findByTestId("one-plan-move-error");
      expect(alert.textContent).toBe("The settings request was refused.");
      expect(useOnePlanMoveStore.getState().request).not.toBeNull();
      expect(useMoveProgressDialogStore.getState().target).toBeNull();
    });
  });

  describe("legacy !supportsEffectiveSettingsRead fallback", () => {
    it("hands off local_to_personal to useMoveSheetStore", async () => {
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      });
      mountE2eDialog({
        initialSnapshot: snapshot,
        destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(0)],
        registeredOwner: undefined,
        manifest: legacyHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: null,
        extraHostHandlers: {},
      });

      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });

      await waitFor(() =>
        expect(useOnePlanMoveStore.getState().request).toBeNull(),
      );
      expect(useMoveSheetStore.getState().target).toEqual({
        hostId: TEST_HOST_ID,
        hostName: TEST_HOST_NAME,
      });
    });

    it("renders StopSharingSession directly on personal_to_local", async () => {
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      });
      mountE2eDialog({
        initialSnapshot: snapshot,
        destSnapshot: null,
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(1)],
        registeredOwner: undefined,
        manifest: legacyHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: null,
        extraHostHandlers: {
          "environment.move.stopPreview": () => ({
            managed: [],
            needsChoice: [],
          }),
        },
      });

      openFor({
        hostId: TEST_HOST_ID,
        from: "personal",
        to: { kind: "local" },
      });

      expect(await screen.findByTestId("stop-sharing-sheet")).toBeTruthy();
      expect(screen.queryByTestId("one-plan-move-dialog")).toBeNull();
    });

    it.each([
      {
        from: "local" as const,
        to: { kind: "team" as const, teamId: TEST_TEAM_A_ID },
      },
      {
        from: "team" as const,
        to: { kind: "personal" as const },
      },
    ])("renders needsUpdateSubtitle on $from -> $to.kind", async (route) => {
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      });
      mountE2eDialog({
        initialSnapshot: snapshot,
        destSnapshot: null,
        storedSourceTeamSnapshot: null,
        environments: [
          personalDescriptor(1),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_A_ENV_ID,
            ownerId: TEST_TEAM_A_ID,
            label: "Alpha",
          }),
        ],
        registeredOwner: undefined,
        manifest: legacyHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: null,
        extraHostHandlers: {},
      });

      openFor({ hostId: TEST_HOST_ID, from: route.from, to: route.to });

      const panel = await screen.findByTestId("one-plan-move-needs-update");
      expect(panel.textContent).toContain(needsUpdateSubtitle(TEST_HOST_NAME));
    });

    it("still runs stored cloud claim for legacy team_to_local", async () => {
      const teamA = makeEnvironmentDescriptor({
        environmentId: TEST_TEAM_A_ENV_ID,
        ownerId: TEST_TEAM_A_ID,
        label: "Alpha",
      });
      const storedSource: MoveStoredTeamSource = {
        environment: makeCloudSnapshot({
          kind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
          teamId: TEST_TEAM_A_ID,
          items: [
            {
              kind: "variable",
              key: "LEGACY_TEAM_VAR",
              os: "any",
              value: { value: "team-val" },
            },
          ],
        }),
        hostOverrides: [],
      };
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
        detectedPathVersions: {},
        declarative: {},
      });

      const harness = mountE2eDialog({
        initialSnapshot: snapshot,
        destSnapshot: null,
        storedSourceTeamSnapshot: storedSource,
        environments: [personalDescriptor(1), teamA],
        registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
        manifest: legacyHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: null,
        extraHostHandlers: {},
      });

      openFor({
        hostId: TEST_HOST_ID,
        from: "team",
        to: { kind: "local" },
      });

      await screen.findByTestId("one-plan-move-section-depart");
      expect(screen.getByText("LEGACY_TEAM_VAR")).toBeTruthy();

      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
      await waitFor(() =>
        expect(useOnePlanMoveStore.getState().request).toBeNull(),
      );
      expect(harness.acceptanceRequests[0]).toMatchObject({
        direction: "team_to_local",
        sourceSnapshot: null,
        commitNow: true,
      });
      expect(harness.executeRequests).toEqual([]);
    });
  });
});
