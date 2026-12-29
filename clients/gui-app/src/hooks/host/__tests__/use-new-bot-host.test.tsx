import { cleanup, renderHook } from "@testing-library/react";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CollaboratorEntry,
  ListEpicCollaboratorsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  chatProjection,
  coolAllEpics,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  claimSandboxStart,
  type SandboxStartAuth,
} from "@/components/host/sandbox-starts";
import { epicCollaboratorsQueryKey } from "@/hooks/epics/epic-collaborators-query-key";
import { readNewBotHost, useNewBotHost } from "@/hooks/host/use-new-bot-host";
import { AuthService } from "@/lib/auth/auth-service";
import {
  TEAM_ID,
  computerRow,
  sandboxRow,
  fleetEntry,
} from "@/lib/composer/__tests__/new-bot-host-fixture";
import { queryClient } from "@/lib/query-client";
import { selectEpicNodeHostIds } from "@/hooks/epic/use-epic-node-host-ids";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";

/**
 * `useNewBotHost` in a render and `readNewBotHost` at a press gather the same
 * facts, so the same state gives the same answer. The sources are stood in
 * for at their hooks; the rule, the task's chats, the authority's leases and
 * the team read from a task's access list are the real ones.
 */

const VIEWER = "viewer-1";
const EPIC = "task-1";
const SESSION_HOST = "session-host";
const TEAM_ENVIRONMENT = "team-environment";

const world = vi.hoisted(() => ({
  hosts: { current: [] as readonly HostScopeOption[] },
  localHostId: { current: null as string | null },
  starting: { current: false },
  entries: { current: null as readonly CollaboratorEntry[] | null },
  teamLoading: { current: false },
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({ hosts: world.hosts.current }),
}));
vi.mock("@/components/settings/host-scope/read-host-options", () => ({
  readHostOptions: () => world.hosts.current,
}));
vi.mock("@/lib/host/runner-host-snapshot", () => ({
  getRunnerHostSnapshot: () => runnerHost,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => ({
    auth: sandboxAuth,
    hostClient: { resolveHostById: () => null },
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: sandboxAuth }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({ data: { hosts: [] }, isLoading: false }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRows: () => ({ data: [], isError: false, isLoading: false }),
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => world.localHostId.current,
}));
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => world.localHostId.current,
}));
vi.mock("@/components/layout/host-readiness-controller-context", () => ({
  useHostReadinessController: () => ({
    startPageAwaitingHost: world.starting.current,
  }),
}));
vi.mock("@/lib/host/this-computer-starting", () => ({
  readThisComputerStarting: () => world.starting.current,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: (select: (state: never) => unknown, fallback: unknown) => {
    const task = getOpenEpicRegistry().peek("task-1");
    return task === null ? fallback : select(task.store.getState() as never);
  },
}));
vi.mock("@/hooks/epic/use-epic-node-host-ids", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-node-host-ids")
  >()),
  useEpicNodeHostIds: () => {
    const task = getOpenEpicRegistry().peek("task-1");
    return task === null
      ? new Set()
      : new Set(selectEpicNodeHostIds(task.store.getState()));
  },
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatHasCloudAuthorization: () => true,
  readCloudChatViewerId: () => "viewer-1",
}));
vi.mock(
  "@/hooks/epics/use-epic-collaborators-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epics/use-epic-collaborators-query")
      >();
    return {
      ...actual,
      useEpicCollaboratorsQuery: (
        _epicId: string,
        options: { readonly enabled: boolean },
      ) => ({
        data:
          !options.enabled || world.entries.current === null
            ? undefined
            : actual.projectCollaborators(world.entries.current),
        isLoading: world.teamLoading.current,
      }),
    };
  },
);

const runnerHost = createFakeRunnerHost({});
const sandboxAuth: SandboxStartAuth = new AuthService({ runnerHost });

const OWN = { kind: "own" } as const;
const TEAM = { kind: "team", teamId: TEAM_ID } as const;

/** The access list of a task the team owns, through its environment. */
const TEAM_OWNED: readonly CollaboratorEntry[] = [
  {
    role: "owner",
    accessType: "organization",
    environmentId: TEAM_ENVIRONMENT,
    grantedAt: 1,
    grantedBy: "system",
    team: { teamId: TEAM_ID, teamName: "Team", teamMembers: [] },
  },
];

/** A person's task with the team's environment attached to it. */
const TEAM_ATTACHED: readonly CollaboratorEntry[] = [
  {
    role: "owner",
    accessType: "direct",
    environmentId: null,
    user: {
      userId: VIEWER,
      profile: {
        handle: VIEWER,
        displayName: VIEWER,
        email: "v@test.dev",
        avatarUrl: "",
      },
    },
    grantedAt: 1,
    grantedBy: "system",
  },
  {
    role: "editor",
    accessType: "organization",
    environmentId: TEAM_ENVIRONMENT,
    grantedAt: 1,
    grantedBy: "system",
    team: { teamId: TEAM_ID, teamName: "Team", teamMembers: [] },
  },
];

/** Puts the answer of the access list where the press reads it. */
function seedAccessList(entries: readonly CollaboratorEntry[] | null): void {
  world.entries.current = entries;
  if (entries === null) return;
  const response: ListEpicCollaboratorsResponse = {
    collaborators: [...entries],
    collaboratorsAvailable: true,
  };
  queryClient.setQueryData(
    epicCollaboratorsQueryKey(SESSION_HOST, EPIC, VIEWER),
    response,
  );
}

/** The list has been asked for, and nothing has answered. */
function leaveAccessListUnanswered(): void {
  world.teamLoading.current = true;
  void queryClient.fetchQuery({
    queryKey: epicCollaboratorsQueryKey(SESSION_HOST, EPIC, VIEWER),
    queryFn: () => new Promise<ListEpicCollaboratorsResponse>(() => undefined),
  });
}

function bothAnswers() {
  const hook = renderHook(() => useNewBotHost(EPIC, false)).result.current;
  return { hook, press: readNewBotHost(EPIC, false) };
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: VIEWER, userName: VIEWER, email: "v@test.dev" },
    contextMetadata: { userId: VIEWER, username: VIEWER },
  });
  world.hosts.current = [];
  world.localHostId.current = null;
  world.starting.current = false;
  world.entries.current = null;
  world.teamLoading.current = false;
  warmEpicAtHost(
    EPIC,
    [
      chatProjection("bot-1", {
        chatKind: "bot",
        hostId: "pc-last",
        userId: VIEWER,
      }),
    ],
    SESSION_HOST,
  );
  const task = getOpenEpicRegistry().peek(EPIC);
  if (task === null) throw new Error("expected the task to be open");
  handleHostIds.set(task, SESSION_HOST);
  task.store.setState({ chatRecordListAuthoritative: true });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  queryClient.clear();
  useSelectionAuthorityStore.getState().reset();
  useStagedSandboxStore.setState({ bySurface: {} });
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

function serve(hostId: string, ready: readonly string[]): void {
  const authority = mountTestSelectionAuthority({
    accountId: VIEWER,
    hosts: ready.map(fleetEntry),
    readyComputers: [hostId],
  });
  // The first session serves; later ones join without taking over.
  for (const id of ready) if (id !== hostId) authority.connectComputer(id);
}

describe("useNewBotHost and readNewBotHost", () => {
  it("answer the host of the person's last bot, with the rule's flags", () => {
    seedAccessList([]);
    world.hosts.current = [
      computerRow("pc-last", { owner: OWN, local: false, offline: false }),
      computerRow("pc-serving", { owner: OWN, local: false, offline: false }),
    ];
    serve("pc-serving", ["pc-last", "pc-serving"]);

    const { hook, press } = bothAnswers();

    expect(hook).toMatchObject({
      hostId: "pc-last",
      tier: "last-used",
      settled: true,
    });
    expect(press).toEqual(hook);
  });

  it("answer a team's host only for a task that team owns, not one it is attached to", () => {
    world.hosts.current = [
      computerRow("pc-last", { owner: TEAM, local: false, offline: false }),
      computerRow("pc-own", { owner: OWN, local: false, offline: false }),
    ];
    serve("pc-own", ["pc-last", "pc-own"]);

    seedAccessList(TEAM_OWNED);
    const owned = bothAnswers();
    seedAccessList(TEAM_ATTACHED);
    const attached = bothAnswers();

    expect(owned.hook).toMatchObject({
      hostId: "pc-last",
      tier: "last-used",
    });
    expect(owned.press).toEqual(owned.hook);
    expect(attached.hook).toMatchObject({
      hostId: "pc-own",
      tier: "effective",
    });
    expect(attached.press).toEqual(attached.hook);
  });

  it("read the access list with no team host listed, and give a team's task none of the person's own", () => {
    world.hosts.current = [
      computerRow("pc-last", { owner: OWN, local: false, offline: false }),
    ];
    serve("pc-last", ["pc-last"]);
    seedAccessList(TEAM_OWNED);

    const { hook, press } = bothAnswers();

    expect(hook.hostId).toBeNull();
    expect(press).toEqual(hook);
  });

  it("wait for a team's access list that has not answered, without holding", () => {
    world.hosts.current = [
      computerRow("pc-last", { owner: TEAM, local: false, offline: false }),
      computerRow("pc-own", { owner: OWN, local: false, offline: false }),
    ];
    serve("pc-own", ["pc-last", "pc-own"]);
    leaveAccessListUnanswered();

    const { hook, press } = bothAnswers();

    expect(hook).toMatchObject({
      hostId: "pc-own",
      settled: false,
      ownerRead: false,
      holdable: false,
    });
    expect(press).toEqual(hook);
  });

  it("agree when nothing is asking for the access list", () => {
    world.hosts.current = [
      computerRow("pc-own", { owner: OWN, local: false, offline: false }),
    ];
    serve("pc-own", ["pc-own"]);

    const { hook, press } = bothAnswers();

    expect(hook).toMatchObject({ hostId: "pc-own", ownerRead: true });
    expect(press).toEqual(hook);
  });

  it("keep this machine through its first start", () => {
    seedAccessList([]);
    world.hosts.current = [
      computerRow("pc-this", { owner: OWN, local: true, offline: false }),
      sandboxRow("sbx", {
        owner: OWN,
        state: "awake",
        summary: {},
        frozen: false,
      }),
    ];
    world.localHostId.current = "pc-this";
    mountTestSelectionAuthority({
      accountId: VIEWER,
      hosts: [fleetEntry("pc-this"), fleetEntry("sbx")],
      readyComputers: [],
      pool: "disabled",
    });
    world.starting.current = true;

    const { hook, press } = bothAnswers();

    expect(hook).toMatchObject({ hostId: "pc-this" });
    expect(press).toEqual(hook);
  });

  it("pass over a sandbox a Start a sandbox press is still setting up", () => {
    world.hosts.current = [
      sandboxRow("sbx-new", {
        owner: OWN,
        state: "awake",
        summary: {},
        frozen: false,
      }),
    ];
    const authority = mountTestSelectionAuthority({
      accountId: VIEWER,
      hosts: [fleetEntry("sbx-new")],
      readyComputers: [],
    });
    // The pool serves; the sandbox is ready but does not take over.
    authority.connectComputer("sbx-new");
    const before = bothAnswers();
    const press = claimSandboxStart(sandboxAuth, {
      surfaceKey: "surface-a",
      epicId: EPIC,
      draftId: null,
      isCurrent: () => true,
      releaseNamedHost: undefined,
    });
    press?.created("sbx-new");
    const during = bothAnswers();
    press?.release();

    expect(before.hook.hostId).toBe("sbx-new");
    expect(during.hook).toMatchObject({ hostId: null, none: true });
    expect(during.press).toEqual(during.hook);
  });
});
