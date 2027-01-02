import { useEffect, useRef, useState } from "react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
  type QueryKey,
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
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  onePlanMovePlanSchema,
  type OnePlanMovePlan,
  type OnePlanMoveTarget,
} from "@traycer-clients/shared/environment/one-plan-move";
import type { MoveCloudEnvironmentSnapshot } from "@traycer/protocol/environment/move-plan";
import type {
  EnvironmentDescriptorV11,
  EnvironmentMembersResponseV12,
} from "@traycer/protocol/host/environment/contracts";
import type { HostEffectiveSettingsSnapshot } from "@traycer/protocol/host/environment/effective-settings-contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { LocalUpgradeCard } from "@/components/settings/move/one-plan/local-upgrade-card";
import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import {
  buildMoveReview,
  plannedMoveCount,
} from "@/components/settings/move/one-plan/move-review-model";
import { OnePlanMoveReviewView } from "@/components/settings/move/one-plan/one-plan-move-review";
import { TeamTransferWarning } from "@/components/settings/move/one-plan/team-transfer-warning";
import { useLocalUpgradeCardShown } from "@/components/settings/move/one-plan/use-local-upgrade-card-shown";
import { NO_RECEIPT } from "@/components/settings/panels/__tests__/ownership-receipt-fixture";
import {
  HostOverviewSettingsCard,
  type RailFollowOwner,
} from "@/components/settings/panels/host-overview-settings-card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentMembersPages } from "@/hooks/environment/use-environment-members-list";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { emptyHostDirectory } from "@/lib/host/__tests__/empty-host-directory-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostPageTarget } from "@/stores/settings/hosts-page-store";
import {
  openMoveDialog,
  useOnePlanMoveStore,
  type OpenMoveDialogArgs,
} from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  createFakeEnvironmentCloudAuth,
  createFakeEnvironmentCloudTransport,
  createFakeRunnerHost,
  jsonEnvironmentAnswer,
} from "../../../../../../__tests__/create-fake-runner-host";
import {
  buildServerMovePlanResponse,
  fullHostManifest,
  makeCloudSnapshot,
  makeEffectiveSnapshot,
  makeEnvironmentDescriptor,
  makeRegisteredHostItem,
  personalDescriptor,
  TEST_ACCEPTANCE_ID,
  TEST_HOST_ID,
  TEST_HOST_NAME,
  TEST_OTHER_HOST_ID,
  TEST_PERSONAL_ENV_ID,
  TEST_TEAM_A_ENV_ID,
  TEST_TEAM_A_ID,
  TEST_TEAM_B_ENV_ID,
  TEST_TEAM_B_ID,
  TEST_USER_ID,
  TEST_VIEWER_ENV_ID,
  TEST_VIEWER_TEAM_ID,
  namedComputerPage,
} from "./one-plan-move-test-fixtures";

const boundary = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    auth: unknown;
    localHostId: string | null;
    registeredHosts: HostListItem[];
    registeredHostsState: "ready" | "pending" | "error";
    scope: HostScope | null;
    openedHostTargets: HostPageTarget[];
  } => ({
    client: null,
    auth: null,
    localHostId: null,
    registeredHosts: [],
    registeredHostsState: "ready",
    scope: null,
    openedHostTargets: [],
  }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    auth: boundary.auth,
    hostClient: boundary.client,
    directory: {
      ...emptyHostDirectory(),
      getLocalHostId: () => boundary.localHostId,
    },
  }),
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
    data:
      boundary.registeredHostsState === "ready"
        ? { hosts: boundary.registeredHosts }
        : undefined,
    isPending: boundary.registeredHostsState === "pending",
    isError: boundary.registeredHostsState === "error",
  }),
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    useNamedHostScope: () => boundary.scope ?? hostScopeFixture({}),
    useHostScopeFor: () => boundary.scope ?? hostScopeFixture({}),
  }),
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

interface PersonalAuthnHostRow {
  readonly hostId: string;
  readonly hostName: string;
  readonly hostKind: "personal" | "sandbox";
  readonly reportedAt: number | null;
  readonly online: boolean;
  readonly purgePending: boolean;
  readonly items: readonly unknown[];
  readonly hasLocalRow: boolean;
  readonly enrolledByUserId: string;
  readonly boundAt: number;
  readonly hostPlatform: string;
}

function makePersonalHostRecord(
  hostId: string,
  hostName: string,
): PersonalAuthnHostRow {
  return {
    hostId,
    hostName,
    hostKind: "personal",
    reportedAt: 1_700_000_000_000,
    online: true,
    purgePending: false,
    items: [],
    hasLocalRow: false,
    enrolledByUserId: TEST_USER_ID,
    boundAt: 1_700_000_000_000,
    hostPlatform: "darwin-arm64",
  };
}

function makeMemberRecord(
  userId: string,
  displayName: string,
  effectiveRole: EnvironmentMembersResponseV12["members"][number]["effectiveRole"],
): EnvironmentMembersResponseV12["members"][number] {
  return {
    userId,
    displayName,
    avatarUrl: null,
    effectiveRole,
    linkedPlan: false,
    inviteState: "accepted",
    invitedAddress: null,
    email: `${displayName}@example.com`,
  };
}

function membersCacheKey(
  environmentId: string,
  cursor: string | null,
  viewerUserId: string,
): QueryKey {
  return [
    ...hostQueryKeys.scope(ENVIRONMENT_CLOUD_QUERY_SCOPE),
    "environment.members",
    { environmentId, cursor },
    viewerUserId,
  ];
}

/** The device record the Keep-local answer is written under, once it is persisted. */
const KEPT_LOCAL_STORAGE_KEY = "traycer-gui-app:one-plan-kept-local";

/**
 * Re-read the store from its persisted record. Absent while the answer lives
 * only in memory, which is the restart defect these tests pin.
 */
async function rehydrateOnePlanMove(): Promise<boolean> {
  const rehydrate = readRehydrate(useOnePlanMoveStore);
  if (rehydrate === null) return false;
  await rehydrate();
  return true;
}

function readRehydrate(store: object): (() => Promise<void>) | null {
  if (!Object.hasOwn(store, "persist")) return null;
  const persist: unknown = Reflect.get(store, "persist");
  if (typeof persist !== "object" || persist === null) return null;
  if (!Object.hasOwn(persist, "rehydrate")) return null;
  const rehydrate: unknown = Reflect.get(persist, "rehydrate");
  if (typeof rehydrate !== "function") return null;
  return () => {
    const pending: unknown = Reflect.apply(rehydrate, persist, []);
    return pending instanceof Promise ? pending : Promise.resolve();
  };
}

function rememberOtherHostLocal(): void {
  window.localStorage.setItem(
    KEPT_LOCAL_STORAGE_KEY,
    JSON.stringify({
      state: {
        keptLocalByAccount: { [TEST_USER_ID]: [TEST_OTHER_HOST_ID] },
      },
      version: 1,
    }),
  );
}

/** The Overview Environment row, so a restart can show its Move to Personal… button. */
function LocalEnvironmentRow() {
  const railFollowRef = useRef<RailFollowOwner | null>(null);
  const client = boundary.client;
  if (client === null) return null;
  return (
    <HostOverviewSettingsCard
      client={client}
      hostId={TEST_HOST_ID}
      hostName={TEST_HOST_NAME}
      status={environmentStatusFixture({
        planes: { records: "local", broker: "local", room: "local" },
      })}
      binding={null}
      owner={null}
      isLocalMachine
      receipt={NO_RECEIPT}
      railFollowRef={railFollowRef}
    />
  );
}

function UpgradeCardHostProbe(props: {
  readonly hostId: string;
  readonly hostName: string;
}) {
  const shown = useLocalUpgradeCardShown(props.hostId);
  if (!shown) {
    return <div data-testid="local-upgrade-hidden" />;
  }
  return <LocalUpgradeCard hostId={props.hostId} hostName={props.hostName} />;
}

function MemberCacheSeeder(props: {
  readonly onSeed: (
    pageKey: (envId: string, cursor: string | null) => QueryKey,
    queryClient: QueryClient,
  ) => void;
}) {
  const queryClient = useQueryClient();
  const { pageKey } = useEnvironmentMembersPages(null, false);
  const doneRef = useRef(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    props.onSeed(pageKey, queryClient);
    setReady(true);
  }, [pageKey, props, queryClient]);

  if (!ready) return null;
  return <div data-testid="member-cache-seeded" />;
}

interface PickerPlan {
  readonly requestedTeamId: string | null;
  readonly plan: OnePlanMovePlan;
}

interface MountedHarness {
  readonly plans: readonly PickerPlan[];
  readonly memberRequests: string[];
  readonly executeCalls: Array<Record<string, unknown>>;
  readonly queryClient: QueryClient;
}

function handlePickerMovePlanRequest(
  rawBody: unknown,
  ctx: {
    readonly plans: PickerPlan[];
    readonly registeredOwner: HostListItem["owner"];
    readonly environments: readonly EnvironmentDescriptorV11[];
    readonly personalHostCount: number;
  },
) {
  const body = rawBody as OnePlanMoveTarget;
  let destSnapshot: MoveCloudEnvironmentSnapshot | null = null;
  if (body.direction.endsWith("_to_team")) {
    const team = ctx.environments.find(
      (env) => env.kind === "team" && env.ownerId === body.targetTeamId,
    );
    if (team === undefined) throw new Error("Unknown destination team");
    destSnapshot = makeCloudSnapshot({
      kind: "team",
      environmentId: team.environmentId,
      teamId: team.ownerId,
      label: team.label,
      hostCount: team.hostCount,
    });
  } else if (body.direction.endsWith("_to_personal")) {
    destSnapshot = makeCloudSnapshot({ hostCount: ctx.personalHostCount });
  }
  const owner = ctx.registeredOwner;
  const sourceEnv =
    owner?.kind === "team"
      ? ctx.environments.find(
          (env) => env.kind === "team" && env.ownerId === owner.id,
        )
      : undefined;
  const built = buildServerMovePlanResponse({
    planIndex: ctx.plans.length + 1,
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
    destSnapshot,
    storedSourceTeamSnapshot: null,
    isThisHost: body.isThisHost,
    sourceOnline: true,
    skills: { before: [], after: [] },
  });
  ctx.plans.push({ requestedTeamId: body.targetTeamId, plan: built.response });
  return jsonEnvironmentAnswer(built.response);
}

function handlePickerAcceptanceRequest(rawBody: unknown) {
  const body = rawBody as Record<string, unknown>;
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
              environmentId: TEST_PERSONAL_ENV_ID,
              targetEnvironmentId: null,
              teamId: null,
              sharingGeneration: 3,
              destRevision: null,
              overrideRevision: "2",
              credentialHandoff: null,
              profileMode: body.profileMode ?? null,
              hostOperations: [],
            }
          : null,
    }),
  };
}

/** How many of the next environment-list reads the account's directory refuses. */
let failedListReads = 0;

/** While set, the computer's status read answers only once this resolves. */
let heldStatusRead: PromiseWithResolvers<void> | null = null;

function mountPickerAndCardHarness(input: {
  readonly localHostId: string;
  readonly probeHostId: string | null;
  readonly registeredHosts: HostListItem[];
  readonly registeredOwner: HostListItem["owner"];
  readonly scopeHosts: HostScopeOption[];
  readonly initialSnapshot: HostEffectiveSettingsSnapshot;
  readonly environments: readonly EnvironmentDescriptorV11[];
  readonly personalHosts: readonly PersonalAuthnHostRow[];
  readonly seedMembers:
    | ((
        pageKey: (envId: string, cursor: string | null) => QueryKey,
        queryClient: QueryClient,
      ) => void)
    | null;
  readonly isLocalStatus: boolean;
  readonly showEnvironmentRow?: boolean;
}): MountedHarness {
  const memberRequests: string[] = [];
  const executeCalls: Array<Record<string, unknown>> = [];
  let isLocal = input.isLocalStatus;
  const plans: PickerPlan[] = [];

  const { client } = buildEnvironmentClient({
    hostId: TEST_HOST_ID,
    handlers: {
      "host.effectiveSettings.read": () => input.initialSnapshot,
      "environment.status": () => {
        const status = environmentStatusFixture({
          principal: isLocal ? null : { kind: "personal" },
          planes: isLocal
            ? { records: "local", broker: "local", room: "local" }
            : { records: "moved", broker: "moved", room: "moved" },
        });
        return heldStatusRead === null
          ? status
          : heldStatusRead.promise.then(() => status);
      },
      "environment.previewLocalFacts": () => ({
        activeTurns: 0,
        terminals: 0,
      }),
      "environment.move.stopPreview": () => ({
        managed: [],
        needsChoice: [],
        personalProfiles: [],
      }),
      "providers.list": () => ({
        providers: [],
        native: null,
        removedProfiles: [],
      }),
      "environment.move.execute": (request) => {
        executeCalls.push(Object.fromEntries(Object.entries(request)));
        isLocal = request.targetEnvironmentId === null;
        return {
          outcome: "completed",
          newEnvironmentId: request.targetEnvironmentId,
          newSharingGeneration: 3,
          profileResults: [],
        };
      },
    },
  });

  const manifest = fullHostManifest();
  const fakeHost = createFakeRunnerHost({});
  recordNegotiatedHostManifest(TEST_HOST_ID, manifest);

  const cloud = createFakeEnvironmentCloudTransport({
    environments: () => input.environments,
    onRequest: (request) => {
      const url = new URL(request.url);
      const pathname = url.pathname;
      if (
        request.method === "GET" &&
        pathname === `/api/v3/environments/${TEST_PERSONAL_ENV_ID}/hosts` &&
        url.searchParams.has("include")
      ) {
        return jsonEnvironmentAnswer({ hosts: [...input.personalHosts] });
      }
      if (pathname.includes("/members")) {
        memberRequests.push(pathname);
      }
      if (request.method === "POST" && pathname.endsWith("/move-plan")) {
        return handlePickerMovePlanRequest(request.body, {
          plans,
          registeredOwner: input.registeredOwner,
          environments: input.environments,
          personalHostCount: input.personalHosts.length,
        });
      }
      if (request.method === "POST" && pathname.endsWith("/move-acceptances")) {
        return handlePickerAcceptanceRequest(request.body);
      }
      return null;
    },
  });

  boundary.client = client;
  boundary.localHostId = input.localHostId;
  boundary.registeredHosts = input.registeredHosts;
  boundary.scope = hostScopeFixture({
    status: "ready",
    hosts: input.scopeHosts,
    host: input.scopeHosts[0] ?? null,
  });
  boundary.auth = createFakeEnvironmentCloudAuth({
    listEnvironments: () => {
      if (failedListReads > 0) {
        failedListReads -= 1;
        return Promise.resolve({ kind: "unavailable" as const });
      }
      return Promise.resolve({
        kind: "ok" as const,
        list: { environments: [...input.environments] },
      });
    },
    transport: cloud,
  });
  const shareableTeams = input.environments
    .filter((env) => env.kind === "team")
    .map((env) => ({
      teamId: env.ownerId,
      slug: env.providerHandle ?? env.label.toLowerCase(),
      avatarUrl: null,
    }));
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: TEST_USER_ID, username: "oneplan" },
    shareableTeams,
  });

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });

  render(
    <RunnerHostProvider runnerHost={fakeHost}>
      <QueryClientProvider client={queryClient}>
        {input.seedMembers === null ? null : (
          <MemberCacheSeeder onSeed={input.seedMembers} />
        )}
        {input.probeHostId === null ? null : (
          <UpgradeCardHostProbe
            hostId={input.probeHostId}
            hostName={TEST_HOST_NAME}
          />
        )}
        {input.showEnvironmentRow === true ? <LocalEnvironmentRow /> : null}
        <OnePlanMoveDialog />
        <MoveProgressDialog />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );

  return { memberRequests, executeCalls, queryClient, plans };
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
  boundary.openedHostTargets = [];
});

afterEach(() => {
  cleanup();
  failedListReads = 0;
  heldStatusRead = null;
  resetNegotiatedManifests();
  boundary.client = null;
  boundary.auth = null;
  boundary.localHostId = null;
  boundary.registeredHosts = [];
  boundary.registeredHostsState = "ready";
  boundary.scope = null;
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    shareableTeams: [],
  });
});

function planOfRows(
  direction: OnePlanMovePlan["direction"],
  rows: OnePlanMovePlan["rows"],
): OnePlanMovePlan {
  return {
    planId: "00000000-0000-4000-8000-000000000004",
    planHash: "3".repeat(64),
    direction,
    targetEnvironmentId: null,
    targetTeamId: null,
    firstMoveToPersonal: false,
    sourceSnapshotHash: null,
    destRevision: null,
    overrideRevision: "1",
    sharingGeneration: 1,
    rows,
    summary: {
      replacedCount: 0,
      gainCount: 0,
      stayCount: 0,
      moveCount: 0,
      keepCount: 0,
      departCount: 0,
      sameCount: 0,
      hasRemoteAccessChange: false,
      offlineWipePending: false,
      requiresExecutableWrite: false,
      footerNote: "Review carefully.",
    },
  };
}

function makeMoveRow(input: {
  readonly id: string;
  readonly category: OnePlanMovePlan["rows"][number]["category"];
  readonly settingKind: OnePlanMovePlan["rows"][number]["settingKind"];
  readonly harnessId: string | null;
  readonly label: string;
  readonly before: string | null;
}): OnePlanMovePlan["rows"][number] {
  return {
    id: input.id,
    category: input.category,
    settingKind: input.settingKind,
    key: input.id,
    keys: [input.id],
    harnessId: input.harnessId,
    os: null,
    label: input.label,
    before: input.before,
    after: null,
    beforeDetail: null,
    afterDetail: null,
  };
}

describe("Move review", () => {
  it("reviews a shared connector as removed for Claude Code and kept for Codex's native copy", () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "personal",
      environmentId: TEST_PERSONAL_ENV_ID,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        providerEnabled: { claude: true, codex: true },
        mcpServers: [
          ...["gh_0123456789ab", "disabled-c"].map((name) => ({
            scope: "environment" as const,
            name,
            transport: "stdio" as const,
            command: name,
            enabledByHarness: { claude: true, codex: true },
          })),
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "disabled-c",
            transport: "stdio",
            command: "disabled-c",
            enabled: false,
            sourceLabel: "host_override",
          },
        ],
      },
      nativeMcpServers: {
        codex: { gh_0123456789ab: true, "disabled-c": true },
      },
    });
    const plan = buildServerMovePlanResponse({
      planIndex: 1,
      hostId: TEST_HOST_ID,
      hostName: TEST_HOST_NAME,
      sourceHostOs: "macos",
      direction: "personal_to_local",
      sourceEnvironmentId: TEST_PERSONAL_ENV_ID,
      sourceEnvironmentLabel: "Personal",
      sourceTeamId: null,
      sourceSnapshot: snapshot,
      destSnapshot: null,
      storedSourceTeamSnapshot: null,
      isThisHost: true,
      sourceOnline: true,
      skills: { before: [], after: [] },
    }).response;
    const review = buildMoveReview({
      plan,
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "local" },
      githubLogins: new Map([["gh_0123456789ab", "orbit-user"]]),
    });
    const removed = review.sections.find(
      (section) => section.kind === "depart",
    );
    const kept = review.sections.find((section) => section.kind === "keep");

    expect(removed).toMatchObject({
      kind: "depart",
      groups: [
        {
          id: "claude",
          title: "Claude Code",
          connectors: ["disabled-c", "GitHub (orbit-user)"],
        },
      ],
    });
    expect(kept).toMatchObject({
      kind: "keep",
      groups: [
        {
          id: "codex",
          title: "Codex",
          connectors: ["disabled-c", "GitHub (orbit-user)"],
        },
      ],
    });
  });

  it.each([
    [null, "Unset", "Unset", "•••"],
    ["Unset", null, "•••", "Unset"],
  ] as const)(
    "distinguishes a mask from a literal credential (%s to %s)",
    (before, after, expectedBefore, expectedAfter) => {
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        teamId: null,
        declarative: {
          variables: before === null ? {} : { GITHUB_TOKEN: before },
        },
        detectedPathVersions: {},
      });
      if (before === null)
        snapshot.telemetry.maskedVariableNames = ["GITHUB_TOKEN"];
      const plan = buildServerMovePlanResponse({
        planIndex: 2,
        hostId: TEST_HOST_ID,
        hostName: TEST_HOST_NAME,
        sourceHostOs: "macos",
        direction: "personal_to_team",
        sourceEnvironmentId: TEST_PERSONAL_ENV_ID,
        sourceEnvironmentLabel: "Personal",
        sourceTeamId: null,
        sourceSnapshot: snapshot,
        destSnapshot: makeCloudSnapshot({
          kind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
          teamId: TEST_TEAM_A_ID,
          label: "Alpha",
          items: [
            {
              kind: "variable",
              key: "GITHUB_TOKEN",
              os: "any",
              value: { value: after },
            },
          ],
        }),
        storedSourceTeamSnapshot: null,
        isThisHost: true,
        sourceOnline: true,
        skills: { before: [], after: [] },
      }).response;
      const review = buildMoveReview({
        plan,
        hostName: TEST_HOST_NAME,
        sourceLabel: "Personal",
        destination: { kind: "team", label: "Alpha" },
        snapshot,
      });
      expect(
        review.sections.find((section) => section.kind === "replaced"),
      ).toMatchObject({
        rows: [
          {
            label: "GITHUB_TOKEN",
            before: expectedBefore,
            after: expectedAfter,
          },
        ],
      });
    },
  );

  it.each([true, false])(
    "labels a masked Team departure in Variables (online %s)",
    (online) => {
      const source = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
        declarative: {},
        detectedPathVersions: {},
      });
      const maskedSource = online
        ? {
            ...source,
            telemetry: {
              ...source.telemetry,
              maskedVariableNames: ["GITHUB_TOKEN"],
            },
          }
        : null;
      const plan = buildServerMovePlanResponse({
        planIndex: 4,
        hostId: TEST_HOST_ID,
        hostName: TEST_HOST_NAME,
        sourceHostOs: "macos",
        direction: "team_to_local",
        sourceEnvironmentId: TEST_TEAM_A_ENV_ID,
        sourceEnvironmentLabel: "Alpha",
        sourceTeamId: TEST_TEAM_A_ID,
        sourceSnapshot: maskedSource,
        destSnapshot: null,
        storedSourceTeamSnapshot: online
          ? null
          : {
              environment: makeCloudSnapshot({
                kind: "team",
                teamId: TEST_TEAM_A_ID,
                environmentId: TEST_TEAM_A_ENV_ID,
                label: "Alpha",
                items: [
                  {
                    kind: "variable",
                    key: "GITHUB_TOKEN",
                    os: "any",
                    value: { value: null },
                  },
                ],
              }),
              hostOverrides: [],
            },
        isThisHost: online,
        sourceOnline: online,
        skills: { before: [], after: [] },
      }).response;
      const review = buildMoveReview({
        plan,
        hostName: TEST_HOST_NAME,
        sourceLabel: "Alpha",
        destination: { kind: "local" },
        snapshot: maskedSource,
      });

      const removed = review.sections.find(
        (section) => section.kind === "depart",
      );
      if (removed?.kind !== "depart") throw new Error("Expected departures");
      expect(
        removed.groups.find((group) => group.title === "Variables")?.variables,
      ).toEqual(["GITHUB_TOKEN · Unset"]);
    },
  );

  it("preserves spaces in both replacement values and blocks Confirm during submission", () => {
    const before = 'shell "a b"';
    const after = 'shell "a  b"';
    const onConfirm = vi.fn();
    render(
      <Dialog open>
        <DialogContent>
          <OnePlanMoveReviewView
            review={{
              title: "Move to Personal",
              subtitle: null,
              intro: [],
              footer: "Review these replacements.",
              confirmLabel: "Move to Personal",
              sections: [
                {
                  kind: "replaced",
                  heading: "Changes to Personal's settings",
                  rows: [
                    {
                      id: "shell",
                      label: "Shell",
                      before,
                      after,
                      beforeDetail: null,
                      afterDetail: null,
                    },
                  ],
                },
              ],
            }}
            choices={{ ids: new Set(), change: vi.fn() }}
            staleNotice={false}
            confirmPending
            confirmDisabled={false}
            confirmError={null}
            extraContent={null}
            footerWarning={null}
            onBack={null}
            onClose={vi.fn()}
            onConfirm={onConfirm}
          />
        </DialogContent>
      </Dialog>,
    );
    for (const value of [before, after]) {
      const cell = screen.getByText(value, { collapseWhitespace: false });
      expect(cell.classList.contains("whitespace-pre-wrap")).toBe(true);
    }
    const confirm = screen.getByRole("button", { name: "Move to Personal" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("keeps Details open across the gap between the mark and its text", () => {
    vi.useFakeTimers();
    try {
      render(<TeamTransferWarning />);
      const mark = screen.getByRole("button", { name: "Details" });
      fireEvent.pointerEnter(mark, { pointerType: "mouse" });
      const disclosure = screen.getByRole("dialog", {
        name: "What the team receives",
      });
      fireEvent.pointerLeave(mark, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(100);
      });
      fireEvent.pointerEnter(disclosure, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(201);
      });
      expect(screen.getByRole("dialog")).toBe(disclosure);
      fireEvent.pointerLeave(disclosure, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(201);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["Enter", "Space", "click"])(
    "keeps a %s press pinned across mouse re-entry until Escape",
    async (press) => {
      const user = userEvent.setup();
      render(<TeamTransferWarning />);
      const mark = screen.getByRole("button", { name: "Details" });
      mark.focus();
      if (press === "click") await user.click(mark);
      else await user.keyboard(press === "Enter" ? "{Enter}" : " ");

      vi.useFakeTimers();
      try {
        fireEvent.pointerLeave(mark, { pointerType: "mouse" });
        fireEvent.pointerEnter(mark, { pointerType: "mouse" });
        fireEvent.pointerLeave(mark, { pointerType: "mouse" });
        act(() => {
          vi.advanceTimersByTime(201);
        });
        expect(screen.getByRole("dialog")).toBeTruthy();
        fireEvent.keyDown(document, { key: "Escape" });
        act(() => {
          vi.advanceTimersByTime(0);
        });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(mark);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("groups only recognized rows from a store's answer", () => {
    const stays = makeMoveRow({
      id: "stay-mcp",
      category: "stay",
      settingKind: "machine_connector",
      harnessId: "claude",
      label: "local-mcp",
      before: "On",
    });
    const moves = makeMoveRow({
      id: "move-var",
      category: "move",
      settingKind: "variable",
      harnessId: null,
      label: "MOVED_VAR",
      before: "m",
    });
    const plan = onePlanMovePlanSchema.parse({
      planId: "00000000-0000-4000-8000-000000000003",
      planHash: "2".repeat(64),
      direction: "local_to_personal",
      targetEnvironmentId: "env-personal",
      targetTeamId: null,
      firstMoveToPersonal: false,
      sourceSnapshotHash: null,
      destRevision: "1",
      overrideRevision: "1",
      sharingGeneration: 1,
      rows: [
        stays,
        { ...stays, id: "stay-unknown", settingKind: "machine_skill" },
        moves,
        { ...moves, id: "move-unknown", settingKind: "machine_skill" },
      ],
      summary: {
        replacedCount: 0,
        gainCount: 0,
        stayCount: 2,
        moveCount: 2,
        keepCount: 0,
        departCount: 0,
        sameCount: 0,
        hasRemoteAccessChange: false,
        offlineWipePending: false,
        requiresExecutableWrite: false,
        footerNote: "Review carefully.",
      },
    });

    const review = buildMoveReview({
      plan,
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "personal" },
    });

    expect(review.subtitle).toBeNull();
    expect(
      review.sections.map((section) =>
        section.kind === "stay" || section.kind === "move"
          ? [
              section.kind,
              section.groups.map((group) => [
                group.title,
                group.connectors,
                group.variables,
              ]),
            ]
          : [section.kind],
      ),
    ).toEqual([
      ["move", [["Variables", [], ["MOVED_VAR"]]]],
      ["stay", [["Claude Code", ["local-mcp"], []]]],
    ]);
  });

  it("shows the skills gained from Personal when a computer leaves a team for Local", () => {
    const lost = makeMoveRow({
      id: "lost",
      category: "depart",
      settingKind: "skill",
      harnessId: null,
      label: "team-review",
      before: "On",
    });
    const gained = makeMoveRow({
      id: "gained",
      category: "gain",
      settingKind: "skill",
      harnessId: null,
      label: "my-review",
      before: null,
    });
    const sectionsFor = (rows: OnePlanMovePlan["rows"]) =>
      buildMoveReview({
        plan: planOfRows("team_to_local", rows),
        hostName: TEST_HOST_NAME,
        sourceLabel: "Personal",
        destination: { kind: "local" },
      }).sections;

    expect(sectionsFor([lost, gained])).toMatchObject([
      {
        kind: "depart",
        groups: [
          {
            title: "Skills",
            lines: ["team-review"],
          },
        ],
      },
      {
        kind: "gain",
        title: "From Personal",
        names: ["my-review"],
      },
    ]);
    expect(sectionsFor([lost]).map((section) => section.kind)).toEqual([
      "depart",
    ]);
  });

  const skillMove = makeMoveRow({
    id: "move-skill",
    category: "move",
    settingKind: "skill",
    harnessId: null,
    label: "review",
    before: "On",
  });
  const variableMove = makeMoveRow({
    id: "move-var",
    category: "move",
    settingKind: "variable",
    harnessId: null,
    label: "MOVED_VAR",
    before: "m",
  });

  it.each([
    {
      case: "alone",
      rows: [skillMove],
      subtitle: null,
      groups: [["Skills"]],
      count: 1,
    },
    {
      case: "beside a variable",
      rows: [skillMove, variableMove],
      subtitle: null,
      groups: [["Skills", "Variables"]],
      count: 2,
    },
  ])(
    "includes an older store's skill move $case in the review and progress count",
    ({ rows, subtitle, groups, count }) => {
      const plan = planOfRows("local_to_personal", rows);
      const review = buildMoveReview({
        plan,
        hostName: TEST_HOST_NAME,
        sourceLabel: "Personal",
        destination: { kind: "personal" },
      });

      expect(
        review.sections.flatMap((section) =>
          section.kind === "move"
            ? [section.groups.map((group) => group.title)]
            : [],
        ),
      ).toEqual(groups);
      expect(review.subtitle).toBe(subtitle);
      expect(plannedMoveCount(plan)).toBe(count);
      expect(review.intro).not.toContain("There are no settings to move.");
    },
  );

  function renderCloudReview(
    rows: OnePlanMovePlan["rows"],
    destination: { readonly kind: "team"; readonly label: string },
  ) {
    const review = buildMoveReview({
      plan: planOfRows("local_to_team", rows),
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination,
    });
    render(
      <Dialog open>
        <DialogContent>
          <OnePlanMoveReviewView
            review={review}
            choices={{ ids: new Set(), change: vi.fn() }}
            staleNotice={false}
            confirmPending={false}
            confirmDisabled={false}
            confirmError={null}
            extraContent={null}
            footerWarning={null}
            onBack={null}
            onClose={vi.fn()}
            onConfirm={vi.fn()}
          />
        </DialogContent>
      </Dialog>,
    );
    return {
      review,
      sectionIds: screen
        .getAllByTestId(/^one-plan-move-section-/u)
        .map((section) => section.dataset.testid),
    };
  }

  function replacedRow(
    settingKind: OnePlanMovePlan["rows"][number]["settingKind"],
    label: string,
  ): OnePlanMovePlan["rows"][number] {
    return {
      ...makeMoveRow({
        id: label,
        category: "replaced",
        settingKind,
        harnessId: null,
        label,
        before: "On",
      }),
      after: "Not in Acme",
    };
  }

  it("lists the skills a computer loses on a card of their own, apart from the replaced settings", () => {
    const { review, sectionIds } = renderCloudReview(
      [
        replacedRow("variable", "API_KEY"),
        replacedRow("skill", "zeta-review"),
        replacedRow("connector", "docs"),
        replacedRow("skill", "alpha-review"),
        makeMoveRow({
          id: "gained",
          category: "gain",
          settingKind: "skill",
          harnessId: null,
          label: "team-skill",
          before: null,
        }),
      ],
      { kind: "team", label: "Acme" },
    );

    expect(sectionIds).toEqual([
      "one-plan-move-section-replaced",
      "one-plan-move-section-lost-skills",
      "one-plan-move-section-gain",
    ]);
    expect(
      review.sections.flatMap((section) =>
        section.kind === "replaced" ? section.rows.map((row) => row.label) : [],
      ),
    ).toEqual(["API_KEY", "docs"]);
    const card = screen.getByTestId("one-plan-move-section-lost-skills");
    expect(within(card).getByText("Skills not in Acme")).toBeTruthy();
    expect(card.textContent).toContain("zeta-review, alpha-review");
    expect(review.subtitle).toBe("This computer will use Acme's settings.");
  });

  it("shows no changes table when only skills are lost", () => {
    const { review, sectionIds } = renderCloudReview(
      [replacedRow("skill", "review")],
      { kind: "team", label: "Acme" },
    );

    expect(sectionIds).toEqual(["one-plan-move-section-lost-skills"]);
    expect(review.subtitle).toBe("This computer will use Acme's settings.");
  });

  it("folds a long list of lost skills until Show all", async () => {
    const names = Array.from(
      { length: 80 },
      (_, index) => `skill-${String(index + 1).padStart(2, "0")}`,
    );
    renderCloudReview(
      names.map((name) => replacedRow("skill", name)),
      { kind: "team", label: "Acme" },
    );
    const card = screen.getByTestId("one-plan-move-section-lost-skills");

    expect(
      within(card).getByText(
        "skill-01, skill-02, skill-03, skill-04, skill-05 and 75 more",
      ),
    ).toBeTruthy();
    await userEvent.click(
      within(card).getByRole("button", {
        name: "Show all · Skills not in Acme",
      }),
    );
    expect(
      within(card)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(names);
    expect(
      within(card).getByRole("button", {
        name: "Show less · Skills not in Acme",
      }),
    ).toBeTruthy();
  });

  it.each([
    {
      direction: "local_to_team",
      destination: { kind: "team", label: "Acme" },
      sourceLabel: "Personal",
    },
    {
      direction: "personal_to_team",
      destination: { kind: "team", label: "Acme" },
      sourceLabel: "Personal",
    },
    {
      direction: "team_to_team",
      destination: { kind: "team", label: "Acme" },
      sourceLabel: "Globex",
    },
    {
      direction: "team_to_personal",
      destination: { kind: "personal" },
      sourceLabel: "Globex",
    },
    {
      direction: "team_to_local",
      destination: { kind: "local" },
      sourceLabel: "Acme",
    },
  ] as const)(
    "names a skill both sides have only under what the computer gets, on $direction",
    ({ direction, destination, sourceLabel }) => {
      const lostAs = direction === "team_to_local" ? "depart" : "replaced";
      const row = (
        category: "gain" | "lost",
        label: string,
      ): OnePlanMovePlan["rows"][number] =>
        makeMoveRow({
          id: `${category}-${label}`,
          category: category === "gain" ? "gain" : lostAs,
          settingKind: "skill",
          harnessId: null,
          label,
          before: category === "gain" ? null : "On",
        });
      // The lost card, or the departing group on the way to Local, and "From …".
      const skillLists = (rows: OnePlanMovePlan["rows"]) =>
        buildMoveReview({
          plan: planOfRows(direction, rows),
          hostName: TEST_HOST_NAME,
          sourceLabel,
          destination,
        }).sections.flatMap((section) => {
          if (section.kind === "depart")
            return section.groups.map((group) => [group.title, group.lines]);
          return section.kind === "lost_skills" || section.kind === "gain"
            ? [[section.title, section.names]]
            : [];
        });
      const lostTitle = {
        local_to_team: "Skills not in Acme",
        personal_to_team: "Skills not in Acme",
        team_to_team: "Skills not in Acme",
        team_to_personal: "Skills not in Personal",
        team_to_local: "Skills",
      }[direction];
      const gainFrom = {
        local_to_team: "From Acme",
        personal_to_team: "From Acme",
        team_to_team: "From Acme",
        team_to_personal: "From Personal",
        team_to_local: "From Personal",
      }[direction];
      const replacedByName = `triage-bugs · instead of ${sourceLabel}'s`;

      expect(
        skillLists([
          row("lost", "triage-bugs"),
          row("lost", "only-lost"),
          row("gain", "triage-bugs"),
          row("gain", "only-gained"),
        ]),
      ).toEqual([
        [lostTitle, ["only-lost"]],
        [gainFrom, [replacedByName, "only-gained"]],
      ]);
      expect(
        skillLists([row("lost", "triage-bugs"), row("gain", "triage-bugs")]),
      ).toEqual([[gainFrom, [replacedByName]]]);
    },
  );

  it("leaves a lost connector and a gained account of a shared name as they are", () => {
    const review = buildMoveReview({
      plan: planOfRows("local_to_team", [
        replacedRow("skill", "work"),
        replacedRow("connector", "docs"),
        makeMoveRow({
          id: "gained-account",
          category: "gain",
          settingKind: "provider_account",
          harnessId: "claude",
          label: "work",
          before: null,
        }),
        makeMoveRow({
          id: "gained-skill",
          category: "gain",
          settingKind: "skill",
          harnessId: null,
          label: "docs",
          before: null,
        }),
      ]),
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "team", label: "Acme" },
    });

    expect(review.sections).toMatchObject([
      { kind: "replaced", rows: [{ label: "docs" }] },
      { kind: "lost_skills", names: ["work"] },
      { kind: "gain", names: ["docs"] },
      {
        kind: "received",
        groups: [{ title: "Claude Code", lines: ["Account: work"] }],
      },
    ]);
  });

  it("names a retained model without claiming an environment connection after its provider switches off", () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        providerEnabled: { opencode: true },
        providerEnvOverrides: { opencode: { OPENAI_API_KEY: "local-key" } },
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "openai",
            origin: "local_native",
            sourceKind: "env",
            hidden: false,
          },
        ],
      },
    });
    const review = buildMoveReview({
      snapshot,
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "team", label: "Acme" },
      plan: planOfRows("local_to_team", [
        {
          ...replacedRow("provider_enabled", "OpenCode"),
          harnessId: "opencode",
          after: "Off",
        },
        {
          ...makeMoveRow({
            id: "xmprov:opencode::openai",
            category: "stay",
            settingKind: "machine_model_provider",
            harnessId: "opencode",
            label: "openai",
            before: "Shown",
          }),
          after: "Shown",
        },
      ]),
    });
    expect(review.sections).toMatchObject([
      {
        kind: "replaced",
        rows: [{ label: "OpenCode", before: "On", after: "Off" }],
      },
      { kind: "stay", groups: [{ title: "OpenCode", models: ["OpenAI"] }] },
    ]);
  });

  it.each(["personal_to_local", "local_to_personal"] as const)(
    "counts distinct profiles with the same name on one line per provider for %s",
    (direction) => {
      const leaving = direction === "personal_to_local";
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: leaving ? "personal" : "local",
        environmentId: leaving ? TEST_PERSONAL_ENV_ID : null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {
          providerEnabled: { claude: true, codex: true },
          providerAccounts: [
            ...[
              "Mist",
              "Acorn",
              "Acorn",
              "Acorn",
              "Birch",
              "Acorn",
              "Acorn",
            ].map((label, i) => ({
              harnessId: "claude",
              profileId: `folder-${i}`,
              label,
              shared: false,
            })),
            {
              harnessId: "codex",
              label: "Acorn",
              profileId: "other",
              shared: false,
            },
          ],
        },
      });
      const plan = buildServerMovePlanResponse({
        planIndex: 1,
        hostId: TEST_HOST_ID,
        hostName: TEST_HOST_NAME,
        sourceHostOs: "macos",
        direction,
        sourceEnvironmentId: leaving ? TEST_PERSONAL_ENV_ID : null,
        sourceEnvironmentLabel: "Personal",
        sourceTeamId: null,
        sourceSnapshot: snapshot,
        destSnapshot: leaving ? null : makeCloudSnapshot({ hostCount: 0 }),
        storedSourceTeamSnapshot: null,
        isThisHost: true,
        sourceOnline: true,
        skills: { before: [], after: [] },
      }).response;
      const review = buildMoveReview({
        plan,
        snapshot,
        hostName: TEST_HOST_NAME,
        sourceLabel: "Personal",
        destination: { kind: leaving ? "local" : "personal" },
      });
      expect(
        review.sections.find(
          (section) => section.kind === (leaving ? "keep" : "move"),
        ),
      ).toMatchObject({
        groups: [
          { title: "Claude Code", lines: ["Accounts: Acorn (5), Birch, Mist"] },
          { title: "Codex", lines: ["Account: Acorn"] },
        ],
      });
    },
  );

  it("keeps accounts, variables and connector states separate for each provider", () => {
    const baseSummary = {
      replacedCount: 0,
      gainCount: 1,
      stayCount: 16,
      moveCount: 1,
      keepCount: 0,
      departCount: 0,
      sameCount: 1,
      hasRemoteAccessChange: false,
      offlineWipePending: false,
      requiresExecutableWrite: false,
      footerNote: "Review carefully.",
    };

    const cloudPlan: OnePlanMovePlan = {
      planId: "00000000-0000-4000-8000-000000000001",
      planHash: "0".repeat(64),
      direction: "local_to_team",
      targetEnvironmentId: "env-team-a",
      targetTeamId: "team-a",
      firstMoveToPersonal: false,
      sourceSnapshotHash: null,
      destRevision: "1",
      overrideRevision: "1",
      sharingGeneration: 1,
      rows: [
        ...[
          "shared-all-off",
          "shared-codex-off",
          "shared-all-on",
          "shared-mcp",
        ].flatMap((name) => {
          const holders =
            name === "shared-mcp"
              ? ["claude", "codex"]
              : ["claude", "codex", "opencode"];
          return holders.map((harnessId) => {
            const off =
              name === "shared-all-off" ||
              (name === "shared-codex-off" && harnessId === "codex");
            return makeMoveRow({
              id: `${harnessId}:${name}`,
              category: "stay",
              settingKind: "machine_connector",
              harnessId,
              label: off ? `${name} · Off` : name,
              before: off ? "Off" : "On",
            });
          });
        }),
        // Non-copy rows with identical labels must NEVER merge
        makeMoveRow({
          id: "acct-1",
          category: "stay",
          settingKind: "provider_account",
          harnessId: "claude",
          label: "Work",
          before: "Work",
        }),
        makeMoveRow({
          id: "acct-2",
          category: "stay",
          settingKind: "provider_account",
          harnessId: "codex",
          label: "Work",
          before: "Work",
        }),
        makeMoveRow({
          id: "var-1",
          category: "stay",
          settingKind: "variable",
          harnessId: null,
          label: "API_KEY",
          before: "one",
        }),
        makeMoveRow({
          id: "var-2",
          category: "stay",
          settingKind: "variable",
          harnessId: null,
          label: "API_KEY",
          before: "two",
        }),
        makeMoveRow({
          id: "penv-1",
          category: "stay",
          settingKind: "provider_env",
          harnessId: "claude",
          label: "TOKEN",
          before: "one",
        }),
        makeMoveRow({
          id: "penv-2",
          category: "stay",
          settingKind: "provider_env",
          harnessId: "codex",
          label: "TOKEN",
          before: "two",
        }),
        makeMoveRow({
          id: "move-1",
          category: "move",
          settingKind: "variable",
          harnessId: null,
          label: "MOVED_VAR",
          before: "m",
        }),
        makeMoveRow({
          id: "gain-1",
          category: "gain",
          settingKind: "skill",
          harnessId: null,
          label: "team-skill",
          before: null,
        }),
        makeMoveRow({
          id: "same-1",
          category: "same",
          settingKind: "variable",
          harnessId: null,
          label: "SAME_VAR",
          before: "s",
        }),
      ],
      summary: baseSummary,
    };

    const personalReview = buildMoveReview({
      plan: {
        ...cloudPlan,
        direction: "local_to_personal",
      },
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "personal" },
    });

    expect(personalReview.subtitle).toBeNull();

    const review = buildMoveReview({
      plan: cloudPlan,
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "team", label: "Alpha" },
    });

    expect(review.subtitle).toBe("This computer will use Alpha's settings.");
    const stay = review.sections.find((s) => s.kind === "stay");
    const gain = review.sections.find((s) => s.kind === "gain");
    const move = review.sections.find((s) => s.kind === "move");
    if (stay?.kind !== "stay") throw new Error("Expected stay section");
    if (gain?.kind !== "gain") throw new Error("Expected gain section");
    if (move?.kind !== "move") throw new Error("Expected move section");
    expect(gain.names).toEqual(["team-skill"]);
    expect(move.groups.map((group) => [group.title, group.variables])).toEqual([
      ["Variables", ["MOVED_VAR"]],
    ]);
    expect(stay.groups.map((group) => group.title)).toEqual([
      "Claude Code",
      "Codex",
      "OpenCode",
      "Variables",
    ]);
    render(
      <Dialog open>
        <DialogContent>
          <OnePlanMoveReviewView
            review={review}
            choices={{ ids: new Set(), change: vi.fn() }}
            staleNotice={false}
            confirmPending={false}
            confirmDisabled={false}
            confirmError={null}
            extraContent={null}
            footerWarning={null}
            onBack={null}
            onClose={vi.fn()}
            onConfirm={vi.fn()}
          />
        </DialogContent>
      </Dialog>,
    );

    const stayEl = screen.getByTestId("one-plan-move-section-stay");
    expect(stayEl.textContent).toContain("Stays the same on this computer");
    const lines = (id: string) =>
      within(within(stayEl).getByTestId(`move-group-${id}`))
        .getAllByRole("listitem")
        .map((item) => item.textContent);
    expect(lines("claude")).toEqual([
      "Account: Work",
      "TOKEN",
      "Connectors: shared-codex-off, shared-all-on, shared-mcp, shared-all-off (off)",
    ]);
    expect(lines("codex")).toEqual([
      "Account: Work",
      "TOKEN",
      "Connectors: shared-all-on, shared-mcp, shared-all-off (off), shared-codex-off (off)",
    ]);
    expect(lines("opencode")).toEqual([
      "Connectors: shared-codex-off, shared-all-on, shared-all-off (off)",
    ]);
    expect(lines("shared:variable")).toEqual(["API_KEY, API_KEY, SAME_VAR"]);
    expect(
      within(stayEl).queryByRole("button", { name: /^Show all/ }),
    ).toBeNull();

    cleanup();

    const localReview = buildMoveReview({
      plan: {
        ...cloudPlan,
        direction: "personal_to_local",
        targetEnvironmentId: null,
        targetTeamId: null,
        rows: [
          makeMoveRow({
            id: "k-cn-c",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "keep-mcp · Off",
            before: "Off",
          }),
          makeMoveRow({
            id: "k-cn-x",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "codex",
            label: "keep-mcp · Off",
            before: "Off",
          }),
          makeMoveRow({
            id: "k-acct-1",
            category: "keep",
            settingKind: "provider_account",
            harnessId: "claude",
            label: "Personal",
            before: "Personal",
          }),
          makeMoveRow({
            id: "k-acct-2",
            category: "keep",
            settingKind: "provider_account",
            harnessId: "codex",
            label: "Personal",
            before: "Personal",
          }),
        ],
        summary: {
          ...baseSummary,
          gainCount: 0,
          stayCount: 0,
          moveCount: 0,
          sameCount: 0,
          keepCount: 4,
        },
      },
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "local" },
    });
    const keepSection = localReview.sections.find((s) => s.kind === "keep");
    if (keepSection?.kind !== "keep") throw new Error("Expected keep section");
    expect(
      keepSection.groups.map((group) => [
        group.title,
        group.connectors,
        group.lines,
      ]),
    ).toEqual([
      ["Claude Code", ["keep-mcp (off)"], ["Account: Personal"]],
      ["Codex", ["keep-mcp (off)"], ["Account: Personal"]],
    ]);
  });

  it("keeps each provider copy, including duplicates, separate from the shared connectors", async () => {
    const baseSummary = {
      replacedCount: 0,
      gainCount: 0,
      stayCount: 0,
      moveCount: 0,
      keepCount: 15,
      departCount: 0,
      sameCount: 0,
      hasRemoteAccessChange: false,
      offlineWipePending: false,
      requiresExecutableWrite: false,
      footerNote: "Review carefully.",
    };

    const review = buildMoveReview({
      plan: {
        planId: "00000000-0000-4000-8000-000000000002",
        planHash: "1".repeat(64),
        direction: "personal_to_local",
        targetEnvironmentId: null,
        targetTeamId: null,
        firstMoveToPersonal: false,
        sourceSnapshotHash: null,
        destRevision: null,
        overrideRevision: "1",
        sharingGeneration: 1,
        rows: [
          makeMoveRow({
            id: "dup-both-off-1",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "dup-both-off · Off",
            before: "Off",
          }),
          makeMoveRow({
            id: "dup-both-off-2",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "dup-both-off · Off",
            before: "Off",
          }),
          makeMoveRow({
            id: "dup-both-off-codex",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "codex",
            label: "dup-both-off",
            before: null,
          }),
          makeMoveRow({
            id: "dup-all-off-1",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "dup-all-off · Off",
            before: "Off",
          }),
          makeMoveRow({
            id: "dup-all-off-2",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "dup-all-off · Off",
            before: "Off",
          }),
          makeMoveRow({
            id: "dup-one-on-1",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "dup-one-on · Off",
            before: "Off",
          }),
          makeMoveRow({
            id: "dup-one-on-2",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "dup-one-on",
            before: null,
          }),
          // Shared keep rows vs own machine_connector copies of the same name
          makeMoveRow({
            id: "shared-review",
            category: "keep",
            settingKind: "connector",
            harnessId: null,
            label: "review",
            before: null,
          }),
          makeMoveRow({
            id: "own-review",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "review",
            before: null,
          }),
          makeMoveRow({
            id: "shared-lint",
            category: "keep",
            settingKind: "connector",
            harnessId: null,
            label: "lint",
            before: null,
          }),
          makeMoveRow({
            id: "own-lint",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "lint · Off",
            before: "Off",
          }),
          makeMoveRow({
            id: "shared-docs",
            category: "keep",
            settingKind: "connector",
            harnessId: null,
            label: "docs",
            before: null,
          }),
          makeMoveRow({
            id: "own-docs-claude",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "claude",
            label: "docs",
            before: null,
          }),
          makeMoveRow({
            id: "own-docs-codex",
            category: "keep",
            settingKind: "machine_connector",
            harnessId: "codex",
            label: "docs · Off",
            before: "Off",
          }),
        ],
        summary: baseSummary,
      },
      hostName: TEST_HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "local" },
    });

    const keep = review.sections.find((s) => s.kind === "keep");
    if (keep?.kind !== "keep") throw new Error("Expected keep section");
    const byId = new Map(keep.groups.map((group) => [group.id, group]));
    expect(byId.get("claude")?.connectors).toEqual([
      "dup-one-on",
      "review",
      "docs",
      "dup-both-off (off)",
      "dup-both-off (off)",
      "dup-all-off (off)",
      "dup-all-off (off)",
      "dup-one-on (off)",
      "lint (off)",
    ]);
    expect(byId.get("codex")?.connectors).toEqual([
      "dup-both-off",
      "docs (off)",
    ]);
    expect(byId.get("shared:connector")?.connectors).toEqual([
      "review",
      "lint",
      "docs",
    ]);

    render(
      <Dialog open>
        <DialogContent>
          <OnePlanMoveReviewView
            review={review}
            choices={{ ids: new Set(), change: vi.fn() }}
            staleNotice={false}
            confirmPending={false}
            confirmDisabled={false}
            confirmError={null}
            extraContent={null}
            footerWarning={null}
            onBack={null}
            onClose={vi.fn()}
            onConfirm={vi.fn()}
          />
        </DialogContent>
      </Dialog>,
    );

    const keepEl = screen.getByTestId("one-plan-move-section-keep");
    const claude = within(keepEl).getByTestId("move-group-claude");
    expect(claude.textContent).toContain("dup-one-on");
    await userEvent.click(
      within(claude).getByRole("button", {
        name: "Show all · Claude Code · Connectors · Kept on this computer",
      }),
    );
    expect(claude.textContent).toContain("dup-both-off (off)");
    expect(claude.textContent).toContain("docs");
    expect(
      within(claude).getByRole("button", {
        name: "Show less · Claude Code · Connectors · Kept on this computer",
      }),
    ).toBeTruthy();
  });
});

describe("<MoveDestinationPicker />", () => {
  it("offers Personal (No hosts yet) and admin/editor teams from Local, omitting Local and viewer teams", async () => {
    const localHostOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const localRegistered = makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: undefined,
      connectivity: "connectable",
    });

    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [localRegistered],
      registeredOwner: undefined,
      scopeHosts: [localHostOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
          effectiveRole: "admin",
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_B_ENV_ID,
          ownerId: TEST_TEAM_B_ID,
          label: "Beta",
          effectiveRole: "editor",
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_VIEWER_ENV_ID,
          ownerId: TEST_VIEWER_TEAM_ID,
          label: "Gamma Viewer",
          effectiveRole: "viewer",
        }),
      ],
      personalHosts: [],
      seedMembers: null,
      isLocalStatus: true,
    });

    openFor({ hostId: TEST_HOST_ID, from: "local", to: null });

    await screen.findByTestId("move-destination-picker");
    expect(screen.queryByTestId("move-destination-local")).toBeNull();
    const personalBtn = await screen.findByTestId("move-destination-personal");
    await waitFor(() =>
      expect(personalBtn.textContent).toContain("No hosts yet"),
    );
    expect(
      screen.getByTestId(`move-destination-team:${TEST_TEAM_A_ID}`).textContent,
    ).toContain("Alpha");
    expect(
      screen.getByTestId(`move-destination-team:${TEST_TEAM_B_ID}`).textContent,
    ).toContain("Beta");
    expect(
      screen.queryByTestId(`move-destination-team:${TEST_VIEWER_TEAM_ID}`),
    ).toBeNull();
    expect(screen.queryByTestId("move-destination-search")).toBeNull();
  });

  it("omits a team whose role is unknown, and a team that is not the person's to add a computer to", async () => {
    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [],
      registeredOwner: undefined,
      scopeHosts: [
        hostScopeOptionFixture({ hostId: TEST_HOST_ID, name: TEST_HOST_NAME }),
      ],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
          effectiveRole: "admin",
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_VIEWER_ENV_ID,
          ownerId: TEST_VIEWER_TEAM_ID,
          label: "Unknown role team",
          effectiveRole: undefined,
        }),
      ],
      personalHosts: [],
      seedMembers: null,
      isLocalStatus: true,
    });

    openFor({ hostId: TEST_HOST_ID, from: "local", to: null });

    await screen.findByTestId(`move-destination-team:${TEST_TEAM_A_ID}`);
    expect(
      screen.queryByTestId(`move-destination-team:${TEST_VIEWER_TEAM_ID}`),
    ).toBeNull();
  });

  it.each(["status", "directory"] as const)(
    "waits for both reads before showing an empty Personal when %s answers first",
    async (first) => {
      failedListReads = 1;
      const statusRead = Promise.withResolvers<void>();
      heldStatusRead = statusRead;
      mountPickerAndCardHarness({
        localHostId: TEST_HOST_ID,
        probeHostId: TEST_HOST_ID,
        registeredHosts: [],
        registeredOwner: undefined,
        scopeHosts: [
          hostScopeOptionFixture({
            hostId: TEST_HOST_ID,
            name: TEST_HOST_NAME,
          }),
          hostScopeOptionFixture({
            hostId: TEST_OTHER_HOST_ID,
            isLocalMachine: false,
            connectable: false,
          }),
        ],
        initialSnapshot: makeEffectiveSnapshot({
          hostId: TEST_HOST_ID,
          hostOs: "macos",
          bindingKind: "local",
          environmentId: null,
          teamId: null,
          detectedPathVersions: {},
          declarative: {},
        }),
        environments: [
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_A_ENV_ID,
            ownerId: TEST_TEAM_A_ID,
            label: "Alpha",
            effectiveRole: "admin",
          }),
        ],
        personalHosts: [],
        seedMembers: null,
        isLocalStatus: true,
      });

      if (first === "status") statusRead.resolve();
      openFor({ hostId: TEST_HOST_ID, from: "local", to: null });

      const card = screen.getByTestId("local-upgrade-card");
      const personal = screen.getByTestId("move-destination-personal");
      const expectUnresolved = (): void => {
        expect(personal.textContent).not.toMatch(/No hosts yet|\d+ hosts?/);
        expect(card.textContent).not.toMatch(
          /No hosts yet|Each computer keeps its own settings today/,
        );
      };
      expectUnresolved();
      const loading = screen.getByRole("status", { name: "Loading teams" });
      expect(personal.hasAttribute("disabled")).toBe(false);
      const failed = await screen.findByText("Couldn't load teams.");
      expect(loading.isConnected).toBe(false);
      expectUnresolved();
      expect(
        screen.queryByTestId(`move-destination-team:${TEST_TEAM_A_ID}`),
      ).toBeNull();
      fireEvent.click(
        within(failed.closest("p") ?? failed).getByRole("button", {
          name: "Retry",
        }),
      );

      await screen.findByTestId(`move-destination-team:${TEST_TEAM_A_ID}`);
      expect(screen.queryByText("Couldn't load teams.")).toBeNull();
      expect(
        screen.queryByRole("status", { name: "Loading teams" }),
      ).toBeNull();
      if (first === "directory") {
        expectUnresolved();
        statusRead.resolve();
      }
      await within(personal).findByText("No hosts yet");
      await within(card).findByText("No hosts yet");
    },
  );

  function openTeamPicker(): void {
    const teamHostOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const teamOwner = {
      kind: "team" as const,
      id: TEST_TEAM_A_ID,
      name: "Alpha",
    };
    const teamRegistered = makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: teamOwner,
      connectivity: "connectable",
    });

    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [teamRegistered],
      registeredOwner: teamOwner,
      scopeHosts: [teamHostOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [
        personalDescriptor(3),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
          effectiveRole: "admin",
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_B_ENV_ID,
          ownerId: TEST_TEAM_B_ID,
          label: "Beta",
          effectiveRole: "editor",
        }),
      ],
      personalHosts: [
        makePersonalHostRecord("p-1", "Studio"),
        makePersonalHostRecord("p-2", "Linux VM"),
        makePersonalHostRecord("p-3", "Build Box"),
      ],
      seedMembers: null,
      isLocalStatus: true,
    });

    openFor({ hostId: TEST_HOST_ID, from: "team", to: null });
  }

  it("from Team omits current team, shows Local and 3 hosts on Personal, and returns to picker via Back", async () => {
    openTeamPicker();
    await screen.findByTestId("move-destination-picker");
    const localBtn = screen.getByTestId("move-destination-local");
    expect(localBtn.textContent).toContain(`${TEST_HOST_NAME}'s own settings`);
    const personalBtn = screen.getByTestId("move-destination-personal");
    await waitFor(() => expect(personalBtn.textContent).toContain("3 hosts"));
    expect(
      screen.queryByTestId(`move-destination-team:${TEST_TEAM_A_ID}`),
    ).toBeNull();
    expect(
      screen.getByTestId(`move-destination-team:${TEST_TEAM_B_ID}`),
    ).toBeTruthy();

    fireEvent.click(personalBtn);
    await screen.findByTestId("one-plan-move-review-body");
    fireEvent.click(screen.getByTestId("one-plan-move-back"));
    await screen.findByTestId("move-destination-picker");
  });

  it.each(["pending", "error"] as const)(
    "withholds team choices when the source registry read is %s",
    async (state) => {
      boundary.registeredHostsState = state;
      openTeamPicker();
      const personal = screen.getByTestId("move-destination-personal");
      await within(personal).findByText("3 hosts");
      expect(screen.getByTestId("move-destination-local")).toBeTruthy();
      expect(
        screen.queryByTestId(`move-destination-team:${TEST_TEAM_A_ID}`),
      ).toBeNull();
      expect(
        screen.queryByTestId(`move-destination-team:${TEST_TEAM_B_ID}`),
      ).toBeNull();
    },
  );

  it("reads cached member count from QueryClient without issuing any members fetch", async () => {
    const localHostOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const localRegistered = makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: undefined,
      connectivity: "connectable",
    });

    const harness = mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [localRegistered],
      registeredOwner: undefined,
      scopeHosts: [localHostOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
          effectiveRole: "admin",
        }),
      ],
      personalHosts: [],
      seedMembers: (pageKey, queryClient) => {
        const pageOne: EnvironmentMembersResponseV12 = {
          members: [
            makeMemberRecord("u-1", "alice", "admin"),
            makeMemberRecord("u-2", "bob", "admin"),
          ],
          nextCursor: "cursor-2",
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        };
        const pageTwo: EnvironmentMembersResponseV12 = {
          members: [makeMemberRecord("u-3", "carol", "editor")],
          nextCursor: null,
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        };
        queryClient.setQueryData(pageKey(TEST_TEAM_A_ENV_ID, null), pageOne, {
          updatedAt: 1_700_000_000_000,
        });
        queryClient.setQueryData(
          pageKey(TEST_TEAM_A_ENV_ID, "cursor-2"),
          pageTwo,
          { updatedAt: 1_700_000_000_000 },
        );
      },
      isLocalStatus: true,
    });

    await screen.findByTestId("member-cache-seeded");
    openFor({ hostId: TEST_HOST_ID, from: "local", to: null });

    const personalRow = await screen.findByTestId("move-destination-personal");
    await waitFor(() =>
      expect(personalRow.textContent).toContain("No hosts yet"),
    );
    const teamRow = await screen.findByTestId(
      `move-destination-team:${TEST_TEAM_A_ID}`,
    );
    expect(teamRow.textContent).toContain("3 members");
    // Only the single environment.list viewer-role read fires; no members list fetch runs.
    expect(harness.memberRequests).toEqual([
      `/api/v3/environments/${TEST_TEAM_A_ENV_ID}/members`,
    ]);
    const memberQueries = harness.queryClient.getQueryCache().findAll({
      predicate: (query) => query.queryKey.includes("environment.members"),
    });
    expect(memberQueries).toHaveLength(2);
    expect(
      memberQueries.every(
        (query) => query.state.dataUpdatedAt === 1_700_000_000_000,
      ),
    ).toBe(true);
  });

  it("omits unknown counts on cold and partial caches without fetching, and updates live once pages complete", async () => {
    const localHostOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const localRegistered = makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: undefined,
      connectivity: "connectable",
    });

    const harness = mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [localRegistered],
      registeredOwner: undefined,
      scopeHosts: [localHostOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
          effectiveRole: "admin",
        }),
      ],
      personalHosts: [],
      seedMembers: null,
      isLocalStatus: true,
    });

    openFor({ hostId: TEST_HOST_ID, from: "local", to: null });

    const personalRow = await screen.findByTestId("move-destination-personal");
    await waitFor(() =>
      expect(personalRow.textContent).toContain("No hosts yet"),
    );
    const teamRow = await screen.findByTestId(
      `move-destination-team:${TEST_TEAM_A_ID}`,
    );
    expect(teamRow.textContent).toContain("Team · Admin · 1 host");
    expect(teamRow.textContent).not.toContain("member");
    expect(harness.memberRequests).toEqual([
      `/api/v3/environments/${TEST_TEAM_A_ENV_ID}/members`,
    ]);

    // Partial first page (missing nextCursor target) must still be omitted, never rendered as partial total.
    const pageOne: EnvironmentMembersResponseV12 = {
      members: [
        makeMemberRecord("u-1", "alice", "admin"),
        makeMemberRecord("u-2", "bob", "admin"),
      ],
      nextCursor: "cursor-2",
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    };
    await act(async () => {
      harness.queryClient.setQueryData(
        membersCacheKey(TEST_TEAM_A_ENV_ID, null, TEST_USER_ID),
        pageOne,
      );
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(teamRow.textContent).not.toContain("member");

    // Completing the final page updates the open picker live without issuing any members fetch.
    const pageTwo: EnvironmentMembersResponseV12 = {
      members: [makeMemberRecord("u-3", "carol", "editor")],
      nextCursor: null,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    };
    act(() => {
      harness.queryClient.setQueryData(
        membersCacheKey(TEST_TEAM_A_ENV_ID, "cursor-2", TEST_USER_ID),
        pageTwo,
      );
    });
    await waitFor(() =>
      expect(teamRow.textContent).toContain(
        "Team · 3 members · Admin · 1 host",
      ),
    );
    expect(harness.memberRequests).toEqual([
      `/api/v3/environments/${TEST_TEAM_A_ENV_ID}/members`,
    ]);
  });

  it("drops invalidated stale counts, ignores another viewer's cache, and reflects changed membership live", async () => {
    const localHostOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const localRegistered = makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: undefined,
      connectivity: "connectable",
    });

    const harness = mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [localRegistered],
      registeredOwner: undefined,
      scopeHosts: [localHostOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
          effectiveRole: "admin",
        }),
      ],
      personalHosts: [],
      seedMembers: (pageKey, queryClient) => {
        const initial: EnvironmentMembersResponseV12 = {
          members: [
            makeMemberRecord("u-1", "alice", "admin"),
            makeMemberRecord("u-2", "bob", "editor"),
            makeMemberRecord("u-3", "carol", "viewer"),
          ],
          nextCursor: null,
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        };
        queryClient.setQueryData(pageKey(TEST_TEAM_A_ENV_ID, null), initial);
        // Another viewer's cached page must never leak into this viewer's count.
        const otherViewerPage: EnvironmentMembersResponseV12 = {
          members: Array.from({ length: 9 }, (_, i) =>
            makeMemberRecord(
              `other-${String(i)}`,
              `other-${String(i)}`,
              "admin",
            ),
          ),
          nextCursor: null,
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        };
        queryClient.setQueryData(
          membersCacheKey(TEST_TEAM_A_ENV_ID, null, "other-viewer"),
          otherViewerPage,
        );
      },
      isLocalStatus: true,
    });

    await screen.findByTestId("member-cache-seeded");
    openFor({ hostId: TEST_HOST_ID, from: "local", to: null });

    const personalRow = await screen.findByTestId("move-destination-personal");
    await waitFor(() =>
      expect(personalRow.textContent).toContain("No hosts yet"),
    );
    const teamRow = await screen.findByTestId(
      `move-destination-team:${TEST_TEAM_A_ID}`,
    );
    expect(teamRow.textContent).toContain("Team · 3 members · Admin · 1 host");

    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: membersCacheKey(TEST_TEAM_A_ENV_ID, null, TEST_USER_ID),
        exact: true,
      });
    });
    await waitFor(() => expect(teamRow.textContent).not.toContain("member"));

    const updated: EnvironmentMembersResponseV12 = {
      members: [
        makeMemberRecord("u-1", "alice", "admin"),
        makeMemberRecord("u-2", "bob", "editor"),
      ],
      nextCursor: null,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: ["legacy-dan", "legacy-erin"],
    };
    act(() => {
      harness.queryClient.setQueryData(
        membersCacheKey(TEST_TEAM_A_ENV_ID, null, TEST_USER_ID),
        updated,
      );
    });
    await waitFor(() =>
      expect(teamRow.textContent).toContain(
        "Team · 4 members · Admin · 1 host",
      ),
    );
    expect(harness.memberRequests).toEqual([
      `/api/v3/environments/${TEST_TEAM_A_ENV_ID}/members`,
    ]);
  });

  it("renders singular 1 member (including legacy members) and uses an authoritative descriptor count when present on cold open", async () => {
    const deltaTeamId = "44444444-4444-4444-8444-444444444444";
    const deltaEnvId = "env-team-delta";
    const deltaDescriptor: EnvironmentDescriptorV11 & {
      readonly memberCount: number;
    } = {
      ...makeEnvironmentDescriptor({
        environmentId: deltaEnvId,
        ownerId: deltaTeamId,
        label: "Delta",
        effectiveRole: "admin",
      }),
      memberCount: 6,
    };

    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [
        makeRegisteredHostItem({
          hostId: TEST_HOST_ID,
          displayName: TEST_HOST_NAME,
          owner: undefined,
          connectivity: "connectable",
        }),
      ],
      registeredOwner: undefined,
      scopeHosts: [
        hostScopeOptionFixture({ hostId: TEST_HOST_ID, name: TEST_HOST_NAME }),
      ],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
          effectiveRole: "admin",
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_B_ENV_ID,
          ownerId: TEST_TEAM_B_ID,
          label: "Beta",
          effectiveRole: "editor",
        }),
        deltaDescriptor,
      ],
      personalHosts: [],
      seedMembers: (pageKey, queryClient) => {
        const legacyOnlyOne: EnvironmentMembersResponseV12 = {
          members: [],
          nextCursor: null,
          legacyRoleNoticeSeenAt: null,
          legacyMembers: ["priya"],
        };
        const regularOne: EnvironmentMembersResponseV12 = {
          members: [makeMemberRecord("u-1", "alice", "editor")],
          nextCursor: null,
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        };
        queryClient.setQueryData(
          pageKey(TEST_TEAM_A_ENV_ID, null),
          legacyOnlyOne,
        );
        queryClient.setQueryData(pageKey(TEST_TEAM_B_ENV_ID, null), regularOne);
      },
      isLocalStatus: true,
    });

    await screen.findByTestId("member-cache-seeded");
    openFor({ hostId: TEST_HOST_ID, from: "local", to: null });

    const alphaRow = await screen.findByTestId(
      `move-destination-team:${TEST_TEAM_A_ID}`,
    );
    const betaRow = screen.getByTestId(
      `move-destination-team:${TEST_TEAM_B_ID}`,
    );
    const deltaRow = screen.getByTestId(`move-destination-team:${deltaTeamId}`);
    expect(alphaRow.textContent).toContain("Team · 1 member · Admin · 1 host");
    expect(betaRow.textContent).toContain("Team · 1 member · Editor · 1 host");
    expect(deltaRow.textContent).toContain("Team · 6 members · Admin · 1 host");
  });

  it("keeps distinct member counts isolated per team across current-team switches", async () => {
    const deltaTeamId = "44444444-4444-4444-8444-444444444444";
    const deltaEnvId = "env-team-delta";
    const alphaOwner = {
      kind: "team" as const,
      id: TEST_TEAM_A_ID,
      name: "Alpha",
    };
    const betaOwner = {
      kind: "team" as const,
      id: TEST_TEAM_B_ID,
      name: "Beta",
    };

    const harness = mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [
        makeRegisteredHostItem({
          hostId: TEST_HOST_ID,
          displayName: TEST_HOST_NAME,
          owner: alphaOwner,
          connectivity: "connectable",
        }),
      ],
      registeredOwner: alphaOwner,
      scopeHosts: [
        hostScopeOptionFixture({ hostId: TEST_HOST_ID, name: TEST_HOST_NAME }),
      ],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [
        personalDescriptor(0),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
          effectiveRole: "admin",
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_B_ENV_ID,
          ownerId: TEST_TEAM_B_ID,
          label: "Beta",
          effectiveRole: "editor",
        }),
        makeEnvironmentDescriptor({
          environmentId: deltaEnvId,
          ownerId: deltaTeamId,
          label: "Delta",
          effectiveRole: "admin",
        }),
      ],
      personalHosts: [],
      seedMembers: (pageKey, queryClient) => {
        const makePage = (count: number): EnvironmentMembersResponseV12 => ({
          members: Array.from({ length: count }, (_, i) =>
            makeMemberRecord(`u-${String(i)}`, `user-${String(i)}`, "admin"),
          ),
          nextCursor: null,
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        });
        queryClient.setQueryData(
          pageKey(TEST_TEAM_A_ENV_ID, null),
          makePage(2),
        );
        queryClient.setQueryData(
          pageKey(TEST_TEAM_B_ENV_ID, null),
          makePage(5),
        );
        queryClient.setQueryData(pageKey(deltaEnvId, null), makePage(1));
      },
      isLocalStatus: false,
    });

    await screen.findByTestId("member-cache-seeded");
    openFor({ hostId: TEST_HOST_ID, from: "team", to: null });

    await screen.findByTestId(`move-destination-team:${TEST_TEAM_B_ID}`);
    expect(
      screen.queryByTestId(`move-destination-team:${TEST_TEAM_A_ID}`),
    ).toBeNull();
    expect(
      screen.getByTestId(`move-destination-team:${TEST_TEAM_B_ID}`).textContent,
    ).toContain("Team · 5 members · Editor · 1 host");
    expect(
      screen.getByTestId(`move-destination-team:${deltaTeamId}`).textContent,
    ).toContain("Team · 1 member · Admin · 1 host");

    // Switch the computer's current team from Alpha to Beta and reopen the picker.
    boundary.registeredHosts = [
      makeRegisteredHostItem({
        hostId: TEST_HOST_ID,
        displayName: TEST_HOST_NAME,
        owner: betaOwner,
        connectivity: "connectable",
      }),
    ];
    act(() => {
      useOnePlanMoveStore.getState().close();
    });
    openFor({ hostId: TEST_HOST_ID, from: "team", to: null });

    await screen.findByTestId(`move-destination-team:${TEST_TEAM_A_ID}`);
    expect(
      screen.queryByTestId(`move-destination-team:${TEST_TEAM_B_ID}`),
    ).toBeNull();
    expect(
      screen.getByTestId(`move-destination-team:${TEST_TEAM_A_ID}`).textContent,
    ).toContain("Team · 2 members · Admin · 1 host");
    expect(
      screen.getByTestId(`move-destination-team:${deltaTeamId}`).textContent,
    ).toContain("Team · 1 member · Admin · 1 host");

    // Live update on Delta updates Delta alone without touching Alpha.
    act(() => {
      harness.queryClient.setQueryData(
        membersCacheKey(deltaEnvId, null, TEST_USER_ID),
        {
          members: [
            makeMemberRecord("d-1", "d1", "admin"),
            makeMemberRecord("d-2", "d2", "editor"),
            makeMemberRecord("d-3", "d3", "viewer"),
          ],
          nextCursor: null,
          legacyRoleNoticeSeenAt: null,
          legacyMembers: [],
        } satisfies EnvironmentMembersResponseV12,
      );
    });
    await waitFor(() =>
      expect(
        screen.getByTestId(`move-destination-team:${deltaTeamId}`).textContent,
      ).toContain("Team · 3 members · Admin · 1 host"),
    );
    expect(
      screen.getByTestId(`move-destination-team:${TEST_TEAM_A_ID}`).textContent,
    ).toContain("Team · 2 members · Admin · 1 host");
  });

  it("shows search input only when more than 8 destinations exist, filters options, and opens review on selection", async () => {
    const localHostOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const localRegistered = makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: undefined,
      connectivity: "connectable",
    });

    const teams: EnvironmentDescriptorV11[] = [];
    for (let i = 1; i <= 7; i += 1) {
      teams.push(
        makeEnvironmentDescriptor({
          environmentId: `env-team-${String(i)}`,
          ownerId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          label: `Team 0${String(i)}`,
          effectiveRole: "admin",
        }),
      );
    }
    const zetaTeamId = "00000000-0000-4000-8000-000000000099";
    teams.push(
      makeEnvironmentDescriptor({
        environmentId: "env-team-zeta",
        ownerId: zetaTeamId,
        label: "Zeta Platform",
        effectiveRole: "editor",
      }),
    );

    const harness = mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: null,
      registeredHosts: [localRegistered],
      registeredOwner: undefined,
      scopeHosts: [localHostOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [personalDescriptor(0), ...teams],
      personalHosts: [],
      seedMembers: null,
      isLocalStatus: true,
    });

    openFor({ hostId: TEST_HOST_ID, from: "local", to: null });

    const searchInput = await screen.findByTestId("move-destination-search");
    fireEvent.change(searchInput, { target: { value: "zeta" } });

    expect(
      screen.getByTestId(`move-destination-team:${zetaTeamId}`).textContent,
    ).toContain("Zeta Platform");
    expect(
      screen.queryByTestId(
        "move-destination-team:00000000-0000-4000-8000-000000000001",
      ),
    ).toBeNull();

    fireEvent.click(screen.getByTestId(`move-destination-team:${zetaTeamId}`));
    await screen.findByTestId("one-plan-move-confirm");
    expect(harness.plans).toMatchObject([
      {
        requestedTeamId: zetaTeamId,
        plan: {
          direction: "local_to_team",
          targetTeamId: zetaTeamId,
          targetEnvironmentId: "env-team-zeta",
        },
      },
    ]);
    expect(screen.getByTestId("one-plan-move-dialog").textContent).toContain(
      "Zeta Platform",
    );
  });
});

describe("<LocalUpgradeCard /> and useLocalUpgradeCardShown", () => {
  it("hides when account has only 1 host", () => {
    const localOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const localRegistered = makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: undefined,
      connectivity: "connectable",
    });

    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: TEST_HOST_ID,
      registeredHosts: [localRegistered],
      registeredOwner: undefined,
      scopeHosts: [localOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [personalDescriptor(0)],
      personalHosts: [],
      seedMembers: null,
      isLocalStatus: true,
    });

    expect(screen.getByTestId("local-upgrade-hidden")).toBeTruthy();
    expect(screen.queryByTestId("local-upgrade-card")).toBeNull();
  });

  it("hides when inspecting a remote computer even with multiple hosts in the account", () => {
    const localOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const otherOption = hostScopeOptionFixture({
      hostId: TEST_OTHER_HOST_ID,
      name: "Remote Box",
    });

    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: TEST_OTHER_HOST_ID,
      registeredHosts: [
        makeRegisteredHostItem({
          hostId: TEST_HOST_ID,
          displayName: TEST_HOST_NAME,
          owner: undefined,
          connectivity: "connectable",
        }),
        makeRegisteredHostItem({
          hostId: TEST_OTHER_HOST_ID,
          displayName: "Remote Box",
          owner: undefined,
          connectivity: "connectable",
        }),
      ],
      registeredOwner: undefined,
      scopeHosts: [localOption, otherOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [personalDescriptor(0)],
      personalHosts: [],
      seedMembers: null,
      isLocalStatus: true,
    });

    expect(screen.getByTestId("local-upgrade-hidden")).toBeTruthy();
    expect(screen.queryByTestId("local-upgrade-card")).toBeNull();
  });

  it("shows empty-Personal copy, then shows Personal host preview names when other machines share Personal", async () => {
    const localOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });
    const secondRegistered = makeRegisteredHostItem({
      hostId: TEST_OTHER_HOST_ID,
      displayName: "Studio",
      owner: undefined,
      connectivity: "connectable",
    });
    const localRegistered = makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: undefined,
      connectivity: "connectable",
    });

    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: TEST_HOST_ID,
      registeredHosts: [localRegistered, secondRegistered],
      registeredOwner: undefined,
      scopeHosts: [localOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [personalDescriptor(0)],
      personalHosts: [],
      seedMembers: null,
      isLocalStatus: true,
    });

    const cardEmpty = await screen.findByTestId("local-upgrade-card");
    await waitFor(() =>
      expect(cardEmpty.textContent).toContain("No hosts yet"),
    );
    expect(cardEmpty.textContent).toContain("One setup for all your computers");
    expect(cardEmpty.textContent).toContain(
      "Each computer keeps its own settings today. Personal shares one set between the computers you move.",
    );

    cleanup();
    resetNegotiatedManifests();
    useOnePlanMoveStore.setState({
      request: null,
      keptLocalHostIds: new Set(),
      keptLocalByAccount: {},
    });

    const thirdRegistered = makeRegisteredHostItem({
      hostId: "12345678-1234-4123-8123-123456789abc",
      displayName: "Linux VM",
      owner: undefined,
      connectivity: "connectable",
    });

    const personalHosts = [
      makePersonalHostRecord(TEST_OTHER_HOST_ID, "Studio"),
    ];
    const harness = mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: TEST_HOST_ID,
      registeredHosts: [localRegistered, secondRegistered, thirdRegistered],
      registeredOwner: undefined,
      scopeHosts: [localOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [personalDescriptor(2)],
      personalHosts,
      seedMembers: null,
      isLocalStatus: true,
    });

    const cardWithHosts = await screen.findByTestId("local-upgrade-card");
    await within(cardWithHosts).findByText(
      `Studio already shares Personal. ${TEST_HOST_NAME} keeps its own settings until you move it.`,
    );

    personalHosts.push(
      makePersonalHostRecord(thirdRegistered.hostId, "Linux VM"),
    );
    await act(async () => {
      await harness.queryClient.refetchQueries({
        predicate: (query) => query.queryKey.includes("environment.host.list"),
      });
    });
    await waitFor(() =>
      expect(cardWithHosts.textContent).toContain(
        `Studio, Linux VM already share Personal. ${TEST_HOST_NAME} keeps its own settings until you move it.`,
      ),
    );
  });

  it("Move to Personal… opens OnePlanMoveDialog and Keep local dismisses the card permanently", async () => {
    const localOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });

    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: TEST_HOST_ID,
      registeredHosts: [
        makeRegisteredHostItem({
          hostId: TEST_HOST_ID,
          displayName: TEST_HOST_NAME,
          owner: undefined,
          connectivity: "connectable",
        }),
        makeRegisteredHostItem({
          hostId: TEST_OTHER_HOST_ID,
          displayName: "Studio",
          owner: undefined,
          connectivity: "connectable",
        }),
      ],
      registeredOwner: undefined,
      scopeHosts: [localOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [personalDescriptor(0)],
      personalHosts: [],
      seedMembers: null,
      isLocalStatus: true,
    });

    await screen.findByTestId("local-upgrade-card");
    fireEvent.click(screen.getByTestId("local-upgrade-move"));

    expect(useOnePlanMoveStore.getState().request).toEqual({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
      picked: null,
      opening: 1,
    });
    await screen.findByTestId("one-plan-move-dialog");

    act(() => {
      useOnePlanMoveStore.getState().close();
    });

    fireEvent.click(screen.getByTestId("local-upgrade-keep-local"));
    expect(
      useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
    ).toBe(true);
    expect(screen.getByTestId("local-upgrade-hidden")).toBeTruthy();
    expect(screen.queryByTestId("local-upgrade-card")).toBeNull();
  });

  it("suppresses LocalUpgradeCard after confirming a move back to local", async () => {
    const localOption = hostScopeOptionFixture({
      hostId: TEST_HOST_ID,
      name: TEST_HOST_NAME,
    });

    mountPickerAndCardHarness({
      localHostId: TEST_HOST_ID,
      probeHostId: TEST_HOST_ID,
      registeredHosts: [
        makeRegisteredHostItem({
          hostId: TEST_HOST_ID,
          displayName: TEST_HOST_NAME,
          owner: undefined,
          connectivity: "connectable",
        }),
        makeRegisteredHostItem({
          hostId: TEST_OTHER_HOST_ID,
          displayName: "Studio",
          owner: undefined,
          connectivity: "connectable",
        }),
      ],
      registeredOwner: undefined,
      scopeHosts: [localOption],
      initialSnapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      environments: [personalDescriptor(2)],
      personalHosts: [
        makePersonalHostRecord(TEST_HOST_ID, TEST_HOST_NAME),
        makePersonalHostRecord(TEST_OTHER_HOST_ID, "Studio"),
      ],
      seedMembers: null,
      isLocalStatus: false,
    });

    expect(screen.getByTestId("local-upgrade-card")).toBeTruthy();

    openFor({
      hostId: TEST_HOST_ID,
      from: "personal",
      to: { kind: "local" },
    });

    const confirmBtn = await screen.findByTestId("one-plan-move-confirm");
    fireEvent.click(confirmBtn);

    fireEvent.click(await screen.findByTestId("move-progress-dialog-done"));
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );
    expect(
      useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
    ).toBe(true);
    expect(screen.getByTestId("local-upgrade-hidden")).toBeTruthy();
  });

  it.each([true, false])(
    "opens the named picker from Local with the upgrade card shown=%s",
    async (shown) => {
      mountKeptLocalRow();
      await screen.findByTestId("local-upgrade-card");
      act(() =>
        useAuthStore.setState({
          contextMetadata: {
            userId: TEST_USER_ID,
            username: "oneplan",
            directory: namedComputerPage(),
            scopedMethods: new Map([
              ["scoped.host.directory", { major: 1, minor: 0 }],
            ]),
          },
        }),
      );
      if (!shown)
        fireEvent.click(screen.getByTestId("local-upgrade-keep-local"));
      fireEvent.click(screen.getByRole("button", { name: "Move to…" }));
      expect(useOnePlanMoveStore.getState().request).toMatchObject({
        hostId: TEST_HOST_ID,
        from: "local",
        to: null,
      });
    },
  );

  it("keeps the card hidden and shows Move to Personal… after the store remounts from storage", async () => {
    mountKeptLocalRow();

    await screen.findByTestId("local-upgrade-card");
    expect(screen.queryByTestId("host-environment-move-personal")).toBeNull();
    fireEvent.click(screen.getByTestId("local-upgrade-keep-local"));
    expect(screen.getByTestId("local-upgrade-hidden")).toBeTruthy();
    expect(screen.getByTestId("host-environment-move-personal")).toBeTruthy();

    act(() => {
      useOnePlanMoveStore.setState({ keptLocalHostIds: new Set() });
    });
    await rehydrateOnePlanMove();

    await waitFor(() => {
      expect(screen.getByTestId("local-upgrade-hidden")).toBeTruthy();
    });
    expect(screen.queryByTestId("local-upgrade-card")).toBeNull();
    expect(screen.getByTestId("host-environment-move-personal")).toBeTruthy();
    expect(
      useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
    ).toBe(true);
  });

  it("a stored answer for another host does not hide this host's card", async () => {
    mountKeptLocalRow();
    await screen.findByTestId("local-upgrade-card");

    window.localStorage.removeItem(KEPT_LOCAL_STORAGE_KEY);
    rememberOtherHostLocal();
    await rehydrateOnePlanMove();

    await waitFor(() => {
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_OTHER_HOST_ID),
      ).toBe(true);
    });
    expect(screen.getByTestId("local-upgrade-card")).toBeTruthy();
    expect(screen.queryByTestId("local-upgrade-hidden")).toBeNull();
    expect(
      useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
    ).toBe(false);
    expect(screen.queryByTestId("host-environment-move-personal")).toBeNull();
  });
});

function mountKeptLocalRow(): void {
  const localOption = hostScopeOptionFixture({
    hostId: TEST_HOST_ID,
    name: TEST_HOST_NAME,
  });
  mountPickerAndCardHarness({
    localHostId: TEST_HOST_ID,
    probeHostId: TEST_HOST_ID,
    showEnvironmentRow: true,
    registeredHosts: [
      makeRegisteredHostItem({
        hostId: TEST_HOST_ID,
        displayName: TEST_HOST_NAME,
        owner: undefined,
        connectivity: "connectable",
      }),
      makeRegisteredHostItem({
        hostId: TEST_OTHER_HOST_ID,
        displayName: "Studio",
        owner: undefined,
        connectivity: "connectable",
      }),
    ],
    registeredOwner: undefined,
    scopeHosts: [localOption],
    initialSnapshot: makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {},
    }),
    environments: [personalDescriptor(0)],
    personalHosts: [],
    seedMembers: null,
    isLocalStatus: true,
  });
}
