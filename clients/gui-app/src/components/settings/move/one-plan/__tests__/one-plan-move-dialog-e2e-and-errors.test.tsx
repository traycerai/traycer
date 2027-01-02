import { MoveBackdrop } from "@/components/settings/move/move-backdrop";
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
import { toast } from "sonner";
import { providersMutationKeys } from "@/lib/query-keys";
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
import {
  type MoveCloudEnvironmentSnapshot,
  type MoveDirection,
  moveOperationSchema,
  type MoveRow,
  type MoveStoredTeamSource,
  type MoveSkills,
  MOVE_ROW_CATEGORIES,
  MOVE_ROW_SETTING_KINDS,
} from "@traycer/protocol/environment/move-plan";
import type { HostEffectiveSettingsSnapshot } from "@traycer/protocol/host/environment/effective-settings-contracts";
import type { EnvironmentMovePersonalProfile } from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  advanceLegendListTime,
  installLegendListTestClock,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { providerState } from "@/components/providers/__tests__/profile-pin-fixtures";
import { needsUpdateSubtitle } from "@/components/settings/environment/environment-picker-model";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { MonitorUp } from "lucide-react";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import { GettingStartedCards } from "@/components/onboarding/getting-started-cards";
import type { GettingStartedEntry } from "@/components/onboarding/getting-started-checklist";
import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { unavailableSignInRequestAuthService } from "@/lib/auth/__tests__/provider-sign-in-request-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { onePlanMoveKeys } from "@/lib/query-keys/one-plan-move-keys";
import { emptyHostDirectory } from "@/lib/host/__tests__/empty-host-directory-fixture";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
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
  namedComputerPage,
} from "./one-plan-move-test-fixtures";
import { reviewCells } from "./move-review-cells";
import olderPlan from "./move-plan-before-choices.json";

const OTHER_HOST_ID = "9f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a61";
const OTHER_ACCEPTANCE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TEST_TEAM_C_ID = "44444444-4444-4444-8444-444444444444";
const TEST_TEAM_C_ENV_ID = "env-team-gamma";

const boundary = vi.hoisted(
  (): {
    clients: Map<string, HostClient<HostRpcRegistry>>;
    unreachable: boolean;
    auth: unknown;
    registeredHosts: HostListItem[];
    openedHostTargets: HostPageTarget[];
  } => ({
    clients: new Map(),
    unreachable: false,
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
  useHostClientForHostId: (hostId: string) =>
    boundary.clients.get(hostId) ?? null,
  useHostDirectoryEntryForHostId: (hostId: string) => ({
    ...hostEntryFixture(hostId),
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
    const namedScope = () =>
      hostScopeFixture({
        status: boundary.unreachable ? "unreachable" : "ready",
        host: hostScopeOptionFixture({
          hostId: TEST_HOST_ID,
          name: TEST_HOST_NAME,
          connectable: !boundary.unreachable,
        }),
      });
    return {
      ...actual,
      useNamedHostScope: namedScope,
      useHostScopeFor: namedScope,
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

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => vi.fn(),
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => ({
    hostId: TEST_HOST_ID,
    hostName: TEST_HOST_NAME,
    client: boundary.clients.get(TEST_HOST_ID) ?? null,
  }),
}));

interface ServedPlan {
  readonly planId: string;
  readonly planHash: string;
  readonly sharingGeneration: number;
  readonly rows: readonly MoveRow[];
}

interface E2eHarness {
  readonly disconnect: () => void;
  readonly queryClient: QueryClient;
  readonly environmentListReads: () => number;
  readonly plansServed: ServedPlan[];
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

function moveRequestHost(pathname: string): string {
  const id = /^\/api\/v3\/hosts\/([^/]+)\//u.exec(pathname)?.[1];
  if (id === undefined || !boundary.clients.has(id)) {
    throw new Error("Unexpected move request host");
  }
  return id;
}

function handleE2eMovePlan(
  rawBody: unknown,
  ctx: {
    readonly hostId: string;
    readonly planIndex: number;
    readonly registeredOwner: HostListItem["owner"];
    readonly environments: readonly EnvironmentDescriptorV11[];
    readonly destSnapshot: MoveCloudEnvironmentSnapshot | null;
    readonly storedSourceTeamSnapshot: MoveStoredTeamSource | null;
    readonly plansServed: ServedPlan[];
    readonly providerConnectorKeys: ReadonlySet<string> | undefined;
    readonly skills: MoveSkills;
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
    hostId: ctx.hostId,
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
    providerConnectorKeys: ctx.providerConnectorKeys,
    skills: ctx.skills,
  });
  ctx.plansServed.push({
    planId: built.response.planId,
    planHash: built.response.planHash,
    sharingGeneration: built.response.sharingGeneration,
    rows: built.response.rows,
  });
  return jsonEnvironmentAnswer(built.response);
}

function handleE2eMoveAcceptance(
  acceptanceId: string,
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
      acceptanceId,
      expiresAt: "2026-12-18T00:10:00.000Z",
      planHash: body.expectedPlanHash,
      requiresExecutableWrite: false,
      commit:
        body.commitNow === true
          ? {
              acceptanceId,
              direction: body.direction,
              environmentId: null,
              targetEnvironmentId: null,
              teamId: null,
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

function servingPersonal(
  hostId: string,
  sharingGeneration: number,
): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.status": () =>
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "moved", broker: "moved", room: "moved" },
        sharingGeneration,
        setup: { stage: "done", state: "done" },
        moveDestination: null,
      }),
    "environment.host.read": () => ({
      hostId,
      environment: {
        environmentId: TEST_PERSONAL_ENV_ID,
        ownerKind: "user",
        ownerId: TEST_USER_ID,
        roomId: "room-personal",
        label: "Personal",
      },
      explicit: false,
      canUnbind: false,
      enrolledByUserId: TEST_USER_ID,
      sharingGeneration,
    }),
  };
}

function mountE2eDialog(input: {
  readonly strictMode?: boolean;
  readonly providerConnectorKeys?: ReadonlySet<string>;
  readonly skills?: MoveSkills | undefined;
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
  readonly verdictResponder?: () => {
    readonly status: number;
    readonly body: unknown;
  } | null;
  readonly watchMove?: boolean;
  readonly showMoveCard?: boolean;
  readonly executeResponder:
    | ((
        attemptNumber: number,
        request: RequestOfMethod<HostRpcRegistry, "environment.move.execute">,
      ) =>
        | ResponseOfMethod<HostRpcRegistry, "environment.move.execute">
        | Promise<
            ResponseOfMethod<HostRpcRegistry, "environment.move.execute">
          >)
    | null;
  readonly extraHostHandlers: MockHandlerMap<HostRpcRegistry>;
}): E2eHarness {
  let currentSnapshot = input.initialSnapshot;
  let planIndex = 0;
  let acceptanceAttempt = 0;
  let executeAttempt = 0;
  let environmentListReads = 0;
  const plansServed: ServedPlan[] = [];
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
  boundary.clients.set(TEST_HOST_ID, client);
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
            hostId: moveRequestHost(pathname),
            planIndex,
            registeredOwner: input.registeredOwner,
            environments: input.environments,
            destSnapshot: input.destSnapshot,
            storedSourceTeamSnapshot: input.storedSourceTeamSnapshot,
            plansServed,
            providerConnectorKeys: input.providerConnectorKeys,
            skills: input.skills ?? { before: [], after: [] },
          });
        }
        const listed = listedHosts(request.url, input.hostsByEnvironmentId);
        if (listed !== null) return jsonEnvironmentAnswer({ hosts: listed });
        if (pathname.endsWith("/move-acceptances/" + TEST_ACCEPTANCE_ID)) {
          return resolveE2eVerdictAnswer(
            input.verdictResponder,
            input.initialSnapshot.bindingKind,
            plansServed.at(-1)?.sharingGeneration ?? 0,
            acceptanceRequests.at(-1)?.direction,
          );
        }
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
            moveRequestHost(pathname) === OTHER_HOST_ID
              ? OTHER_ACCEPTANCE_ID
              : TEST_ACCEPTANCE_ID,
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
  const moveCardEntry: GettingStartedEntry = {
    card: {
      id: "move",
      icon: MonitorUp,
      row: GETTING_STARTED.definitions.move,
      action: "Move to Personal",
    },
    presentation: {
      done: false,
      status: "Not started",
      action: "Move to Personal",
    },
  };

  const runnerHost = createFakeRunnerHost({});
  const view = () => (
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>
        {input.showMoveCard === true ? (
          <GettingStartedCards entries={[moveCardEntry]} />
        ) : null}
        <OnePlanMoveDialog />
        {input.watchMove === true ? <MoveProgressDialog /> : null}
      </QueryClientProvider>
    </RunnerHostProvider>
  );
  const { rerender } = render(view(), {
    reactStrictMode: input.strictMode === true,
  });

  return {
    disconnect: () => {
      boundary.unreachable = true;
      boundary.clients.delete(TEST_HOST_ID);
      rerender(view());
    },
    queryClient,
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

function resolveE2eVerdictAnswer(
  verdictResponder:
    | (() => { readonly status: number; readonly body: unknown } | null)
    | undefined,
  bindingKind: HostEffectiveSettingsSnapshot["bindingKind"],
  sharingGeneration: number,
  direction: unknown,
) {
  const custom = verdictResponder?.() ?? null;
  if (custom !== null) {
    return { status: custom.status, text: JSON.stringify(custom.body) };
  }
  return handleE2eAcceptanceRead(bindingKind, sharingGeneration, direction);
}

function handleE2eAcceptanceRead(
  bindingKind: HostEffectiveSettingsSnapshot["bindingKind"],
  sharingGeneration: number,
  direction: unknown,
) {
  if (bindingKind === "personal" || direction === "team_to_local") {
    return jsonEnvironmentAnswer({
      state: "consumed",
      acceptanceId: TEST_ACCEPTANCE_ID,
      result: {
        targetKind: "one_plan",
        commit: {
          acceptanceId: TEST_ACCEPTANCE_ID,
          direction,
          sharingGeneration: sharingGeneration + 1,
          targetEnvironmentId: null,
          environmentId: null,
        },
      },
    });
  }
  return jsonEnvironmentAnswer({
    state: "closed",
    acceptanceId: TEST_ACCEPTANCE_ID,
  });
}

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
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    pendingMoves: [],
    moveActs: new Map(),
    inFlightMoves: new Map(),
  });
  useMoveProgressDialogStore.setState({ target: null });
  useMoveSheetStore.setState({ target: null });
  useStopNotesStore.setState({ notes: [] });
  boundary.openedHostTargets = [];
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  boundary.clients.clear();
  boundary.unreachable = false;
  boundary.auth = null;
  boundary.registeredHosts = [];
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    pendingMoves: [],
    moveActs: new Map(),
    inFlightMoves: new Map(),
  });
  useMoveProgressDialogStore.setState({ target: null });
  useMoveSheetStore.setState({ target: null });
  useStopNotesStore.setState({ notes: [] });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("<OnePlanMoveDialog /> one-plan invariant, staleness, handoffs, and legacy fallback", () => {
  async function openWithPendingSnapshot(
    at: "first read" | "StrictMode" | "stale plan",
  ) {
    const snapshot = localMoveSnapshot();
    const gate = Promise.withResolvers<HostEffectiveSettingsSnapshot>();
    const started = Promise.withResolvers<void>();
    const read = vi.fn(() => {
      started.resolve();
      return gate.promise;
    });
    if (at === "stale plan") read.mockResolvedValueOnce(snapshot);
    const harness = mountE2eDialog({
      initialSnapshot: snapshot,
      strictMode: at === "StrictMode",
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      acceptanceResponder: () => null,
      executeResponder: () => ({
        outcome: "plan_stale",
        newEnvironmentId: null,
      }),
      extraHostHandlers: { "host.effectiveSettings.read": read },
    });
    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });
    if (at === "stale plan") {
      fireEvent.click(await screen.findByTestId("one-plan-move-confirm"));
    }
    await started.promise;
    return {
      harness,
      read,
      finish: () =>
        act(async () => {
          gate.resolve(snapshot);
          await gate.promise;
        }),
    };
  }

  it("reaches Move to Personal confirmation in StrictMode", async () => {
    const { harness, finish } = await openWithPendingSnapshot("StrictMode");
    await finish();
    await screen.findByTestId("one-plan-move-confirm");
    expect(harness.planCalls).toHaveLength(1);
  });

  it.each(["first read", "stale plan"] as const)(
    "offers Try again if only the host snapshot is cancelled (%s)",
    async (at) => {
      const { harness, read, finish } = await openWithPendingSnapshot(at);
      await act(() =>
        harness.queryClient.cancelQueries({
          queryKey: hostQueryKeys.methodScope(
            TEST_HOST_ID,
            "host.effectiveSettings.read",
          ),
        }),
      );
      await finish();
      await screen.findByRole("button", { name: "Try again" });
      expect(screen.getByTestId("one-plan-move-plan-error").textContent).toBe(
        "Could not read what this move changes.",
      );
      expect(read).toHaveBeenCalledTimes(at === "first read" ? 1 : 2);
      expect(harness.planCalls).toHaveLength(at === "first read" ? 0 : 1);
    },
  );

  it("closes quietly while the host snapshot is pending", async () => {
    const { harness, finish } = await openWithPendingSnapshot("first read");
    const errors: unknown[] = [];
    const unsubscribe = harness.queryClient
      .getQueryCache()
      .subscribe((event) => {
        if (event.type === "updated" && event.action.type === "error")
          errors.push(event.action.error);
      });
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await finish();
    unsubscribe();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(errors).toEqual([]);
    expect(harness.planCalls).toEqual([]);
  });

  it("reviews an older server response, sends its hash without operations and matches every after row", async () => {
    const initialSnapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        providerEnabled: { claude: true, codex: true, antigravity: true },
        cliSelections: {
          claude: { selection: "bundled", path: null, pinnedVersion: "1.5.0" },
          codex: { selection: "bundled", path: null, pinnedVersion: "0.9.1" },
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
            enabledByHarness: { claude: true, codex: true, antigravity: true },
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-only-mcp",
            transport: "stdio",
            command: "local-cmd",
            args: ["--root", "local workspace"],
            enabled: true,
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

    // The response and private operations were captured together from the
    // pre-choice planner (e0cd6a6f08). Only the response crosses the wire.
    const served = olderPlan.response;
    const harness = mountE2eDialog({
      watchMove: true,
      planResponder: () => ({ status: 200, body: served }),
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
      extraHostHandlers: { ...servingPersonal(TEST_HOST_ID, 3) },
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const body = await screen.findByTestId("one-plan-move-review-body");
    expect(harness.planCalls).toEqual([
      { direction: "local_to_personal", sourceEnvironmentId: null },
    ]);

    expect(reviewCells(body)).toEqual([
      [
        "Changes to Personal's settings",
        ["Setting", "Now", "After the move"],
        ["OVERRIDDEN_VAR", "old-local-value", "personal-authoritative"],
        ["Claude Code CLI", "Managed · 1.5.0", "Managed"],
        [
          "Claude Code · Permissions",
          "Claude Code's classifier",
          "Traycer's judge",
        ],
        ["Claude Code · CLI options", "Memory On", "Default"],
        ["Codex CLI", "Managed · 0.9.1", "Managed · 1.2.0"],
      ],
      ["From Personal", ["Variables", "PERSONAL_GAIN"]],
      [
        "Shared with your computers in Personal",
        ["Variables", "MOVING_VAR"],
        ["Shell", "/bin/zsh -l"],
        ["Connectors", "docs"],
      ],
      [
        "Stays the same on this Mac",
        ["Claude Code", "Connectors: host-only-mcp"],
        ["Variables", "SHARED_KEEP"],
      ],
    ]);

    const frame = screen.getByRole("dialog");
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    const done = await screen.findByTestId("move-progress-dialog-done");
    expect(screen.getByRole("dialog")).toBe(frame);
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(boundary.openedHostTargets).toEqual([]);
    fireEvent.click(done);
    expect(useOnePlanMoveStore.getState().request).toBeNull();

    // Acceptance and execute payloads carry only the reviewed planId/planHash, never operations.
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.acceptanceRequests[0]).toMatchObject({
      expectedPlanHash: served.planHash,
      direction: "local_to_personal",
      profileMode: null,
    });
    expect(harness.acceptanceRequests[0]?.keyChoices).toBeUndefined();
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

    const postMove = applyPlanOperationsToEffectiveSnapshot({
      sourceDeclarative: initialSnapshot.declarative,
      destSnapshot,
      operations: olderPlan.operations.map((op) =>
        moveOperationSchema.parse(op),
      ),
      hostOs: "macos",
    });
    expect(postMove.boundTargetKind).toBe("personal");
    expect(postMove.boundEnvironmentId).toBe(TEST_PERSONAL_ENV_ID);
    expect(postMove.declarative.cliSelections).toEqual({
      claude: { selection: "bundled", path: null, pinnedVersion: null },
      codex: { selection: "bundled", path: null, pinnedVersion: "1.2.0" },
    });
    // No provider overrides means Traycer's judge and default CLI options.
    expect(postMove.declarative.autoJudge).toEqual({});
    expect(postMove.declarative.providerOptions).toEqual({});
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
    expect(postMove.declarative.mcpServers).toEqual(
      initialSnapshot.declarative.mcpServers,
    );

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(boundary.openedHostTargets).toEqual([
      {
        followInPlace: true,
        hostId: TEST_HOST_ID,
        confirmedPlacement: {
          configuration: { kind: "personal" },
          hostName: TEST_HOST_NAME,
        },
        tab: "overview",
        returnTo: null,
      },
    ]);
  });

  function changedReview() {
    const providerEnvOverrides = { claude: { REGION: "studio" } };
    const firstSnapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: { providerEnvOverrides, variables: { FIRST_VAR: "one" } },
    });
    const updatedSnapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        providerEnvOverrides,
        variables: {
          FIRST_VAR: "changed-concurrently",
          SECOND_VAR: "added-concurrently",
        },
      },
    });
    const personal = makeCloudSnapshot({
      hostCount: 0,
      items: [
        {
          kind: "env_override",
          key: "claude:REGION",
          os: "any",
          value: { value: "personal" },
        },
        {
          kind: "variable",
          key: "FIRST_VAR",
          os: "any",
          value: { value: "personal-value" },
        },
      ],
    });

    return { firstSnapshot, updatedSnapshot, personal };
  }

  async function refreshReviewStatus(harness: E2eHarness) {
    await act(async () => {
      await harness.queryClient.refetchQueries({
        queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
          TEST_HOST_ID,
          "environment.status",
          {},
        ),
      });
    });
  }

  it.each([
    ["done", 2],
    ["stalled", 2],
    ["applied", 2],
    ["applied", null],
  ] as const)(
    "waits for team settings at open until setup is %s (generation %s)",
    async (result, sharingGeneration) => {
      let state = "running";
      const statusRead = vi.fn(() =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Alpha" },
          sharingGeneration,
          appliedRevision: state === "running" ? null : 1,
          setup: {
            stage: state === "done" ? "done" : "applying",
            state: state === "applied" ? "running" : state,
          },
        }),
      );
      const harness = mountE2eDialog({
        initialSnapshot: makeEffectiveSnapshot({
          hostId: TEST_HOST_ID,
          hostOs: "macos",
          bindingKind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
          teamId: TEST_TEAM_A_ID,
          detectedPathVersions: {},
          declarative: { variables: { VAR_A: "one" } },
        }),
        destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        environments: [
          personalDescriptor(0),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_A_ENV_ID,
            ownerId: TEST_TEAM_A_ID,
            label: "Alpha",
          }),
        ],
        registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: null,
        extraHostHandlers: { "environment.status": statusRead },
      });
      openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "personal" } });
      await waitFor(() => expect(statusRead).toHaveBeenCalled());
      expect(screen.getByTestId("one-plan-move-loading")).toBeTruthy();
      expect(screen.queryByTestId("one-plan-move-confirm")).toBeNull();
      expect(harness.planCalls).toEqual([]);
      state = result;
      await refreshReviewStatus(harness);
      expect(await screen.findByTestId("one-plan-move-confirm")).toBeTruthy();
      expect(harness.acceptanceRequests).toEqual([]);
    },
  );

  it("updates an open review on a source revision and preserves only unchanged choices", async () => {
    const { firstSnapshot, updatedSnapshot, personal } = changedReview();
    let revision = 1;
    const harness = mountE2eDialog({
      initialSnapshot: firstSnapshot,
      destSnapshot: personal,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {
        "environment.status": () =>
          environmentStatusFixture({
            principal: null,
            planes: { records: "local", broker: "local", room: "local" },
            setup: { stage: "done", state: "done" },
            receivedRevision: revision,
            appliedRevision: revision,
          }),
      },
    });
    openFor({ hostId: TEST_HOST_ID, from: "local", to: { kind: "personal" } });
    await screen.findByTestId("one-plan-move-confirm");
    const keep = (name: RegExp) =>
      within(screen.getByRole("radiogroup", { name })).getByRole("radio", {
        name: /Keep this Mac's/u,
      });
    fireEvent.click(keep(/FIRST_VAR/u));
    fireEvent.click(keep(/REGION/u));
    const frame = screen.getByRole("dialog");
    harness.setSnapshot(updatedSnapshot);
    revision++;
    await refreshReviewStatus(harness);
    await screen.findByText(/SECOND_VAR/u);
    expect(screen.getByRole("dialog")).toBe(frame);
    expect(keep(/FIRST_VAR/u)).toHaveProperty("checked", false);
    expect(keep(/REGION/u)).toHaveProperty("checked", true);
    expect(harness.acceptanceRequests).toEqual([]);
    expect(harness.executeRequests).toEqual([]);
  });

  it("recomputes and reshows with inline banner on authn 409 E_MOVE_PLAN_STALE, then confirms with fresh attemptId", async () => {
    const { firstSnapshot, updatedSnapshot, personal } = changedReview();
    const harness = mountE2eDialog({
      initialSnapshot: firstSnapshot,
      destSnapshot: personal,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      planResponder: (index) =>
        index === 2 ? { status: 503, body: {} } : null,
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

    const firstChoice = within(
      await screen.findByRole("radiogroup", { name: "FIRST_VAR" }),
    );
    fireEvent.click(
      firstChoice.getByRole("radio", { name: /Keep this Mac's/u }),
    );
    const region = () =>
      within(screen.getByRole("radiogroup", { name: /REGION/u })).getByRole(
        "radio",
        { name: /Keep this Mac's/u },
      );
    fireEvent.click(region());
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    const failure = await screen.findByTestId("one-plan-move-plan-error");
    expect(failure.classList).toContain("border-destructive/30");
    expect(failure.classList).toContain("bg-destructive/10");
    expect(failure.classList).toContain("text-destructive");
    expect(screen.queryByTestId("one-plan-move-confirm")).toBeNull();
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.acceptanceRequests[0]?.keyChoices).toEqual([
      { key: "keep:replaced:var:FIRST_VAR", choice: "stays" },
      { key: "keep:replaced:penv:claude::REGION", choice: "stays" },
    ]);
    expect(harness.executeRequests).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    const banner = await screen.findByTestId("one-plan-move-stale-banner");
    expect(banner.classList).toContain("text-warning-foreground");
    expect(banner.textContent).toBe(
      "Settings changed while this review was open — review the updated plan before confirming.",
    );
    expect(await screen.findByText(/SECOND_VAR/)).toBeTruthy();
    expect(harness.planCalls).toHaveLength(3);
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.executeRequests).toEqual([]);
    expect(useOnePlanMoveStore.getState().request).not.toBeNull();
    expect(harness.plansServed).toHaveLength(2);
    const refreshedChoice = within(
      screen.getByRole("radiogroup", { name: "FIRST_VAR" }),
    );
    expect(
      refreshedChoice.getByRole("radio", { name: /Use Personal's/u }),
    ).toHaveProperty("checked", true);

    expect(region()).toHaveProperty("checked", true);
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0],
      ).toMatchObject({
        executing: false,
        committed: true,
      }),
    );
    expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();

    expect(harness.acceptanceRequests).toHaveLength(2);
    expect(harness.acceptanceRequests[1]?.expectedPlanHash).toBe(
      harness.plansServed[1]?.planHash,
    );
    expect(harness.acceptanceRequests[1]?.keyChoices).toEqual([
      { key: "keep:replaced:penv:claude::REGION", choice: "stays" },
    ]);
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

  it("masks both secret alternatives in the real move dialog and defaults to Personal", async () => {
    const localSecret = "local-secret-value-123";
    const personalSecret = "personal-secret-value-456";
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        variables: { OPENAI_API_KEY: localSecret },
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "openai",
            sourceKind: "env",
            origin: "local_native",
            hidden: false,
          },
        ],
        providerEnvOverrides: { claude: { SERVICE_TOKEN: null } },
      },
    });
    const personal = makeCloudSnapshot({
      hostCount: 0,
      items: [
        {
          kind: "variable",
          key: "OPENAI_API_KEY",
          os: "any",
          value: { value: personalSecret },
        },
        {
          kind: "env_override",
          key: "claude:SERVICE_TOKEN",
          os: "any",
          value: { value: "personal-only-456" },
        },
      ],
    });
    const harness = mountE2eDialog({
      initialSnapshot: snapshot,
      destSnapshot: personal,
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

    openFor({ hostId: TEST_HOST_ID, from: "local", to: { kind: "personal" } });

    const group = within(
      await screen.findByRole("radiogroup", { name: "OPENAI_API_KEY" }),
    );
    expect(
      group.getByRole("radio", { name: /Use Personal's/u }),
    ).toHaveProperty("checked", true);
    expect(
      group.getByRole("radio", { name: /Keep this Mac's/u }),
    ).toHaveProperty("checked", false);
    expect(group.getAllByText("•••", { exact: true })).toHaveLength(2);
    const table = within(screen.getByRole("table"));
    expect(
      table.getByRole("rowheader", { name: "Claude Code · SERVICE_TOKEN" }),
    ).toBeTruthy();
    expect(table.getByText("Unset")).toBeTruthy();
    expect(table.getByText("•••")).toBeTruthy();
    expect(screen.getAllByRole("radiogroup")).toHaveLength(1);
    expect(screen.queryByText("personal-only-456")).toBeNull();
    expect(screen.queryByText(localSecret)).toBeNull();
    expect(screen.queryByText(personalSecret)).toBeNull();
    const connection = () =>
      within(screen.getByTestId("one-plan-move-section-stay")).getByRole(
        "listitem",
      ).textContent;
    expect(connection()).toBe("OpenAI");
    fireEvent.click(group.getByRole("radio", { name: /Keep this Mac's/u }));
    expect(connection()).toBe("Connected to OpenAI");
    fireEvent.click(group.getByRole("radio", { name: /Use Personal's/u }));
    expect(connection()).toBe("OpenAI");
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0],
      ).toMatchObject({
        executing: false,
        committed: true,
      }),
    );
    expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.acceptanceRequests[0]?.keyChoices).toBeUndefined();
  });

  it("defaults a null Personal variable to Unset while letting the computer value be chosen", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: { variables: { MOVE_VALUE: "computer-value" } },
    });
    const personal = makeCloudSnapshot({
      hostCount: 0,
      items: [
        {
          kind: "variable",
          key: "MOVE_VALUE",
          os: "any",
          value: { value: null },
        },
      ],
    });
    const harness = mountE2eDialog({
      initialSnapshot: snapshot,
      destSnapshot: personal,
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

    openFor({ hostId: TEST_HOST_ID, from: "local", to: { kind: "personal" } });

    const group = within(
      await screen.findByRole("radiogroup", { name: "MOVE_VALUE" }),
    );
    expect(
      group.getByRole("radio", { name: /Use Personal's\s*Unset/u }),
    ).toHaveProperty("checked", true);
    const computerChoice = group.getByRole("radio", {
      name: /Keep this Mac's\s*computer-value/u,
    });
    expect(computerChoice).toHaveProperty("checked", false);

    fireEvent.click(computerChoice);
    expect(computerChoice).toHaveProperty("checked", true);
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0],
      ).toMatchObject({
        executing: false,
        committed: true,
      }),
    );
    expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
    expect(harness.acceptanceRequests[0]?.keyChoices).toEqual([
      { key: "keep:replaced:var:MOVE_VALUE", choice: "stays" },
    ]);
  });

  it.each([
    { team: false, keep: true, old: false },
    { team: false, keep: false, old: false },
    { team: true, keep: true, old: false },
    { team: true, keep: false, old: true },
  ])(
    "reviews OpenCode replacement team=$team keep=$keep old=$old",
    async ({ team, keep, old }) => {
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: team ? "personal" : "local",
        environmentId: team ? TEST_PERSONAL_ENV_ID : null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {
          modelProviders: [
            {
              harnessId: "opencode",
              modelProviderId: "openai",
              sourceKind: "api_key",
              origin: "local_native",
              hidden: false,
            },
          ],
        },
      });
      if (!old) snapshot.telemetry.openCodeKeyWitness = "a".repeat(64);
      const dest = makeCloudSnapshot({
        ...(team
          ? {
              kind: "team" as const,
              environmentId: TEST_TEAM_A_ENV_ID,
              label: "Alpha",
              teamId: TEST_TEAM_A_ID,
            }
          : {}),
        modelProviderKeys: [
          {
            harnessId: "opencode",
            modelProviderId: "openai",
            sourceKind: "api_key",
          },
        ],
      });
      const harness = mountE2eDialog({
        initialSnapshot: snapshot,
        destSnapshot: dest,
        storedSourceTeamSnapshot: null,
        environments: team
          ? [
              personalDescriptor(1),
              makeEnvironmentDescriptor({
                environmentId: TEST_TEAM_A_ENV_ID,
                ownerId: TEST_TEAM_A_ID,
                label: "Alpha",
              }),
            ]
          : [personalDescriptor(0)],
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

      if (team) {
        useSettingsEnvironmentPickStore
          .getState()
          .setPick({ kind: "personal" });
        openFor({
          hostId: TEST_HOST_ID,
          from: "personal",
          to: { kind: "team", teamId: TEST_TEAM_A_ID },
        });
      } else
        openFor({
          hostId: TEST_HOST_ID,
          from: "local",
          to: { kind: "personal" },
        });
      if (old) {
        expect(
          await screen.findByText(
            /Alpha's key will replace this computer's key/,
          ),
        ).toBeTruthy();
        expect(
          screen.queryByRole("radiogroup", { name: "OpenAI key in OpenCode" }),
        ).toBeNull();
        fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
        await waitFor(() => expect(harness.executeRequests).toHaveLength(1));
        expect(harness.acceptanceRequests[0]?.keyChoices).toBeUndefined();
        return;
      }

      const group = within(
        await screen.findByRole("radiogroup", {
          name: "OpenAI key in OpenCode",
        }),
      );
      expect(
        group.getByRole("radio", {
          name: team ? /Use Alpha's key/u : /Use Personal's key/u,
        }),
      ).toHaveProperty("checked", true);
      const computerChoice = group.getByRole("radio", {
        name: /Keep this Mac's/u,
      });
      expect(computerChoice).toHaveProperty("checked", false);

      if (keep) fireEvent.click(computerChoice);
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0],
        ).toMatchObject({
          executing: false,
          committed: true,
        }),
      );
      expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
      expect(harness.acceptanceRequests[0]?.keyChoices).toEqual([
        {
          key:
            (keep ? "keep:" : "keep:shared:") +
            "replaced:model-key:opencode::openai",
          choice: "stays",
        },
      ]);
    },
  );

  it("separates lost Personal connectors and keys from connectors in the provider’s own setup", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "personal",
      environmentId: TEST_PERSONAL_ENV_ID,
      teamId: null,
      detectedPathVersions: {},
      nativeMcpServers: { codex: { "computer-use": false, node_repl: true } },
      declarative: {
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "openai",
            origin: "traycer_cloud",
            sourceKind: "api_key",
            hidden: false,
          },
        ],
        mcpServers: [
          ...["GitHub", "internal-docs", "computer-use"].map((name) => ({
            scope: "machine_only" as const,
            harnessId: "codex",
            sourceLabel: "host_override",
            name,
            transport: "stdio" as const,
            command: name,
            enabled: true,
          })),
          ...["shared-removed", "computer-use"].map((name) => ({
            scope: "environment" as const,
            name,
            transport: "stdio" as const,
            command: name,
            enabledByHarness: { codex: true },
          })),
          {
            scope: "machine_only",
            harnessId: "claude",
            sourceLabel: "host_override",
            name: "unknown-switch",
            transport: "stdio",
            command: "example",
            enabled: false,
          },
        ],
      },
    });
    mountE2eDialog({
      initialSnapshot: snapshot,
      providerConnectorKeys: new Set(["claude:unknown-switch"]),
      destSnapshot: null,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1)],
      registeredOwner: undefined,
      manifest: fullHostManifest(),
      acceptanceResponder: () => null,
      executeResponder: null,
      extraHostHandlers: {},
    });
    openFor({ hostId: TEST_HOST_ID, from: "personal", to: { kind: "local" } });
    expect(
      reviewCells(await screen.findByTestId("one-plan-move-review-body")),
    ).toEqual([
      [
        "Removed from this Mac",
        ["Codex", "Connectors: GitHub, internal-docs"],
        ["OpenCode", "OpenAI"],
        ["Connectors", "shared-removed"],
      ],
      [
        "Kept on this Mac",
        ["Claude Code", "Connectors: unknown-switch"],
        ["Codex", "Connectors: node_repl, computer-use (off)"],
      ],
    ]);
    expect(
      screen.queryByText(`${TEST_HOST_NAME} keeps what it uses now.`),
    ).toBeNull();
  });

  it("draws every protocol row category and setting kind from the reviewed plan", async () => {
    const rows: MoveRow[] = [];
    const review = async (
      snapshot: HostEffectiveSettingsSnapshot,
      destSnapshot: MoveCloudEnvironmentSnapshot | null,
    ) => {
      const from = snapshot.bindingKind;
      const team = from === "team";
      const harness = mountE2eDialog({
        initialSnapshot: snapshot,
        destSnapshot,
        storedSourceTeamSnapshot: null,
        environments: [
          personalDescriptor(0),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_A_ENV_ID,
            ownerId: TEST_TEAM_A_ID,
            label: "Alpha",
          }),
        ],
        registeredOwner: team
          ? { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" }
          : undefined,
        skills: team
          ? { before: [{ key: "store:team", name: "team-review" }], after: [] }
          : undefined,
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: null,
        extraHostHandlers: {},
      });
      openFor({
        hostId: TEST_HOST_ID,
        from,
        to: destSnapshot === null ? { kind: "local" } : { kind: "personal" },
      });
      const body = await screen.findByTestId("one-plan-move-review-body");
      rows.push(...harness.plansServed[0].rows);
      const cells = reviewCells(body);
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      cleanup();
      return cells;
    };
    const base = {
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      detectedPathVersions: {},
      teamId: null,
    } as const;
    const local = makeEffectiveSnapshot({
      ...base,
      bindingKind: "local",
      environmentId: null,
      declarative: {
        providerEnabled: {
          claude: true,
          codex: true,
          antigravity: true,
          opencode: true,
        },
        providerAccounts: [
          { harnessId: "claude", label: "Work", shared: false },
        ],
        cliSelections: {
          codex: { selection: "path", path: null, pinnedVersion: null },
        },
        autoJudge: { claude: "provider" },
        providerOptions: { claude: { nativeMemory: true } },
        providerEnvOverrides: { claude: { REGION: "west", TOKEN: null } },
        variables: { LANG: "en", EDITOR: "vim" },
        shell: { path: "/bin/zsh", args: [] },
        mcpServers: [
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "archive",
            enabled: false,
            transport: "stdio",
            command: "example",
            sourceLabel: "native_config",
          },
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "docs",
            enabled: true,
            transport: "stdio",
            command: "example",
            sourceLabel: "native_config",
          },
          {
            scope: "environment",
            name: "wiki",
            transport: "http",
            url: "https://wiki.example",
            enabledByHarness: { claude: true, codex: false },
          },
        ],
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "openai",
            origin: "local_native",
            hidden: false,
            sourceKind: "oauth",
          },
          {
            harnessId: "opencode",
            modelProviderId: "example",
            origin: "traycer_cloud",
            hidden: false,
            sourceKind: "config",
          },
        ],
      },
    });
    expect(
      await review(
        local,
        makeCloudSnapshot({
          items: [
            {
              kind: "variable",
              key: "LANG",
              os: "any",
              value: { value: "en" },
            },
            {
              kind: "variable",
              key: "EDITOR",
              os: "any",
              value: { value: "code" },
            },
            {
              kind: "variable",
              key: "PAGER",
              os: "any",
              value: { value: "less" },
            },
          ],
        }),
      ),
    ).toEqual([
      ["Different in Personal", ["EDITOR", "code", "vim"]],
      ["From Personal", ["Variables", "PAGER"]],
      [
        "Shared with your computers in Personal",
        [
          "Claude Code",
          "Account: Work",
          "Permissions · Claude Code's classifier",
          "CLI options · Memory On",
          "REGION",
        ],
        ["OpenCode", "Turned on", "example"],
        ["Shell", "/bin/zsh"],
        ["Connectors", "wiki (off for Codex)"],
      ],
      [
        "Stays the same on this Mac",
        ["Claude Code", "TOKEN stays cleared"],
        [
          "Codex",
          "Uses the Codex installed on this Mac",
          "Connectors: docs, archive (off)",
        ],
        ["OpenCode", "Connected to OpenAI"],
        ["Variables", "LANG"],
      ],
    ]);
    expect(
      await review(
        makeEffectiveSnapshot({
          ...base,
          bindingKind: "personal",
          environmentId: TEST_PERSONAL_ENV_ID,
          declarative: {
            cliSelections: {
              codex: { selection: "path", path: null, pinnedVersion: null },
            },
          },
        }),
        null,
      ),
    ).toEqual([
      ["Kept on this Mac", ["Codex", "Uses the Codex installed on this Mac"]],
    ]);
    expect(
      await review(
        makeEffectiveSnapshot({
          ...base,
          bindingKind: "team",
          teamId: TEST_TEAM_A_ID,
          environmentId: TEST_TEAM_A_ENV_ID,
          declarative: { variables: { LANG: "en" } },
        }),
        null,
      ),
    ).toEqual([
      ["Who can reach this computer", "Members of Alpha→Only you"],
      [
        "Removed from this Mac",
        ["Variables", "LANG"],
        ["Skills", "team-review"],
      ],
    ]);
    expect(new Set(rows.map((row) => row.category))).toEqual(
      new Set(MOVE_ROW_CATEGORIES),
    );
    expect(new Set(rows.map((row) => row.settingKind))).toEqual(
      new Set(MOVE_ROW_SETTING_KINDS),
    );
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

  it("reloads from the other team once and shows a second placement refusal", async () => {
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
      acceptanceResponder: () => ({
        status: 409,
        body: { code: "move_direction_mismatch" },
      }),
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
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    expect((await screen.findByTestId("one-plan-move-error")).textContent).toBe(
      "The settings request was refused.",
    );
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.acceptanceRequests[0]?.sourceSnapshot).toMatchObject({
      environmentId: TEST_TEAM_B_ENV_ID,
    });
    expect(harness.executeRequests).toEqual([]);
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
    installLegendListTestClock();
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
    // Cover even the longest default Query retry delay after the refusal.
    await advanceLegendListTime(30_001);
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
    installLegendListTestClock();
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
    await advanceLegendListTime(30_001);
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

  it("turns the review into progress in the same dialog before acceptance answers", async () => {
    const harness = mountConfirmableLocalToPersonal();
    const held = harness.holdAcceptance();
    openFor({ hostId: TEST_HOST_ID, from: "local", to: { kind: "personal" } });
    const confirm = await screen.findByTestId("one-plan-move-confirm");
    const frame = screen.getByRole("dialog");
    const settings = render(<MoveBackdrop>Atlas on Local</MoveBackdrop>);
    try {
      fireEvent.click(confirm);
      await held.reached;
      settings.rerender(<MoveBackdrop>Atlas · Moving…</MoveBackdrop>);
      expect(settings.container.textContent).toBe("Atlas on Local");
      expect(screen.getByRole("dialog")).toBe(frame);
      expect(frame.textContent).toContain(
        `Moving ${TEST_HOST_NAME} to Personal`,
      );
      expect(screen.queryByTestId("one-plan-move-confirm")).toBeNull();
      fireEvent.click(within(frame).getByRole("button", { name: "Close" }));
      expect(settings.container.textContent).toBe("Atlas · Moving…");
    } finally {
      held.release();
    }
    await waitFor(() => expect(harness.executeRequests).toHaveLength(1));
    expect(useOnePlanMoveStore.getState().request).toBeNull();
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

    const button = screen.getByTestId("one-plan-move-confirm");
    await holdingNotifications(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
      await held.reached;
    });
    await act(async () => {
      held.release();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0],
      ).toMatchObject({
        executing: false,
        committed: true,
      }),
    );
    expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();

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

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
      // setImmediate marks the next task without advancing the frozen timers.
      const first = await Promise.race([
        held.reached.then(() => "sent"),
        new Promise<string>((resolve) => {
          setImmediate(() => resolve("deferred"));
        }),
      ]);
      expect(first).toBe("sent");
    } finally {
      vi.useRealTimers();
      held.release();
    }
    await waitFor(() =>
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0],
      ).toMatchObject({
        executing: false,
        committed: true,
      }),
    );
    expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
    expect(harness.acceptanceRequests).toHaveLength(1);
  });

  it.each(["switch", "pause", "switch back"])(
    "does not start execute when the accepting account changes during a held acceptance (%s)",
    async (change) => {
      const harness = mountConfirmableLocalToPersonal();
      const held = harness.holdAcceptance();
      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
      fireEvent.click(await screen.findByTestId("one-plan-move-confirm"));
      await held.reached;
      act(() => {
        if (change === "pause") {
          useAuthStore.setState({ status: "unverified" });
        } else {
          useAuthStore.setState({
            contextMetadata: { userId: "user-next", username: "user-next" },
          });
          if (change === "switch back")
            useAuthStore.setState({
              contextMetadata: { userId: TEST_USER_ID, username: TEST_USER_ID },
            });
        }
      });
      held.release();
      await waitFor(() =>
        expect(
          harness.queryClient.isMutating({
            mutationKey: onePlanMoveKeys.confirm(),
          }),
        ).toBe(0),
      );
      expect(harness.acceptanceRequests).toHaveLength(1);
      expect(harness.executeRequests).toEqual([]);
      expect(useSettingsEnvironmentPickStore.getState().pendingMoves).toEqual(
        [],
      );
      expect(boundary.openedHostTargets).toEqual([]);
    },
  );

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
      planResponder: (index) =>
        index === 2 ? { status: 503, body: {} } : null,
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
    await screen.findByTestId("one-plan-move-plan-error");
    expect(screen.queryByTestId("one-plan-move-confirm")).toBeNull();
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(harness.executeRequests).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(
      (await screen.findByTestId("one-plan-move-stale-banner")).textContent,
    ).toBe(
      "Settings changed while this review was open — review the updated plan before confirming.",
    );
    expect(await screen.findByText(/HOST_DRIFT_VAR/)).toBeTruthy();
    expect(harness.planCalls).toHaveLength(3);
    expect(harness.acceptanceRequests).toHaveLength(1);
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(boundary.openedHostTargets).toEqual([]);

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0],
      ).toMatchObject({
        executing: false,
        committed: true,
      }),
    );
    expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
    expect(harness.executeRequests).toHaveLength(2);
    expect(harness.executeRequests[1]?.planHash).toBe(
      harness.plansServed[1]?.planHash,
    );
  });

  it.each([
    "stale",
    "stale during verification",
    "pending installation on account switch",
    "account switches before submission",
    "lost after dismissal",
    "refused after dismissal",
  ] as const)(
    "personal_to_local sends signed-in/skip/untouched choices and protects submitted sign-ins when %s",
    async (answer) => {
      let answerExecute = (): void => undefined;
      const executing = new Promise<void>((resolve) => {
        answerExecute = resolve;
      });
      let answerStatus = (): void => undefined;
      const status = new Promise<void>((resolve) => {
        answerStatus = resolve;
      });
      const dismissed =
        answer === "lost after dismissal" ||
        answer === "refused after dismissal";
      let installing = false;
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
        watchMove:
          answer === "lost after dismissal" ||
          answer === "pending installation on account switch",
        executeResponder: async (attempt, request) => {
          if (dismissed) {
            await executing;
            if (answer === "refused after dismissal")
              return { outcome: "plan_stale", newEnvironmentId: null };
            const lost = new RetryableTransportError({
              replaySafetyFromKey: false,
              code: "RPC_ERROR",
              message: "Host restarted",
              requestId: "lost-stop",
              method: "environment.move.execute",
              fatalDetails: null,
            });
            markMayHaveReachedHost(lost);
            throw lost;
          }
          if (answer === "pending installation on account switch") {
            installing = true;
            return {
              outcome: "completed",
              newEnvironmentId: null,
              newSharingGeneration: 3,
              profileResults: [
                {
                  providerId: "codex",
                  profileId: "work",
                  signIn: "installation-pending",
                },
              ],
            };
          }
          if (attempt === 1) {
            if (answer === "stale during verification") await executing;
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
          "environment.status": async () => {
            if (!harness.executeRequests.length)
              return environmentStatusFixture({});
            await status;
            return environmentStatusFixture({
              principal: null,
              stoppedAt: 1,
              planes: { records: "local", broker: "local", room: "local" },
              setup: null,
            });
          },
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
          "providers.awaitLogin": async () => {
            if (installing) await executing;
            return {
              state: null,
              existingProfileId: null,
              codeRejected: false,
              refusal: null,
              installation: null,
              profileOutcome: { kind: "staged-for-leave", profileId: "work" },
            };
          },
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

      const switchAccount = () =>
        act(() => {
          useAuthStore.setState({
            contextMetadata: { userId: "user-next", username: "user-next" },
          });
        });
      if (answer === "account switches before submission") {
        switchAccount();
        expect(useOnePlanMoveStore.getState().request).toBeNull();
        expect(
          harness.queryClient.getMutationCache().findAll({
            mutationKey: providersMutationKeys.cancelLogin(),
          }),
        ).toHaveLength(0);
        expect(harness.acceptanceRequests).toEqual([]);
        return;
      }
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      if (answer === "pending installation on account switch") {
        try {
          await waitFor(() =>
            expect(
              useSettingsEnvironmentPickStore.getState().pendingMoves[0]
                ?.committed,
            ).toBe(true),
          );
          answerStatus();
          fireEvent.click(
            await screen.findByTestId("move-progress-dialog-done"),
          );
          const pending = () =>
            harness.queryClient.getMutationCache().find({
              mutationKey: providersMutationKeys.awaitLogin(),
              status: "pending",
            });
          await waitFor(() => expect(pending()).toBeDefined());
          const variables: unknown = pending()?.state.variables;
          if (
            typeof variables !== "object" ||
            variables === null ||
            !("signal" in variables) ||
            !(variables.signal instanceof AbortSignal)
          )
            throw new Error("Missing pending installation signal");
          expect(variables.signal.aborted).toBe(false);
          expect(useOnePlanMoveStore.getState().request).toBeNull();
          const waiting = toast
            .getToasts()
            .find(
              (notice) =>
                "title" in notice && notice.title === "Work: Not ready yet",
            );
          expect(waiting).toBeDefined();
          switchAccount();
          expect(variables.signal.aborted).toBe(true);
          expect(
            toast.getToasts().some((notice) => notice.id === waiting?.id),
          ).toBe(false);
        } finally {
          answerExecute();
          answerStatus();
        }
        return;
      }
      if (answer === "stale during verification") {
        await waitFor(() => expect(harness.executeRequests).toHaveLength(1));
        act(() => useAuthStore.setState({ status: "unverified" }));
        answerExecute();
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(0),
        );
        act(() => useAuthStore.setState({ status: "signed-in" }));
      }
      if (dismissed) {
        await waitFor(() => expect(harness.executeRequests).toHaveLength(1));
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0],
        ).toMatchObject({
          executing: true,
          move: { acceptanceId: TEST_ACCEPTANCE_ID },
        });
        fireEvent.click(
          within(screen.getByTestId("one-plan-move-dialog")).getByRole(
            "button",
            { name: "Close" },
          ),
        );
        await waitFor(() =>
          expect(useOnePlanMoveStore.getState().request).toBeNull(),
        );
        expect(harness.cancelRequests).toHaveLength(0);
        answerExecute();
        if (answer === "refused after dismissal") {
          await waitFor(() => expect(harness.cancelRequests).toHaveLength(1));
          expect(useStopNotesStore.getState().notes).toHaveLength(0);
          return;
        }
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(1),
        );
        expect(useMoveProgressDialogStore.getState().target).toBeNull();
        expect(harness.cancelRequests).toHaveLength(0);
        expect(useStopNotesStore.getState().notes).toHaveLength(0);
        expect(
          useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
        ).toBe(false);
        answerStatus();
        await waitFor(() =>
          expect(
            useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
          ).toBe(true),
        );
        expect(useStopNotesStore.getState().notes).toHaveLength(1);
        expect(harness.cancelRequests).toHaveLength(0);
        const note = useStopNotesStore.getState().notes.at(0);
        const results = [
          {
            providerId: "codex",
            profileId: "work",
            signIn: "installation-failed",
          },
        ] as const;
        expect(note?.lines(results)).toHaveLength(1);
        act(() => {
          useAuthStore.setState({
            contextMetadata: { userId: "bob", username: "bob" },
          });
          useAuthStore.setState({
            contextMetadata: { userId: TEST_USER_ID, username: TEST_USER_ID },
          });
        });
        expect(note?.lines(results)).toEqual([]);
        return;
      }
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

      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0],
        ).toMatchObject({
          executing: false,
          committed: true,
        }),
      );
      expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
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
    },
  );

  it("keeps progress in the same dialog keyed by planId when execute fails with unknown transport outcome", async () => {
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
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.executing,
      ).toBe(false),
    );
    expect(screen.getByTestId("one-plan-move-dialog")).toBeTruthy();
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves[0]
        ?.progressTarget,
    ).toMatchObject({
      hostId: TEST_HOST_ID,
      hostName: TEST_HOST_NAME,
      planId,
      acceptanceId: TEST_ACCEPTANCE_ID,
      destinationLabel: "Alpha",
      destinationKind: "team",
      targetEnvironmentId: TEST_TEAM_A_ENV_ID,
      movedCount: ANY_COUNT,
      // The answer was lost, so the commit's generation is the plan's plus one.
      commitGeneration: (harness.plansServed[0]?.sharingGeneration ?? 0) + 1,
      commitKnown: false,
    });
  });

  it.each(["lost", "completed"] as const)(
    "settles a %s Personal to Team execute after the computer disconnects",
    async (outcome) => {
      const answer = Promise.withResolvers<void>();
      const harness = mountE2eDialog({
        initialSnapshot: makeEffectiveSnapshot({
          hostId: TEST_HOST_ID,
          hostOs: "macos",
          bindingKind: "personal",
          environmentId: TEST_PERSONAL_ENV_ID,
          teamId: null,
          detectedPathVersions: {},
          declarative: {},
        }),
        destSnapshot: makeCloudSnapshot({
          kind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
          teamId: TEST_TEAM_A_ID,
        }),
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
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: async (_attempt, request) => {
          await answer.promise;
          if (outcome === "lost") {
            const error = new RetryableTransportError({
              replaySafetyFromKey: false,
              code: "RPC_ERROR",
              message: "The relay did not answer.",
              requestId: "req-lost-during-disconnect",
              method: "environment.move.execute",
              fatalDetails: null,
            });
            markMayHaveReachedHost(error);
            throw error;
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
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
      openFor({
        hostId: TEST_HOST_ID,
        from: "personal",
        to: { kind: "team", teamId: TEST_TEAM_A_ID },
      });
      fireEvent.click(await screen.findByTestId("one-plan-move-confirm"));
      await waitFor(() => expect(harness.executeRequests).toHaveLength(1));

      try {
        harness.disconnect();
        expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
        expect(
          screen.queryByTestId("move-progress-dialog-cant-reach"),
        ).toBeNull();
      } finally {
        answer.resolve();
      }
      await waitFor(() => {
        expect(screen.getByTestId("one-plan-move-dialog")).toBeTruthy();
        expect(
          useSettingsEnvironmentPickStore
            .getState()
            .inFlightMoves.has(TEST_HOST_ID),
        ).toBe(false);
      });
      expect(harness.acceptanceRequests).toHaveLength(1);
      expect(harness.executeRequests).toMatchObject([
        { direction: "personal_to_team", acceptanceId: TEST_ACCEPTANCE_ID },
      ]);
      const { pick, pendingMoves } = useSettingsEnvironmentPickStore.getState();
      expect(pendingMoves).toMatchObject([
        {
          executing: false,
          committed: outcome === "completed",
          move: { hostId: TEST_HOST_ID, acceptanceId: TEST_ACCEPTANCE_ID },
          progressTarget: {
            planId: harness.plansServed[0]?.planId,
            targetEnvironmentId: TEST_TEAM_A_ENV_ID,
          },
        },
      ]);
      expect(useMoveProgressDialogStore.getState().target).toBeNull();
      expect(pick).toEqual({ kind: "personal" });
      expect(boundary.openedHostTargets).toEqual([]);
    },
  );

  describe("an answer that lands after the account changed", () => {
    async function switchBeforeAnswer(
      harness: E2eHarness,
      release: () => void,
    ): Promise<void> {
      await waitFor(() => expect(harness.executeRequests).toHaveLength(1));
      const filter = { mutationKey: onePlanMoveKeys.confirm() };
      expect(harness.queryClient.isMutating(filter)).toBe(1);
      act(() => {
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: "user-next", username: "user-next" },
        });
      });
      release();
      await waitFor(() => {
        expect(harness.queryClient.isMutating(filter)).toBe(0);
        expect(
          screen.queryByTestId("one-plan-move-confirm-spinner"),
        ).toBeNull();
      });
      expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-next");
      expect(useSettingsEnvironmentPickStore.getState().pendingMoves).toEqual(
        [],
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
      ).toBe(false);
      expect(useMoveProgressDialogStore.getState().target).toBeNull();
      expect(boundary.openedHostTargets).toEqual([]);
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
      const answer = Promise.withResolvers<void>();
      const harness = mountE2eDialog({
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
        executeResponder: async () => {
          await answer.promise;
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

      await switchBeforeAnswer(harness, answer.resolve);
    });

    it("writes no pick, remembers no Keep local and opens no host page for a completed move", async () => {
      const answer = Promise.withResolvers<void>();
      const harness = mountE2eDialog({
        initialSnapshot: localSnapshot(),
        destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(0)],
        registeredOwner: undefined,
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: async (_attempt, request) => {
          await answer.promise;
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

      await switchBeforeAnswer(harness, answer.resolve);
    });
  });

  it.each<{
    readonly name: string;
    readonly to: MoveDestination;
    readonly dest: MoveCloudEnvironmentSnapshot | null;
    readonly dismiss?: boolean;
    readonly pause?: boolean;
  }>([
    {
      name: "team → Local during a verification pause",
      to: { kind: "local" },
      dest: null,
      pause: true,
    },
    {
      name: "team → team, dismissed before choosing C",
      to: { kind: "team", teamId: TEST_TEAM_B_ID },
      dest: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_B_ENV_ID,
        label: "Beta",
        teamId: TEST_TEAM_B_ID,
      }),
      dismiss: true,
    },
    {
      name: "team → team",
      to: { kind: "team", teamId: TEST_TEAM_B_ID },
      dest: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_B_ENV_ID,
        label: "Beta",
        teamId: TEST_TEAM_B_ID,
      }),
    },
    {
      name: "team → Personal",
      to: { kind: "personal" },
      dest: makeCloudSnapshot({ hostCount: 0 }),
    },
    {
      name: "team → Local",
      to: { kind: "local" },
      dest: null,
    },
  ])(
    "$name with execute's answer lost keeps the chosen page until confirmation",
    async (spec) => {
      let release = (): void => undefined;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      const harness = mountE2eDialog({
        watchMove: spec.dismiss === true || spec.pause === true,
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
        executeResponder: async () => {
          if (spec.dismiss === true || spec.pause === true) await waiting;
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
        extraHostHandlers: {
          "environment.status": () =>
            environmentStatusFixture({
              ...(spec.pause === true
                ? {
                    principal: null,
                    planes: {
                      records: "local" as const,
                      broker: "local" as const,
                      room: "local" as const,
                    },
                  }
                : { principal: { kind: "team" as const, teamName: "Alpha" } }),
              sharingGeneration:
                (harness.plansServed[0]?.sharingGeneration ?? 0) +
                (spec.pause === true ? 1 : 0),
              setup: null,
              moveDestination: null,
            }),
        },
      });

      const source = {
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
      } as const;
      useSettingsEnvironmentPickStore.getState().setPick(source);
      openFor({ hostId: TEST_HOST_ID, from: "team", to: spec.to });
      await screen.findByTestId("one-plan-move-review-body");
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      if (spec.pause === true) {
        await waitFor(() => expect(harness.executeRequests).toHaveLength(1));
        act(() => useAuthStore.setState({ status: "unverified" }));
        release();
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves[0],
          ).toMatchObject({
            executing: false,
            userId: TEST_USER_ID,
            move: { acceptanceId: TEST_ACCEPTANCE_ID },
          }),
        );
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(source);
        expect(boundary.openedHostTargets).toEqual([]);
        expect(
          useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
        ).toBe(false);
        act(() => useAuthStore.setState({ status: "signed-in" }));
        fireEvent.click(await screen.findByTestId("move-progress-dialog-done"));
        await waitFor(() =>
          expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
            kind: "local",
            hostId: TEST_HOST_ID,
            hostName: TEST_HOST_NAME,
          }),
        );
        expect(boundary.openedHostTargets).toHaveLength(1);
        expect(harness.executeRequests).toHaveLength(1);
        expect(harness.acceptanceRequests).toHaveLength(1);
        expect(useOnePlanMoveStore.getState().request).toBeNull();
        return;
      }
      if (spec.dismiss === true) {
        await waitFor(() => expect(harness.executeRequests).toHaveLength(1));
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0],
        ).toMatchObject({
          executing: true,
          move: { acceptanceId: TEST_ACCEPTANCE_ID },
        });
        fireEvent.click(
          within(screen.getByTestId("one-plan-move-dialog")).getByRole(
            "button",
            { name: "Close" },
          ),
        );
        await waitFor(() =>
          expect(useOnePlanMoveStore.getState().request).toBeNull(),
        );
        const newer = {
          kind: "team",
          environmentId: TEST_TEAM_C_ENV_ID,
        } as const;
        const opened: string[] = [];
        const unsubscribe = useMoveProgressDialogStore.subscribe(
          ({ target }) => {
            if (target !== null) opened.push(target.hostId);
          },
        );
        try {
          act(() => useSettingsEnvironmentPickStore.getState().setPick(newer));
          const watched = vi.fn();
          const stop = useSettingsEnvironmentPickStore.subscribe((next) => {
            if (next.pendingMoves.some((entry) => entry.executing !== true))
              watched();
          });
          try {
            release();
            await waitFor(() => expect(watched).toHaveBeenCalled());
            await waitFor(() =>
              expect(
                useSettingsEnvironmentPickStore.getState().pendingMoves,
              ).toHaveLength(0),
            );
          } finally {
            stop();
          }
          expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
            newer,
          );
          expect(opened).toEqual([]);
          expect(boundary.openedHostTargets).toEqual([]);
          expect(harness.executeRequests).toHaveLength(1);
        } finally {
          unsubscribe();
        }
        return;
      }
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.executing,
        ).toBe(false),
      );
      expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
      expect(harness.executeRequests).toHaveLength(1);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(source);
      expect(boundary.openedHostTargets).toEqual([]);
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
      ).toBe(false);
      expect(useStopNotesStore.getState().notes).toEqual([]);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0]
          ?.progressTarget,
      ).toMatchObject({
        planId: harness.plansServed.at(-1)?.planId,
        commitKnown: false,
      });
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.move,
      ).toMatchObject({
        destinationKind: spec.to.kind,
        ...(spec.to.kind === "team"
          ? { targetEnvironmentId: TEST_TEAM_B_ENV_ID }
          : {}),
      });
    },
  );

  it("settles a live team → Local move whose execute reply was lost during restart once the host reports Local planes at awaiting_consent", async () => {
    let settledOnLocal = false;
    const harness = mountE2eDialog({
      watchMove: true,
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
        detectedPathVersions: {},
        declarative: { variables: { VAR_A: "1" } },
      }),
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
      registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
      manifest: fullHostManifest(),
      acceptanceResponder: () => null,
      executeResponder: () => {
        settledOnLocal = true;
        const lostError = new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "The relay did not answer.",
          requestId: "req-lost-g10",
          method: "environment.move.execute",
          fatalDetails: null,
        });
        markMayHaveReachedHost(lostError);
        throw lostError;
      },
      extraHostHandlers: {
        "environment.status": () => {
          if (harness.executeRequests.length === 0)
            return environmentStatusFixture({
              principal: { kind: "team", teamName: "Alpha" },
              sharingGeneration: 2,
            });
          return settledOnLocal
            ? environmentStatusFixture({
                principal: { kind: "personal" },
                planes: {
                  records: "local",
                  broker: "local",
                  room: "local",
                },
                sharingGeneration:
                  (harness.plansServed.at(-1)?.sharingGeneration ?? 0) + 1,
                setup: {
                  stage: "moving_settings",
                  state: "awaiting_consent",
                },
                moveDestination: null,
              })
            : environmentStatusFixture({
                principal: { kind: "team", teamName: "Alpha" },
                sharingGeneration:
                  harness.plansServed.at(-1)?.sharingGeneration ?? 0,
                setup: { stage: "moving_settings", state: "running" },
                moveDestination: { kind: "local" },
              });
        },
      },
    });

    const source = {
      kind: "team",
      environmentId: TEST_TEAM_A_ENV_ID,
    } as const;
    useSettingsEnvironmentPickStore.getState().setPick(source);
    openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });
    await screen.findByTestId("one-plan-move-review-body");
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    await waitFor(() =>
      expect(screen.getByText(`${TEST_HOST_NAME} is on Local`)).toBeTruthy(),
    );
    expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(0);
    expect(
      useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
    ).toBe(true);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(source);
    fireEvent.click(screen.getByTestId("move-progress-dialog-done"));
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: TEST_HOST_ID,
      hostName: TEST_HOST_NAME,
    });
    expect(boundary.openedHostTargets).toEqual([
      expect.objectContaining({
        hostId: TEST_HOST_ID,
        tab: "overview",
      }),
    ]);
  });

  describe("environment.move.execute conflict reasons", () => {
    it.each(["owed", "not_followed"])(
      "%s keeps the same frame after commit and waits for the serving host before following",
      async (reason) => {
        const { harness, listReadsBeforeConfirm } =
          await confirmConflict(reason);
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves[0]
              ?.committed,
          ).toBe(true),
        );
        expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0]
            ?.progressTarget,
        ).toMatchObject({
          hostId: TEST_HOST_ID,
          hostName: TEST_HOST_NAME,
          planId: harness.plansServed[0]?.planId,
          acceptanceId: TEST_ACCEPTANCE_ID,
          destinationLabel: "Personal",
          destinationKind: "personal",
          targetEnvironmentId: TEST_PERSONAL_ENV_ID,
          movedCount: ANY_COUNT,
          commitGeneration:
            (harness.plansServed[0]?.sharingGeneration ?? 0) + 1,
          // The host said the cloud committed it: never read as uncommitted.
          commitKnown: true,
        });
        expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
        expect(boundary.openedHostTargets).toEqual([]);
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
          useSettingsEnvironmentPickStore.getState().pendingMoves[0]
            ?.progressTarget?.commitGeneration,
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
      expect(screen.getByText("V1, V2, V3 and 3 more")).toBeTruthy();
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0]
            ?.progressTarget?.movedCount,
        ).toBe(6),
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

  describe("released Move routes", () => {
    function installSingleDefault() {
      const page = namedComputerPage();
      act(() =>
        useAuthStore.setState({
          contextMetadata: {
            userId: TEST_USER_ID,
            username: TEST_USER_ID,
            directory: {
              ...page,
              owners: [{ ...page.owners[0], total: 1 }],
              authorized: [page.authorized[0]],
            },
          },
        }),
      );
    }

    it.each(["local", "personal"] as const)(
      "executes Move 1.0 from %s when Personal Default is the only environment",
      async (from) => {
        const local = from === "local";
        const harness = mountE2eDialog({
          initialSnapshot: makeEffectiveSnapshot({
            hostId: TEST_HOST_ID,
            hostOs: "macos",
            teamId: null,
            detectedPathVersions: {},
            declarative: { variables: { FIRST_VAR: "one" } },
            bindingKind: from,
            environmentId: local ? null : TEST_PERSONAL_ENV_ID,
          }),
          destSnapshot: local ? makeCloudSnapshot({ hostCount: 0 }) : null,
          storedSourceTeamSnapshot: null,
          environments: [personalDescriptor(local ? 0 : 1)],
          registeredOwner: undefined,
          manifest: {
            ...fullHostManifest(),
            "environment.move.execute": { major: 1, minor: 0 },
          },
          acceptanceResponder: () => null,
          executeResponder: (_attempt, request) => ({
            outcome: "completed",
            newEnvironmentId: request.targetEnvironmentId,
            newSharingGeneration: 3,
            profileResults: [],
          }),
          extraHostHandlers: {
            "environment.move.stopPreview": () => ({
              managed: [],
              needsChoice: [],
              personalProfiles: [],
            }),
          },
        });
        installSingleDefault();
        openFor({
          hostId: TEST_HOST_ID,
          from,
          to: local ? { kind: "personal" } : { kind: "local" },
        });
        const confirm = await screen.findByTestId("one-plan-move-confirm");
        await waitFor(() =>
          expect(confirm.hasAttribute("disabled")).toBe(false),
        );
        fireEvent.click(confirm);
        await waitFor(() =>
          expect(harness.executeRequests).toMatchObject([
            {
              direction: local ? "local_to_personal" : "personal_to_local",
              acceptanceId: TEST_ACCEPTANCE_ID,
              targetEnvironmentId: local ? TEST_PERSONAL_ENV_ID : null,
            },
          ]),
        );
      },
    );

    it.each([true, false])(
      "hands off local_to_personal to useMoveSheetStore (directory=%s)",
      async (single) => {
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

        if (single) installSingleDefault();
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
      },
    );

    it.each([true, false])(
      "renders StopSharingSession directly on personal_to_local (directory=%s)",
      async (single) => {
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

        if (single) installSingleDefault();
        openFor({
          hostId: TEST_HOST_ID,
          from: "personal",
          to: { kind: "local" },
        });

        expect(await screen.findByTestId("stop-sharing-sheet")).toBeTruthy();
        expect(screen.queryByTestId("one-plan-move-dialog")).toBeNull();
      },
    );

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
      fireEvent.click(await screen.findByTestId("move-progress-dialog-done"));
      expect(harness.acceptanceRequests[0]).toMatchObject({
        direction: "team_to_local",
        sourceSnapshot: null,
        commitNow: true,
      });
      expect(harness.executeRequests).toEqual([]);
    });
  });

  describe("running and unresolved move guards (4988158514)", () => {
    it("preserves the running and lost move across dismissal, card reopen, and fresh review, allows another host independently, and recovers once", async () => {
      let releaseExecute = (): void => undefined;
      const heldExecute = new Promise<void>((resolve) => {
        releaseExecute = resolve;
      });
      let releaseSettledStatus = (): void => undefined;
      const heldSettledStatus = new Promise<void>((resolve) => {
        releaseSettledStatus = resolve;
      });
      let executeLost = false;
      const initialSnapshot = localMoveSnapshot();
      const harness = mountE2eDialog({
        watchMove: true,
        showMoveCard: true,
        initialSnapshot,
        destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(0)],
        registeredOwner: undefined,
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        verdictResponder: () => ({
          status: 200,
          body: {
            state: "consumed",
            acceptanceId: TEST_ACCEPTANCE_ID,
            result: {
              targetKind: "one_plan",
              commit: {
                acceptanceId: TEST_ACCEPTANCE_ID,
                direction: "local_to_personal",
                sharingGeneration: 3,
                targetEnvironmentId: TEST_PERSONAL_ENV_ID,
                environmentId: TEST_PERSONAL_ENV_ID,
              },
            },
          },
        }),
        executeResponder: async () => {
          await heldExecute;
          executeLost = true;
          const lostError = new RetryableTransportError({
            replaySafetyFromKey: false,
            code: "RPC_ERROR",
            message: "The relay did not answer.",
            requestId: "req-lost-card-reopen",
            method: "environment.move.execute",
            fatalDetails: null,
          });
          markMayHaveReachedHost(lostError);
          throw lostError;
        },
        extraHostHandlers: {
          "environment.status": async () => {
            if (!harness.executeRequests.length)
              return environmentStatusFixture({});
            if (!executeLost) {
              return environmentStatusFixture({
                principal: null,
                planes: {
                  records: "local",
                  broker: "local",
                  room: "local",
                },
                sharingGeneration: 2,
                setup: { stage: "moving_settings", state: "running" },
                moveDestination: { kind: "personal" },
              });
            }
            await heldSettledStatus;
            return environmentStatusFixture({
              principal: { kind: "personal" },
              planes: {
                records: "moved",
                broker: "moved",
                room: "moved",
              },
              sharingGeneration: 3,
              setup: { stage: "done", state: "done" },
              moveDestination: null,
            });
          },
          "environment.host.read": () => ({
            hostId: TEST_HOST_ID,
            environment: {
              environmentId: TEST_PERSONAL_ENV_ID,
              ownerKind: "user",
              ownerId: TEST_USER_ID,
              roomId: "room-personal",
              label: "Personal",
            },
            explicit: false,
            canUnbind: false,
            enrolledByUserId: TEST_USER_ID,
            sharingGeneration: 3,
          }),
        },
      });
      const otherExecutions: string[] = [];
      const other = buildEnvironmentClient({
        hostId: OTHER_HOST_ID,
        handlers: {
          ...servingPersonal(OTHER_HOST_ID, 3),
          "host.effectiveSettings.read": () => ({
            ...initialSnapshot,
            hostId: OTHER_HOST_ID,
          }),
          "environment.move.execute": (request) => {
            otherExecutions.push(request.acceptanceId);
            return {
              outcome: "completed",
              newEnvironmentId: request.targetEnvironmentId,
              newSharingGeneration: 3,
              profileResults: [],
            };
          },
        },
      });
      boundary.clients.set(OTHER_HOST_ID, other.client);
      recordNegotiatedHostManifest(OTHER_HOST_ID, fullHostManifest());

      fireEvent.click(screen.getByTestId("getting-started-card-move"));
      await screen.findByTestId("one-plan-move-confirm");
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
      await waitFor(() => expect(harness.executeRequests).toHaveLength(1));

      const originalAct = useSettingsEnvironmentPickStore
        .getState()
        .moveActs.get(TEST_HOST_ID);
      expect(originalAct).toBeDefined();
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(1);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.move
          .acceptanceId,
      ).toBe(TEST_ACCEPTANCE_ID);

      fireEvent.click(
        within(screen.getByTestId("one-plan-move-dialog")).getByRole("button", {
          name: "Close",
        }),
      );
      await waitFor(() =>
        expect(useOnePlanMoveStore.getState().request).toBeNull(),
      );

      // Reopen via Getting Started card: resumes progress target, never opens a second review.
      fireEvent.click(screen.getByTestId("getting-started-card-move"));
      expect(useOnePlanMoveStore.getState().request).toBeNull();
      expect(useMoveProgressDialogStore.getState().target).toMatchObject({
        hostId: TEST_HOST_ID,
        acceptanceId: TEST_ACCEPTANCE_ID,
        destinationKind: "personal",
        commitKnown: false,
      });
      expect(
        useSettingsEnvironmentPickStore.getState().moveActs.get(TEST_HOST_ID),
      ).toBe(originalAct);
      expect(harness.acceptanceRequests).toHaveLength(1);
      expect(harness.executeRequests).toHaveLength(1);

      // Reopen via fresh review (another entry point): Confirm is blocked and original record survives.
      act(() => {
        useMoveProgressDialogStore.getState().closeDialog();
      });
      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
      const freshConfirmWhileExecuting = await screen.findByTestId(
        "one-plan-move-confirm",
      );
      expect(freshConfirmWhileExecuting.hasAttribute("disabled")).toBe(true);
      fireEvent.click(freshConfirmWhileExecuting);
      expect(harness.acceptanceRequests).toHaveLength(1);
      expect(harness.executeRequests).toHaveLength(1);
      expect(
        useSettingsEnvironmentPickStore.getState().moveActs.get(TEST_HOST_ID),
      ).toBe(originalAct);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.move
          .acceptanceId,
      ).toBe(TEST_ACCEPTANCE_ID);

      act(() => {
        useOnePlanMoveStore.getState().close();
      });
      // Lose the execute response after the review closes.
      releaseExecute();
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0],
        ).toMatchObject({
          executing: false,
          act: originalAct,
          move: { acceptanceId: TEST_ACCEPTANCE_ID },
        }),
      );

      fireEvent.click(screen.getByTestId("getting-started-card-move"));
      expect(useOnePlanMoveStore.getState().request).toBeNull();
      expect(useMoveProgressDialogStore.getState().target).toMatchObject({
        hostId: TEST_HOST_ID,
        acceptanceId: TEST_ACCEPTANCE_ID,
        destinationKind: "personal",
        commitKnown: false,
      });

      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
      const freshConfirmAfterLost = await screen.findByTestId(
        "one-plan-move-confirm",
      );
      expect(freshConfirmAfterLost.hasAttribute("disabled")).toBe(true);
      fireEvent.click(freshConfirmAfterLost);
      expect(harness.acceptanceRequests).toHaveLength(1);
      expect(harness.executeRequests).toHaveLength(1);
      expect(
        useSettingsEnvironmentPickStore.getState().moveActs.get(TEST_HOST_ID),
      ).toBe(originalAct);
      act(() => {
        useOnePlanMoveStore.getState().close();
      });

      // Another host remains independent while TEST_HOST_ID is still unresolved.
      openFor({
        hostId: OTHER_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
      const otherConfirm = await screen.findByTestId("one-plan-move-confirm");
      expect(otherConfirm.hasAttribute("disabled")).toBe(false);
      fireEvent.click(otherConfirm);
      await waitFor(() =>
        expect(otherExecutions).toEqual([OTHER_ACCEPTANCE_ID]),
      );
      fireEvent.click(await screen.findByTestId("move-progress-dialog-done"));
      expect(harness.acceptanceRequests).toMatchObject([
        { sourceSnapshot: { hostId: TEST_HOST_ID } },
        { sourceSnapshot: { hostId: OTHER_HOST_ID } },
      ]);
      expect(
        useSettingsEnvironmentPickStore.getState().moveActs.get(TEST_HOST_ID),
      ).toBe(originalAct);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toMatchObject([
        {
          act: originalAct,
          executing: false,
          move: { hostId: TEST_HOST_ID, acceptanceId: TEST_ACCEPTANCE_ID },
        },
      ]);

      releaseSettledStatus();
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0),
      );
      expect(screen.getByText(`${TEST_HOST_NAME} is on Personal`)).toBeTruthy();
      expect(harness.acceptanceRequests).toHaveLength(2);
      expect(harness.executeRequests).toMatchObject([
        { acceptanceId: TEST_ACCEPTANCE_ID },
      ]);
      expect(otherExecutions).toEqual([OTHER_ACCEPTANCE_ID]);
    });

    it("preserves explicit retry after a settled refusal clears the move attempt", async () => {
      const harness = mountE2eDialog({
        initialSnapshot: localMoveSnapshot(),
        destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(0)],
        registeredOwner: undefined,
        manifest: fullHostManifest(),
        acceptanceResponder: () => null,
        executeResponder: (attempt, request) =>
          attempt === 1
            ? {
                outcome: "conflict",
                newEnvironmentId: null,
                reason: "refused",
              }
            : {
                outcome: "completed",
                newEnvironmentId: request.targetEnvironmentId,
                newSharingGeneration: 3,
                profileResults: [],
              },
        extraHostHandlers: {},
      });

      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
      const confirmBtn = await screen.findByTestId("one-plan-move-confirm");
      fireEvent.click(confirmBtn);

      await screen.findByTestId("one-plan-move-error");
      expect(confirmBtn.hasAttribute("disabled")).toBe(false);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);

      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0],
        ).toMatchObject({
          executing: false,
          committed: true,
        }),
      );
      expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
      expect(harness.acceptanceRequests).toHaveLength(2);
      expect(harness.executeRequests).toHaveLength(2);
    });
    it.each([
      { reason: "owed" as const, withNewerPick: false },
      { reason: "owed" as const, withNewerPick: true },
      { reason: "not_followed" as const, withNewerPick: false },
      { reason: "not_followed" as const, withNewerPick: true },
    ])(
      "reopened progress on $reason conflict (newerPick=$withNewerPick) upgrades commitKnown, invokes act-guarded follow, and keeps known-commit Done checks",
      async ({ reason, withNewerPick }) => {
        let releaseExecute = (): void => undefined;
        const heldExecute = new Promise<void>((resolve) => {
          releaseExecute = resolve;
        });
        let settled = false;
        const harness = mountE2eDialog({
          initialSnapshot: localMoveSnapshot(),
          destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
          storedSourceTeamSnapshot: null,
          environments: [personalDescriptor(0)],
          registeredOwner: undefined,
          manifest: fullHostManifest(),
          acceptanceResponder: () => null,
          executeResponder: async () => {
            await heldExecute;
            return {
              outcome: "conflict",
              newEnvironmentId: null,
              reason,
              newSharingGeneration: 7,
            };
          },
          extraHostHandlers: {
            ...servingPersonal(TEST_HOST_ID, 7),
            "environment.status": () => {
              if (harness.executeRequests.length === 0)
                return environmentStatusFixture({});
              return settled
                ? environmentStatusFixture({
                    principal: { kind: "personal" },
                    planes: {
                      records: "moved",
                      broker: "moved",
                      room: "moved",
                    },
                    sharingGeneration: 7,
                    setup: { stage: "done", state: "done" },
                    moveDestination: null,
                  })
                : environmentStatusFixture({
                    principal: null,
                    planes: {
                      records: "local",
                      broker: "local",
                      room: "local",
                    },
                    sharingGeneration: 2,
                    setup: { stage: "moving_settings", state: "running" },
                    moveDestination: { kind: "personal" },
                  });
            },
          },
          showMoveCard: true,
          watchMove: true,
        });

        fireEvent.click(screen.getByTestId("getting-started-card-move"));
        await screen.findByTestId("one-plan-move-confirm");
        fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
        await waitFor(() => expect(harness.executeRequests).toHaveLength(1));

        fireEvent.click(
          within(screen.getByTestId("one-plan-move-dialog")).getByRole(
            "button",
            { name: "Close" },
          ),
        );
        await waitFor(() =>
          expect(useOnePlanMoveStore.getState().request).toBeNull(),
        );
        fireEvent.click(screen.getByTestId("getting-started-card-move"));
        expect(useMoveProgressDialogStore.getState().target).toMatchObject({
          hostId: TEST_HOST_ID,
          acceptanceId: TEST_ACCEPTANCE_ID,
          commitKnown: false,
        });

        const newerPick = {
          kind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
        } as const;
        if (withNewerPick) {
          act(() => {
            useSettingsEnvironmentPickStore.getState().setPick(newerPick);
          });
        }

        // Execute returns owed / not_followed with commitGeneration 7.
        releaseExecute();
        await waitFor(() =>
          expect(useMoveProgressDialogStore.getState().target).toMatchObject({
            hostId: TEST_HOST_ID,
            acceptanceId: TEST_ACCEPTANCE_ID,
            commitKnown: true,
            commitGeneration: 7,
          }),
        );

        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          withNewerPick ? newerPick : null,
        );
        // Normal known-commit Done checks still hold while the host is moving.
        expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

        settled = true;
        await act(async () => {
          await harness.queryClient.refetchQueries({
            queryKey: hostQueryKeys.method<
              HostRpcRegistry,
              "environment.status"
            >(TEST_HOST_ID, "environment.status", {}),
          });
        });
        expect(
          await screen.findByText(`${TEST_HOST_NAME} is on Personal`),
        ).toBeTruthy();
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          withNewerPick ? newerPick : { kind: "personal" },
        );
      },
    );
  });

  describe("personal_to_local stopPreview failure and inline retry (4988175541)", () => {
    it.each(["profiles", "empty"] as const)(
      "blocks Confirm on failed stopPreview, holds Retry with zero acceptance/execute, then enables Confirm on %s",
      async (mode) => {
        let previewAttempts = 0;
        let releaseRetry = (): void => undefined;
        const retryHold = new Promise<void>((resolve) => {
          releaseRetry = resolve;
        });
        const workProfile: EnvironmentMovePersonalProfile = {
          providerId: "codex",
          profileId: "work",
          label: "Work",
          signIn: "offered",
          shared: true,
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
          executeResponder: (_attempt, request) => ({
            outcome: "completed",
            newEnvironmentId: request.targetEnvironmentId,
            newSharingGeneration: 3,
            profileResults: [],
          }),
          extraHostHandlers: {
            "environment.move.stopPreview": async () => {
              previewAttempts += 1;
              if (previewAttempts === 1) {
                throw new Error("RAW_PREVIEW_SENTINEL_4988175541");
              }
              await retryHold;
              return {
                managed: [],
                needsChoice: [],
                personalProfiles: mode === "profiles" ? [workProfile] : [],
              };
            },
            "providers.list": () => ({
              providers: [],
              native: null,
              removedProfiles: [],
            }),
          },
        });

        openFor({
          hostId: TEST_HOST_ID,
          from: "personal",
          to: { kind: "local" },
        });

        const previewError = await screen.findByTestId(
          "one-plan-move-preview-error",
        );
        expect(previewError.textContent).not.toContain(
          "RAW_PREVIEW_SENTINEL_4988175541",
        );
        expect(previewError.textContent).toContain(
          "Could not read provider sign-ins on this computer.",
        );
        const confirmBtn = screen.getByTestId("one-plan-move-confirm");
        expect(confirmBtn.hasAttribute("disabled")).toBe(true);
        fireEvent.click(confirmBtn);
        expect(harness.acceptanceRequests).toHaveLength(0);
        expect(harness.executeRequests).toHaveLength(0);

        const retryBtn = within(previewError).getByRole("button", {
          name: "Retry",
        });
        fireEvent.click(retryBtn);
        await waitFor(() => expect(previewAttempts).toBe(2));
        await waitFor(() =>
          expect(
            screen.queryByTestId("one-plan-move-preview-error"),
          ).toBeNull(),
        );
        expect(confirmBtn.hasAttribute("disabled")).toBe(true);
        fireEvent.click(confirmBtn);
        expect(harness.acceptanceRequests).toHaveLength(0);
        expect(harness.executeRequests).toHaveLength(0);

        releaseRetry();
        if (mode === "profiles") {
          const workRow = await screen.findByTestId(
            "personal-leave-codex-work",
          );
          expect(
            within(workRow).getByRole("button", { name: "Sign in" }),
          ).toBeTruthy();
          expect(
            within(workRow).getByRole("button", { name: "Skip" }),
          ).toBeTruthy();
        }
        await waitFor(() =>
          expect(confirmBtn.hasAttribute("disabled")).toBe(false),
        );
        expect(harness.acceptanceRequests).toHaveLength(0);
        expect(harness.executeRequests).toHaveLength(0);

        fireEvent.click(confirmBtn);
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves[0],
          ).toMatchObject({
            executing: false,
            committed: true,
          }),
        );
        expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
        expect(harness.acceptanceRequests).toHaveLength(1);
        expect(harness.executeRequests).toHaveLength(1);
      },
    );
  });
});
