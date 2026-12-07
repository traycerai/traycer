import { describe, expect, it } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { LOCAL_OWNER_JAR_CASES } from "@traycer-clients/shared/test-fixtures/local-owner-jar-cases";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { jarBridgeForHost, jarFreeBridgeForHost } from "../use-browser-sessions";

function remoteEntry(
  kind: "personal" | "sandbox" | "team" | "team-sandbox",
): HostDirectoryEntry {
  const item: HostListItem = {
    hostId: "host-r",
    displayName: "Remote",
    platform: "linux",
    kind: kind === "sandbox" || kind === "team-sandbox" ? "sandbox" : "personal",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
    ...(kind === "sandbox"
      ? { sandboxState: "awake", sandboxFrozen: false, profile: "agent" }
      : {}),
    ...(kind === "team"
      ? { owner: { kind: "team", id: "team-a", name: "Alpha" } }
      : {}),
    ...(kind === "team-sandbox"
      ? {
          sandboxState: "awake",
          sandboxFrozen: false,
          profile: "agent",
          owner: { kind: "team", id: "team-a", name: "Alpha" },
          ownerTeamId: "team-a",
          ownerTeamName: "Alpha",
        }
      : {}),
  };
  return hostListItemToDirectoryEntry(item, "wss://relay.example.test");
}

const LOCAL: HostDirectoryEntry = {
  hostId: "host-local",
  label: "This machine",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:9/stream",
  version: "1.5.0",
  transportDialability: "dialable",
};

describe("jarBridgeForHost and jarFreeBridgeForHost", () => {
  const bridge = new FakeBrowserViewBridge({});

  it.each(LOCAL_OWNER_JAR_CASES)(
    "uses the local owner's jar lane when $name",
    ({ owner, omitOwner, previousOwner, admitted }) => {
      const entryFor = (currentOwner: typeof owner): HostDirectoryEntry =>
        omitOwner ? LOCAL : { ...LOCAL, owner: currentOwner };

      if (previousOwner !== undefined) {
        expect(
          jarBridgeForHost(bridge, { ...LOCAL, owner: previousOwner }),
        ).toBe(bridge);
      }

      expect(jarBridgeForHost(bridge, entryFor(owner))).toBe(
        admitted ? bridge : null,
      );
      expect(jarFreeBridgeForHost(bridge, entryFor(owner))).toBeNull();
    },
  );

  it("routes personal sandbox, team computer, and team sandbox exclusively through jarFreeBridgeForHost", () => {
    for (const kind of ["sandbox", "team", "team-sandbox"] as const) {
      const entry = remoteEntry(kind);
      expect(jarBridgeForHost(bridge, entry)).toBeNull();
      expect(jarFreeBridgeForHost(bridge, entry)).toBe(bridge);
    }
  });

  it("hands the jar bridge on for a personal remote host and keeps jarFreeBridgeForHost null", () => {
    const personal = remoteEntry("personal");
    expect(jarBridgeForHost(bridge, personal)).toBe(bridge);
    expect(jarFreeBridgeForHost(bridge, personal)).toBeNull();
  });

  it("keeps the jar bridge available when the directory has no entry and returns null for jarFreeBridgeForHost", () => {
    expect(jarBridgeForHost(bridge, null)).toBe(bridge);
    expect(jarFreeBridgeForHost(bridge, null)).toBeNull();
  });

  it("stays null when there is no bridge at all", () => {
    expect(jarBridgeForHost(null, remoteEntry("personal"))).toBeNull();
    expect(jarFreeBridgeForHost(null, remoteEntry("sandbox"))).toBeNull();
    expect(jarBridgeForHost(null, null)).toBeNull();
    expect(jarFreeBridgeForHost(null, null)).toBeNull();
  });
});
