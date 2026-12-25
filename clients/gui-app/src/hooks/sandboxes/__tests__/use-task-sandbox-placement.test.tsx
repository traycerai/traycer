import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import {
  hostLeaseFixture,
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "./sandbox-fixtures";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { swapTerminalRequest } from "@/lib/sandboxes/pending-stage-storage";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import {
  harness,
  PERSONAL_NEW,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import { useTaskTerminalRequest } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { useAuthStore } from "@/stores/auth/auth-store";
import { tabSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  restingTargetFor,
  stageIsRestingPick,
  useStageRestingHost,
  useStageTaskSandboxDefault,
  useTaskSandboxHost,
} from "@/hooks/sandboxes/use-task-sandbox-placement";

const fixture = vi.hoisted(() => ({
  nodes: new Set<string>(),
  task: { kind: "none" } as TaskHostsView,
  hosts: [] as HostScopeOption[],
}));

vi.mock("@/hooks/epic/use-epic-node-host-ids", () => ({
  useEpicNodeHostIds: () => fixture.nodes,
}));
vi.mock("@/hooks/epic/use-task-hosts-view", () => ({
  useTaskHostsView: () => fixture.task,
}));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => hostOptionsFixture({ hosts: fixture.hosts }),
}));

const TASK = "task";
const SURFACE = "new-terminal";
const HOST = "sandbox-host";
const SUMMARY = sandboxSummaryFixture({ hostId: HOST, state: "stopped" });
const STOPPED = hostScopeOptionFixture({
  hostId: HOST,
  isLocalMachine: false,
  connectable: false,
  kind: "sandbox",
  sandbox: {
    state: "stopped",
    registryState: "stopped",
    frozen: false,
    teamOwned: false,
    ownerKind: "unknown",
    summary: SUMMARY,
  },
});
const PERSONAL_STOPPED = hostScopeOptionFixture({
  ...STOPPED,
  item: {
    hostId: HOST,
    displayName: "Build box",
    platform: "linux-x64",
    kind: "sandbox",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    owner: { kind: "user", id: "user-me" },
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
  },
  sandbox: {
    state: "stopped",
    registryState: "stopped",
    frozen: false,
    teamOwned: false,
    ownerKind: "user",
    summary: SUMMARY,
  },
});
const UNRESOLVED_TEAM_STOPPED = hostScopeOptionFixture({
  ...STOPPED,
  sandbox: {
    state: "stopped",
    registryState: "stopped",
    frozen: false,
    teamOwned: true,
    ownerKind: "team",
    summary: sandboxSummaryFixture({
      hostId: HOST,
      state: "stopped",
      createdBy: { userId: "user-ada", displayName: "Ada" },
      wakePayer: null,
      keptBy: null,
    }),
  },
});

afterEach(() => {
  useStagedSandboxStore.getState().clear(SURFACE);
  fixture.nodes = new Set();
  fixture.task = { kind: "none" };
  fixture.hosts = [];
});

describe("the task's sandbox placement", () => {
  it("uses the published agent host that a different principal did not project locally", () => {
    fixture.task = {
      kind: "hosts",
      hosts: [
        {
          hostId: HOST,
          label: null,
          principal: { kind: "team", id: "team" },
          reach: "other_principal",
          sandboxEnd: null,
        },
      ],
    };
    fixture.hosts = [STOPPED];
    const { result, rerender } = renderHook(() => useTaskSandboxHost(TASK));
    expect(result.current).toBe(STOPPED);
    fixture.nodes = new Set(["different-agent-computer"]);
    rerender();
    expect(result.current).toBeNull();
  });

  it("leaves the first action staged while the sole sandbox is stopped", () => {
    fixture.nodes = new Set([HOST]);
    fixture.hosts = [PERSONAL_STOPPED];
    renderHook(() => {
      useStageTaskSandboxDefault(SURFACE, useTaskSandboxHost(TASK));
    });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "staged",
      target: {
        kind: "existing",
        hostId: HOST,
        sandboxId: SUMMARY.id,
        verb: "start",
      },
    });
  });

  it("stages the sleeping sandbox it is given, and clears its own stage once another host is given", () => {
    const { rerender } = renderHook(
      ({ pickedHostId }) =>
        useStageRestingHost({
          surfaceKey: SURFACE,
          pickedHostId,
          hosts: [PERSONAL_STOPPED],
          active: true,
        }),
      { initialProps: { pickedHostId: HOST } },
    );
    const staged = readStagedSandbox(SURFACE);
    expect(staged).toMatchObject({
      target: { kind: "existing", hostId: HOST, verb: "start" },
    });
    expect(staged !== null && stageIsRestingPick(staged)).toBe(true);

    rerender({ pickedHostId: "another-host" });

    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("drops an unused default when the picker closes before the sandbox wakes", () => {
    const { unmount } = renderHook(() =>
      useStageTaskSandboxDefault(SURFACE, PERSONAL_STOPPED),
    );
    expect(readStagedSandbox(SURFACE)?.target).toMatchObject({
      hostId: HOST,
      verb: "start",
    });
    unmount();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("keeps an unresolved current-task sandbox selectable but does not stage its wake", () => {
    fixture.task = {
      kind: "hosts",
      hosts: [
        {
          hostId: HOST,
          label: null,
          principal: { kind: "team", id: "team-acme" },
          reach: "other_principal",
          sandboxEnd: null,
        },
      ],
    };
    fixture.hosts = [UNRESOLVED_TEAM_STOPPED];

    const { result } = renderHook(() => {
      const host = useTaskSandboxHost(TASK);
      useStageTaskSandboxDefault(SURFACE, host);
      return host;
    });

    expect(result.current).toBe(UNRESOLVED_TEAM_STOPPED);
    expect(restingTargetFor(UNRESOLVED_TEAM_STOPPED)).toBeNull();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("keeps a withheld-owner current-task sandbox selectable without staging it", () => {
    fixture.nodes = new Set([HOST]);
    fixture.hosts = [STOPPED];

    const { result } = renderHook(() => {
      const host = useTaskSandboxHost(TASK);
      useStageTaskSandboxDefault(SURFACE, host);
      return host;
    });

    expect(result.current).toBe(STOPPED);
    expect(restingTargetFor(STOPPED)).toBeNull();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("refuses bare-ID or blank-named team targets while accepting a full directory fallback pair", () => {
    const bareIdTeam = hostScopeOptionFixture({
      ...UNRESOLVED_TEAM_STOPPED,
      item: {
        ...sandboxHostListItemFixture(HOST, "stopped", false),
        owner: { kind: "team", id: "team-acme", name: "team-acme" },
      },
    });
    const blankNameTeam = hostScopeOptionFixture({
      ...UNRESOLVED_TEAM_STOPPED,
      item: {
        ...sandboxHostListItemFixture(HOST, "stopped", false),
        owner: { kind: "team", id: "team-acme", name: "   " },
      },
    });
    expect(restingTargetFor(bareIdTeam)).toBeNull();
    expect(restingTargetFor(blankNameTeam)).toBeNull();

    const registryItem = sandboxHostListItemFixture(HOST, "stopped", false);
    const baseEntry = hostListItemToDirectoryEntry(
      registryItem,
      "wss://relay.example.test",
    );
    const directoryTeamEntry = {
      ...baseEntry,
      owner: null,
      sandbox: {
        state: "stopped" as const,
        frozen: false,
        profile: null,
        ownerTeamId: "team-acme",
        ownerTeamName: "Acme",
      },
    };
    const [directoryFallback] = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [directoryTeamEntry],
      registry: [registryItem],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: [SUMMARY],
      sandboxListFailed: false,
      nowMs: 0,
    });

    expect(restingTargetFor(directoryFallback)).toEqual({
      kind: "existing",
      hostId: HOST,
      sandboxId: SUMMARY.id,
      name: directoryFallback.name,
      configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
      verb: "start",
    });
  });

  it("drops and refuses to stage a removed lease even with cached sleeping sandbox state", () => {
    const personalItem = {
      ...sandboxHostListItemFixture(HOST, "stopped", false),
      owner: { kind: "user" as const, id: "user-me" },
    };
    const [removed] = buildHostScopeOptions({
      leases: [hostLeaseFixture(HOST, { reason: "removed" })],
      authorityAttached: true,
      directory: [sandboxHostEntryFixture(HOST, "stopped", false)],
      registry: [personalItem],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: [SUMMARY],
      sandboxListFailed: false,
      nowMs: 0,
    });
    fixture.nodes = new Set([HOST]);
    fixture.hosts = [removed];

    const { result } = renderHook(() => {
      const host = useTaskSandboxHost(TASK);
      useStageTaskSandboxDefault(SURFACE, host);
      return host;
    });

    expect(removed.health.state).toBe("removed");
    expect(result.current).toBeNull();
    expect(restingTargetFor(removed)).toBeNull();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("keeps an explicit choice when the task default becomes unavailable", () => {
    const explicit: StagedSandboxTarget = {
      kind: "existing",
      hostId: "other-sandbox",
      sandboxId: "other-sandbox-id",
      name: "Explicit pick",
      configuration: { kind: "personal" },
      verb: "resume",
    };
    const initialProps: { host: HostScopeOption | null } = {
      host: PERSONAL_STOPPED,
    };
    const { rerender } = renderHook(
      ({ host }: { host: HostScopeOption | null }) =>
        useStageTaskSandboxDefault(SURFACE, host),
      { initialProps },
    );
    act(() => useStagedSandboxStore.getState().stage(SURFACE, explicit));
    rerender({ host: null });
    expect(readStagedSandbox(SURFACE)?.target).toBe(explicit);
  });
});

describe("a task tab with a saved terminal request and a resting sandbox", () => {
  it("stages the saved request's New sandbox, not the resting one, and Open terminal sends its key", async () => {
    const surface = tabSurfaceKey("new-terminal", "tab-saved-request");
    const previous = useAuthStore.getState();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "A" },
    });
    const locks = installFakeWebLocks();
    onTestFinished(() => {
      useAuthStore.setState({
        status: previous.status,
        profile: previous.profile,
        contextMetadata: previous.contextMetadata,
      });
      locks.releaseAll();
      locks.restore();
      useStagedSandboxStore.getState().clear(surface);
    });
    const saved = {
      target: { ...PERSONAL_NEW, name: "saved-terminal" },
      clientRequestId: "key-saved-terminal",
      userId: "user-a",
    };
    expect(await swapTerminalRequest("user-a", surface, null, saved)).toBe(
      true,
    );

    renderHook(() => {
      useStageTaskSandboxDefault(surface, PERSONAL_STOPPED);
      useTaskTerminalRequest(surface);
    });

    expect(readStagedSandbox(surface)).toMatchObject({
      target: { kind: "new", name: "saved-terminal" },
      clientRequestId: saved.clientRequestId,
    });
    const { auth, deps } = harness(
      {
        createSandbox: () => ({ kind: "network-error", detail: "reply lost" }),
      },
      true,
      1_000_000,
    );
    useStagedSandboxStore.getState().report(surface, { sendTaken: true });
    await runStagedSandbox(
      surface,
      false,
      { taskId: TASK, resume: false },
      { ...deps, userId: "user-a" },
    );
    expect(auth.requests.map((request) => request.clientRequestId)).toEqual([
      saved.clientRequestId,
    ]);
  });
});
