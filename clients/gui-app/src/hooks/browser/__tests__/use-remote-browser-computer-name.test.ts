import "../../../../__tests__/test-browser-apis";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useRemoteBrowserComputerName } from "@/hooks/browser/use-remote-browser-computer-name";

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
});
