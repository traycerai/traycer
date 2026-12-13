import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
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
const FACTS = { state: "stopped", frozen: false, summary: SUMMARY } as const;
function stopped(
  sandbox: Pick<HostScopeSandbox, "ownerKind" | "teamOwned">,
  owner: HostOwnerPrincipal | undefined,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId: HOST,
    isLocalMachine: false,
    connectable: false,
    kind: "sandbox",
    item:
      owner === undefined
        ? null
        : {
            hostId: HOST,
            displayName: HOST,
            platform: "linux",
            kind: "sandbox",
            publicKey: "pk",
            createdAt: "2026-10-01T00:00:00.000Z",
            updatePolicy: "manual",
            status: {
              connectivity: "connectable",
              viewerReachability: "unknown",
              clientCloud: "ok",
              updateState: "current",
              appVersion: "1.5.0",
              lastSeenAt: null,
            },
            owner,
          },
    sandbox: { ...FACTS, ...sandbox },
  });
}
// Personal is proven, never assumed: the positive fixture names its owner.
const STOPPED = stopped({ ownerKind: "user", teamOwned: false }, undefined);
const UNRESOLVED = stopped(
  { ownerKind: "unknown", teamOwned: false },
  undefined,
);
const teamStopped = (id: string, name: string) =>
  stopped({ ownerKind: "team", teamOwned: true }, { kind: "team", id, name });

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
    fixture.hosts = [STOPPED];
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

  it("drops an unused default when the picker closes before the sandbox wakes", () => {
    const { unmount } = renderHook(() =>
      useStageTaskSandboxDefault(SURFACE, STOPPED),
    );
    expect(readStagedSandbox(SURFACE)?.target).toMatchObject({
      hostId: HOST,
      verb: "start",
    });
    unmount();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("stages nothing for a sandbox whose owner is not proven, then Personal once it is", () => {
    const initialProps: { host: HostScopeOption } = { host: UNRESOLVED };
    const { rerender } = renderHook(
      ({ host }: { host: HostScopeOption }) =>
        useStageTaskSandboxDefault(SURFACE, host),
      { initialProps },
    );
    expect(readStagedSandbox(SURFACE)).toBeNull();

    rerender({ host: STOPPED });
    expect(readStagedSandbox(SURFACE)?.target).toMatchObject({
      sandboxId: SUMMARY.id,
      configuration: { kind: "personal" },
    });
  });

  it("restages the default under the new payer when the same sandbox and verb resolve to another team, and keeps an explicit choice", () => {
    const initialProps: { host: HostScopeOption } = {
      host: teamStopped("team-a", "Alpha"),
    };
    const { rerender } = renderHook(
      ({ host }: { host: HostScopeOption }) =>
        useStageTaskSandboxDefault(SURFACE, host),
      { initialProps },
    );
    expect(readStagedSandbox(SURFACE)?.target).toMatchObject({
      configuration: { kind: "team", teamId: "team-a" },
    });

    rerender({ host: teamStopped("team-b", "Bravo") });
    expect(readStagedSandbox(SURFACE)?.target).toMatchObject({
      sandboxId: SUMMARY.id,
      verb: "start",
      configuration: { kind: "team", teamId: "team-b" },
    });

    const explicit: StagedSandboxTarget = {
      kind: "existing",
      hostId: "other-sandbox",
      sandboxId: "other-sandbox-id",
      name: "Explicit pick",
      configuration: { kind: "personal" },
      verb: "resume",
    };
    act(() => useStagedSandboxStore.getState().stage(SURFACE, explicit));
    rerender({ host: teamStopped("team-c", "Charlie") });
    expect(readStagedSandbox(SURFACE)?.target).toBe(explicit);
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
    const initialProps: { host: HostScopeOption | null } = { host: STOPPED };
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
