import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { browserTabId } from "@/lib/browser-tab-identity";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useNewTaskTeamId } from "../intro-draft-list";

const ACME: HostOwnerPrincipal = { kind: "team", id: "org-acme", name: "acme" };
const ME: HostOwnerPrincipal = { kind: "user", id: "user-1" };
const SOMEONE_ELSE: HostOwnerPrincipal = { kind: "user", id: "user-2" };

function remoteHostEntry(
  hostId: string,
  owner: HostOwnerPrincipal,
): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId,
    label: `Host ${hostId}`,
    kind: "remote",
    websocketUrl: "wss://relay.invalid/attach",
    version: "1.2.3",
    transportDialability: "dialable",
    publicKey: `${hostId}-key`,
    relayFuseGrace: false,
    owner,
    sandbox: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.2.3",
      lastSeenAt: null,
    },
  };
}

function installHostDirectory(
  owners: Readonly<Record<string, HostOwnerPrincipal>>,
): void {
  const rows = new Map(
    Object.entries(owners).map(([hostId, owner]) => [
      hostId,
      remoteHostEntry(hostId, owner),
    ]),
  );
  installHostConnectionRegistrySource({
    directory: {
      findById: (id) => rows.get(id) ?? null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

const SURFACE_KEY = composerSurfaceKey(browserTabId());

function pinComposerToHost(hostId: string): void {
  useSurfaceHostSelectionStore.getState().setSelection(SURFACE_KEY, hostId);
}

function sandboxOf(
  configuration: StagedSandboxTarget["configuration"],
): StagedSandboxTarget {
  return {
    kind: "new",
    configuration,
    shape: {
      os: "linux",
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
}

function renderNewTaskTeamId() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return renderHook(() => useNewTaskTeamId(), {
    wrapper: ({ children }: { readonly children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
  });
}

afterEach(() => {
  resetHostConnectionRegistryForTest();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useStagedSandboxStore.getState().clear(SURFACE_KEY);
});

describe("useNewTaskTeamId: the team the open new task belongs to", () => {
  it("is the team that owns the composer's computer, and Personal once the composer moves to the person's own", () => {
    installHostDirectory({ "host-acme": ACME, "host-mine": ME });
    pinComposerToHost("host-acme");
    const { result } = renderNewTaskTeamId();
    expect(result.current).toBe("org-acme");

    act(() => {
      pinComposerToHost("host-mine");
    });

    expect(result.current).toBeNull();
  });

  it.each([
    ["a computer whose owner is not known", {}],
    ["someone else's computer", { "host-other": SOMEONE_ELSE }],
  ])("is Personal on %s", (_name, owners) => {
    installHostDirectory(owners);
    pinComposerToHost("host-other");

    const { result } = renderNewTaskTeamId();

    expect(result.current).toBeNull();
  });

  it("is a staged team sandbox's team on the person's own computer, and a staged personal sandbox's Personal on a team's computer", () => {
    installHostDirectory({ "host-acme": ACME, "host-mine": ME });
    pinComposerToHost("host-mine");
    const { result } = renderNewTaskTeamId();
    expect(result.current).toBeNull();

    act(() => {
      useStagedSandboxStore.getState().stage(
        SURFACE_KEY,
        sandboxOf({
          kind: "team",
          teamId: "org-globex",
          teamName: "globex",
        }),
      );
    });
    expect(result.current).toBe("org-globex");

    act(() => {
      pinComposerToHost("host-acme");
      useStagedSandboxStore
        .getState()
        .stage(SURFACE_KEY, sandboxOf({ kind: "personal" }));
    });
    expect(result.current).toBeNull();
  });

  it("goes back to the computer's team once the staged sandbox has been handed off", () => {
    installHostDirectory({ "host-acme": ACME });
    pinComposerToHost("host-acme");
    useStagedSandboxStore
      .getState()
      .stage(SURFACE_KEY, sandboxOf({ kind: "personal" }));
    const { result } = renderNewTaskTeamId();
    expect(result.current).toBeNull();

    act(() => {
      useStagedSandboxStore
        .getState()
        .report(SURFACE_KEY, { phase: "handoff", step: "delivering" });
    });

    expect(result.current).toBe("org-acme");
  });
});
