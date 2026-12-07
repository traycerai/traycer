import "../../../../__tests__/test-browser-apis";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  formatRemoteBrowserComputerName,
  useRemoteBrowserComputerName,
} from "@/hooks/browser/use-remote-browser-computer-name";

const hookState = vi.hoisted(() => ({
  localHostId: "host-local" as string | null,
  entries: new Map<string, HostDirectoryEntry>(),
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => hookState.localHostId,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    hookState.entries.get(hostId) ?? null,
}));

function makeEntry(hostId: string, label: string): HostDirectoryEntry {
  return {
    hostId,
    label,
    kind: "remote",
    websocketUrl: "wss://relay.test/attach",
    version: "2.4.0",
    transportDialability: "dialable",
  };
}

function makeClassifiedRemoteEntry(options: {
  readonly hostId: string;
  readonly displayName: string;
  readonly kind: "personal" | "sandbox";
  readonly owner: HostListItem["owner"];
}): RemoteHostDirectoryEntry {
  const item: HostListItem = {
    hostId: options.hostId,
    displayName: options.displayName,
    platform: "linux",
    kind: options.kind,
    publicKey: "cHVibGljS2V5",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatePolicy: "auto",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.4.0",
      lastSeenAt: null,
    },
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    ...(options.kind === "sandbox"
      ? {
          sandboxState: "awake",
          sandboxFrozen: false,
          profile: "agent",
        }
      : {}),
  };
  return hostListItemToDirectoryEntry(item, "wss://relay.test/attach");
}

describe("useRemoteBrowserComputerName", () => {
  beforeEach(() => {
    hookState.localHostId = "host-local";
    hookState.entries.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("returns the computer name only when hostId differs from localHostId and resolves to a human label", () => {
    hookState.entries.set("host-local", makeEntry("host-local", "This Mac"));
    hookState.entries.set("host-vm", makeEntry("host-vm", "Build VM"));
    hookState.entries.set("host-raw", makeEntry("host-raw", "host-raw"));

    const local = renderHook(() => useRemoteBrowserComputerName("host-local"));
    expect(local.result.current).toBeNull();

    const remote = renderHook(() => useRemoteBrowserComputerName("host-vm"));
    expect(remote.result.current).toBe("Build VM");

    const rawIdLabel = renderHook(() =>
      useRemoteBrowserComputerName("host-raw"),
    );
    expect(rawIdLabel.result.current).toBeNull();

    const missing = renderHook(() =>
      useRemoteBrowserComputerName("host-missing"),
    );
    expect(missing.result.current).toBeNull();
  });

  it("returns the remote computer name even when localHostId is null (desktop-only mode)", () => {
    hookState.localHostId = null;
    hookState.entries.set("host-vm", makeEntry("host-vm", "Linux VM"));

    const remote = renderHook(() => useRemoteBrowserComputerName("host-vm"));
    expect(remote.result.current).toBe("Linux VM");
  });

  it("distinguishes personal sandboxes, team computers, and team sandboxes in labels", () => {
    const personalComputer = makeClassifiedRemoteEntry({
      hostId: "host-personal",
      displayName: "Studio Mac",
      kind: "personal",
      owner: { kind: "user", id: "user-1" },
    });
    const personalSandbox = makeClassifiedRemoteEntry({
      hostId: "host-psandbox",
      displayName: "Dev Box",
      kind: "sandbox",
      owner: { kind: "user", id: "user-1" },
    });
    const unnamedSandbox = makeClassifiedRemoteEntry({
      hostId: "host-psandbox-unnamed",
      displayName: "host-psandbox-unnamed",
      kind: "sandbox",
      owner: null,
    });
    const teamComputerWithName = makeClassifiedRemoteEntry({
      hostId: "host-team-comp",
      displayName: "Team Runner",
      kind: "personal",
      owner: { kind: "team", id: "team-1", name: "Platform" },
    });
    const unnamedTeamComputer = makeClassifiedRemoteEntry({
      hostId: "host-team-comp-unnamed",
      displayName: "host-team-comp-unnamed",
      kind: "personal",
      owner: { kind: "team", id: "team-1", name: "   " },
    });
    const teamSandboxWithTeam = makeClassifiedRemoteEntry({
      hostId: "host-team-sandbox",
      displayName: "Staging Box",
      kind: "sandbox",
      owner: { kind: "team", id: "team-1", name: "Platform" },
    });
    const teamSandboxViaSandboxMeta: RemoteHostDirectoryEntry = {
      ...unnamedSandbox,
      hostId: "host-team-sandbox-meta",
      label: "Sandbox Meta",
      sandbox: {
        state: "awake",
        frozen: false,
        profile: "agent",
        ownerTeamId: "team-1",
        ownerTeamName: "Infra",
      },
    };
    const unnamedTeamSandbox = makeClassifiedRemoteEntry({
      hostId: "host-team-sandbox-unnamed",
      displayName: "host-team-sandbox-unnamed",
      kind: "sandbox",
      owner: { kind: "team", id: "team-1", name: "Platform" },
    });

    expect(
      formatRemoteBrowserComputerName(
        personalComputer,
        "host-personal",
        "host-local",
      ),
    ).toBe("Studio Mac");
    expect(
      formatRemoteBrowserComputerName(
        personalSandbox,
        "host-psandbox",
        "host-local",
      ),
    ).toBe("Dev Box (Sandbox)");
    expect(
      formatRemoteBrowserComputerName(
        unnamedSandbox,
        "host-psandbox-unnamed",
        "host-local",
      ),
    ).toBe("Sandbox");
    expect(
      formatRemoteBrowserComputerName(
        teamComputerWithName,
        "host-team-comp",
        "host-local",
      ),
    ).toBe("Team Runner (Team · Platform)");
    expect(
      formatRemoteBrowserComputerName(
        unnamedTeamComputer,
        "host-team-comp-unnamed",
        "host-local",
      ),
    ).toBe("Team computer");
    expect(
      formatRemoteBrowserComputerName(
        teamSandboxWithTeam,
        "host-team-sandbox",
        "host-local",
      ),
    ).toBe("Staging Box (Team sandbox · Platform)");
    expect(
      formatRemoteBrowserComputerName(
        teamSandboxViaSandboxMeta,
        "host-team-sandbox-meta",
        "host-local",
      ),
    ).toBe("Sandbox Meta (Team sandbox · Infra)");
    expect(
      formatRemoteBrowserComputerName(
        unnamedTeamSandbox,
        "host-team-sandbox-unnamed",
        "host-local",
      ),
    ).toBe("Team sandbox (Platform)");

    hookState.entries.set("host-team-sandbox", teamSandboxWithTeam);
    hookState.entries.set("host-psandbox", personalSandbox);
    expect(
      renderHook(() => useRemoteBrowserComputerName("host-team-sandbox")).result
        .current,
    ).toBe("Staging Box (Team sandbox · Platform)");
    expect(
      renderHook(() => useRemoteBrowserComputerName("host-psandbox")).result
        .current,
    ).toBe("Dev Box (Sandbox)");
    expect(
      formatRemoteBrowserComputerName(
        teamSandboxWithTeam,
        "host-team-sandbox",
        "host-team-sandbox",
      ),
    ).toBeNull();
  });
});
