import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  useHostReportsCurrentTraycer,
  useHostReportsOlderTraycer,
} from "@/lib/bots-in-tasks/older-computer-version";

// Whether the host directory says a computer runs an older Traycer than this
// app: the version it last reported against this app's own, `false` while the
// directory says nothing of it.

const HOST = "host-elsewhere";

/** What the host directory holds and this app's own version; a case sets them. */
const world = vi.hoisted(() => ({
  entry: null as HostDirectoryEntry | null,
  appVersion: "2.0.0" as string | null,
}));

vi.mock("@/lib/app-version", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-version")>()),
  getClientAppVersion: (): string | null => world.appVersion,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null): HostDirectoryEntry | null =>
    hostId === HOST ? world.entry : null,
}));

afterEach(() => {
  world.entry = null;
  world.appVersion = "2.0.0";
  resetNegotiatedManifests();
});

function entryReporting(version: string | null): HostDirectoryEntry {
  return {
    hostId: HOST,
    label: "Ada's Mac",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:1/rpc",
    version,
    transportDialability: "dialable",
  };
}

function reports(hostId: string | null): boolean {
  return renderHook(() => useHostReportsOlderTraycer(hostId)).result.current;
}

describe("useHostReportsOlderTraycer", () => {
  it("is true when the directory's last reported version is behind this app", () => {
    world.entry = entryReporting("1.9.0");

    expect(reports(HOST)).toBe(true);
  });

  it.each([
    ["the same version as this app", "2.0.0"],
    ["a newer version than this app", "2.1.0"],
    ["no version", null],
  ] as const)("is false when the directory holds %s", (_what, version) => {
    world.entry = entryReporting(version);

    expect(reports(HOST)).toBe(false);
  });

  it("is false when the directory holds no row for the computer, as for a teammate's", () => {
    world.entry = null;

    expect(reports(HOST)).toBe(false);
  });

  it("is false for no host", () => {
    world.entry = entryReporting("1.9.0");

    expect(reports(null)).toBe(false);
  });

  it("is false while this app knows no version of its own", () => {
    world.entry = entryReporting("1.9.0");
    world.appVersion = null;

    expect(reports(HOST)).toBe(false);
  });
});

describe("useHostReportsCurrentTraycer", () => {
  function reportsCurrent(hostId: string | null): boolean {
    return renderHook(() => useHostReportsCurrentTraycer(hostId)).result
      .current;
  }

  it.each([
    ["the same version as this app", "2.0.0"],
    ["a newer version than this app", "2.1.0"],
  ] as const)("is true when the directory holds %s", (_what, version) => {
    world.entry = entryReporting(version);

    expect(reportsCurrent(HOST)).toBe(true);
  });

  it("is false when the directory's version is behind this app's", () => {
    world.entry = entryReporting("1.9.0");

    expect(reportsCurrent(HOST)).toBe(false);
  });

  it.each([
    ["no version", entryReporting(null)],
    ["an unreadable version", entryReporting("not-a-version")],
    ["no row for the computer", null],
  ] as const)("is false when the directory holds %s", (_what, entry) => {
    world.entry = entry;

    expect(reportsCurrent(HOST)).toBe(false);
  });

  it("is false for no host, and while this app knows no version of its own", () => {
    world.entry = entryReporting("2.0.0");
    expect(reportsCurrent(null)).toBe(false);

    world.appVersion = null;
    expect(reportsCurrent(HOST)).toBe(false);
  });
});

// The directory keeps the version a computer last reported, which can lag an
// update; what the computer itself answered in this run does not.
describe("a computer this app has reached", () => {
  function both(): { readonly older: boolean; readonly current: boolean } {
    return renderHook(() => ({
      older: useHostReportsOlderTraycer(HOST),
      current: useHostReportsCurrentTraycer(HOST),
    })).result.current;
  }

  it("is current by its handshake, whatever older version is stored", () => {
    world.entry = entryReporting("1.9.0");
    recordNegotiatedHostMethods(HOST, Object.keys(hostRpcRegistry));

    expect(both()).toEqual({ older: false, current: true });
  });

  it("is older by its handshake, whatever newer version is stored", () => {
    world.entry = entryReporting("2.0.0");
    recordNegotiatedHostMethods(HOST, ["epic.listChatRecords"]);

    expect(both()).toEqual({ older: true, current: false });
  });
});
