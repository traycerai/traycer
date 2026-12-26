import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  readRememberedHosts,
  rememberHosts,
} from "@/lib/host/remembered-hosts";
import { rememberedHostsKey } from "@/lib/persist";

function host(
  hostId: string,
  kind: HostListItem["kind"],
  connectivity: HostListItem["status"]["connectivity"],
): HostListItem {
  return {
    hostId,
    displayName: hostId,
    platform: "Linux",
    kind,
    publicKey: `key-${hostId}`,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.0.0",
      lastSeenAt: "2026-08-01T00:00:00.000Z",
    },
  };
}

afterEach(() => {
  window.localStorage.removeItem(rememberedHostsKey("user-a"));
  window.localStorage.removeItem(rememberedHostsKey("user-b"));
});

describe("remembered host rows", () => {
  it("scopes rows by account and keeps only computers that were not listed offline", () => {
    rememberHosts("user-a", [
      host("online", "personal", "connectable"),
      host("unsure", "personal", "unknown"),
      host("retired", "personal", "offline"),
      host("sandbox", "sandbox", "connectable"),
    ]);

    expect(
      readRememberedHosts("user-a")?.map((row) => [
        row.hostId,
        row.status.connectivity,
      ]),
    ).toEqual([
      ["online", "connectable"],
      ["unsure", "unknown"],
    ]);
    expect(readRememberedHosts("user-b")).toBeNull();
  });

  it("ignores corrupt stored rows", () => {
    window.localStorage.setItem(rememberedHostsKey("user-a"), "not-json");
    expect(readRememberedHosts("user-a")).toBeNull();
  });

  it("removes the previous list before a storage write fails", () => {
    rememberHosts("user-a", [host("old", "personal", "connectable")]);
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    try {
      rememberHosts("user-a", [host("new", "personal", "connectable")]);
      expect(readRememberedHosts("user-a")).toBeNull();
    } finally {
      write.mockRestore();
    }
  });
});
