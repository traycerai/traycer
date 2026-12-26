// The real Settings, its real entry resolver and the real sandbox list query,
// on a build whose server pool answers for the account. Only the network edge
// and the platform are stood in: what the cloud answers and what one host's
// own machine answers are set apart, and a case changes either as it goes.
// First: registers the Settings shell's boundary mocks and its reset.
import "@/components/settings/hosts/__tests__/hosts-moved-computer-fixture";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { EnvironmentHostRecordV12 } from "@traycer/protocol/host/environment/contracts";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { MovedComputerShell } from "@/components/settings/hosts/__tests__/hosts-moved-computer-shell";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  mountTeamPageOnPoolBuild,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { TEST_TEAM_A_ID } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import {
  DEVELOPMENT_MANIFEST,
  listItem,
  PERSONAL_ENV,
  PERSONAL_ENVIRONMENT,
  personalStatusHandler,
  TEAM_ID,
  WINDOW_HOST_ID,
  type Deferred,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import {
  hostBinding,
  world,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { useSandboxRows } from "@/hooks/sandboxes/use-sandbox-list-query";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The host under test: one the harness can dial. */
export const SUBJECT_HOST = "host-a";
export const TEAM = { id: TEST_TEAM_A_ID, name: "Team T" };
const TEAM_ENVIRONMENT = {
  ...PERSONAL_ENVIRONMENT,
  environmentId: TEAM_ID,
  ownerKind: "organization" as const,
  ownerId: TEAM.id,
  roomId: "room-team",
  label: TEAM.name,
  effectiveRole: "editor" as const,
  kind: "team" as const,
  providerHandle: "handle-team",
};

type MemberRow = Pick<EnvironmentHostRecordV12, "hostId"> &
  Partial<EnvironmentHostRecordV12>;

interface Account {
  /** The sandbox list's rows, or `null` while it cannot be read. */
  sandboxes: readonly SandboxSummary[] | null;
  /** The configuration the account says the host runs. */
  binding: "personal" | "team";
  personalMembers: readonly MemberRow[];
  teamMembers: readonly MemberRow[];
  environmentsFail: boolean;
  bindingFails: boolean;
  membersFail: boolean;
  holdSandboxList: Deferred | null;
  holdBinding: Deferred | null;
  holdMembers: Deferred | null;
}

function emptyAccount(): Account {
  return {
    sandboxes: [],
    binding: "personal",
    personalMembers: [],
    teamMembers: [],
    environmentsFail: false,
    bindingFails: false,
    membersFail: false,
    holdSandboxList: null,
    holdBinding: null,
    holdMembers: null,
  };
}

/** What the account's cloud answers. */
export const account: Account = emptyAccount();

interface Machine {
  /** Where the host's own status says its settings live. */
  settings: "moved" | "local";
  statusFails: boolean;
  /** Its status answers only once this settles. */
  holdStatus: Deferred | null;
}

function answeringMachine(): Machine {
  return { settings: "moved", statusFails: false, holdStatus: null };
}

/** What the host's own machine answers. */
export const machine: Machine = answeringMachine();

// The tier plan is settled once for each process.
beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
  hostBinding.useSandboxRows = () => useSandboxRows().data ?? null;
});

beforeEach(() => {
  Object.assign(account, emptyAccount());
  Object.assign(machine, answeringMachine());
});

afterEach(() => {
  account.holdSandboxList?.resolve();
  account.holdBinding?.resolve();
  account.holdMembers?.resolve();
  machine.holdStatus?.resolve();
});

/** The account with this window's computer, which runs Personal. */
export function mountAccount(): TeamPageHarness {
  recordNegotiatedHostManifest(SUBJECT_HOST, DEVELOPMENT_MANIFEST);
  recordNegotiatedHostManifest(WINDOW_HOST_ID, DEVELOPMENT_MANIFEST);
  world.registry = [listItem(WINDOW_HOST_ID, "connectable")];
  world.directory = [mockLocalHostEntry];
  world.activeHostId = WINDOW_HOST_ID;
  world.options = null;
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: WINDOW_HOST_ID,
        kind: "local",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: WINDOW_HOST_ID,
    readyComputers: [WINDOW_HOST_ID],
    pool: "disabled",
  });
  const harness = mountTeamPageOnPoolBuild(
    { kind: "host" },
    {
      ...personalStatusHandler("moved"),
      "environment.status": async () => {
        const askedHostId = harness.messenger.calls.at(-1)?.authority.endpoint;
        if (askedHostId?.hostId !== SUBJECT_HOST) return status("moved");
        await machine.holdStatus?.promise;
        if (machine.statusFails) throw new Error("the machine did not answer");
        return status(machine.settings);
      },
      "environment.binding.read": async ({ hostId }) => {
        if (hostId !== SUBJECT_HOST) return bindingOf(hostId, "personal");
        await account.holdBinding?.promise;
        if (account.bindingFails) throw new Error("the binding was not read");
        return bindingOf(hostId, account.binding);
      },
      "environment.list": () => {
        if (account.environmentsFail)
          throw new Error("the environments were not read");
        return { environments: [PERSONAL_ENVIRONMENT, TEAM_ENVIRONMENT] };
      },
      "environment.host.list": async ({ environmentId }) => {
        const members =
          environmentId === PERSONAL_ENV
            ? account.personalMembers
            : account.teamMembers;
        await account.holdMembers?.promise;
        if (account.membersFail) throw new Error("the list was not read");
        return {
          hosts: members.map((row) => ({
            ...reachableHost,
            hostLabel: row.hostId,
            ...row,
          })),
        };
      },
    },
  );
  // The app's own cache ages: an answer from a moment ago is not asked for
  // again by mounting one more reader of it.
  harness.queryClient.setDefaultOptions({
    queries: {
      ...harness.queryClient.getDefaultOptions().queries,
      staleTime: 60_000,
      gcTime: 60_000,
    },
  });
  useAuthStore.setState({
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  vi.spyOn(harness.auth, "listSandboxes").mockImplementation(
    async (): Promise<SandboxListFetchResult> => {
      const { sandboxes, holdSandboxList } = account;
      await holdSandboxList?.promise;
      return sandboxes === null
        ? refusal(503, "unavailable")
        : { kind: "ok", response: { sandboxes: [...sandboxes] } };
    },
  );
  return harness;
}

/** The real Settings on its Hosts page, with `children` beside it at the app's root. */
export function renderSettings(
  harness: TeamPageHarness,
  children: ReactNode,
): void {
  render(
    <MovedComputerShell harness={harness} probePersonal={false}>
      {children}
    </MovedComputerShell>,
  );
}

function status(settings: Machine["settings"]) {
  return environmentStatusFixture({
    principal: settings === "local" ? null : { kind: "personal" },
    planes: { records: settings, broker: settings, room: settings },
    consent:
      settings === "moved" ? { acceptedAt: 1, planHash: "plan-1" } : null,
    setup: null,
  });
}

function bindingOf(hostId: string, place: Account["binding"]) {
  return {
    hostId,
    environment: place === "team" ? TEAM_ENVIRONMENT : PERSONAL_ENVIRONMENT,
    explicit: place === "team",
    enrolledByUserId: null,
    canUnbind: false,
    sharingGeneration: null,
  };
}
