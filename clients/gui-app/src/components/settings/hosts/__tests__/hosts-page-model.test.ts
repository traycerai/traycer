import { describe, expect, it } from "vitest";
import {
  buildHostsListPresentation,
  compareSemver,
  type BuildHostsPageRowsInput,
  type HostListRowItem,
  type HostsListPresentation,
} from "@/components/settings/hosts/hosts-page-model";

function row(hostId: string, hasDifferences: boolean): HostListRowItem {
  return {
    hostId,
    name: hostId,
    shortId: hostId.slice(0, 4),
    isDuplicateName: false,
    displayLabel: hostId,
    kind: "computer",
    isStillLocal: false,
    isThisMac: false,
    platformLabel: null,
    dotTone: "online",
    isOnline: true,
    statusWord: null,
    sandboxState: null,
    sandboxBucket: null,
    isAutomationSandbox: false,
    sandboxSummary: null,
    currentVersion: null,
    desiredVersion: null,
    latestAvailableVersion: null,
    updatesExternallyManaged: false,
    policyRoute: { kind: "registry" },
    canUpdate: false,
    isQueuedForUpdate: false,
    versionFacts: null,
    overrideEntries: [],
    hasDifferences,
  };
}

function presentation(input: {
  readonly envHosts: readonly HostListRowItem[];
  readonly hostFilter: readonly string[] | null;
  readonly stickHostId: string | null;
  readonly summaryByHostId: BuildHostsPageRowsInput["summaryByHostId"];
}): HostsListPresentation {
  return buildHostsListPresentation({
    envName: "Personal",
    envHosts: input.envHosts,
    stillLocalHosts: [],
    query: "",
    differs: true,
    hostFilter: input.hostFilter,
    hostFilterLabel: null,
    stickHostId: input.stickHostId,
    summaryByHostId: input.summaryByHostId,
    listSegment: "computers",
    suspendedExpanded: false,
    offlineShown: 0,
    localOfflineShown: false,
  });
}

function countText(result: HostsListPresentation): string {
  const heading = result.virtualItems[0];
  if (result.virtualItems.length === 0 || heading.kind !== "heading") {
    throw new Error("expected a differs heading");
  }
  return heading.countText;
}

function hostIds(result: HostsListPresentation): string[] {
  return result.virtualItems.flatMap((item) =>
    item.kind === "host" ? [item.host.hostId] : [],
  );
}

describe("buildHostsListPresentation differs counts", () => {
  it("keeps a narrowed host visible and uncounted after its last difference clears", () => {
    const result = presentation({
      envHosts: [row("host-a", false)],
      hostFilter: ["host-a"],
      stickHostId: "host-a",
      summaryByHostId: new Map(),
    });
    expect(countText(result)).toBe("No differences");
    expect(hostIds(result)).toEqual(["host-a"]);
    const host = result.virtualItems.find((item) => item.kind === "host");
    expect(host?.kind === "host" ? host.rightStatusOverride : null).toBe(
      "Matches Personal",
    );
    expect(result.settableFilteredHostIds).toEqual(["host-a"]);
  });

  it("keeps a narrowed host visible before the summary has loaded", () => {
    const result = presentation({
      envHosts: [row("host-a", false)],
      hostFilter: ["host-a"],
      stickHostId: null,
      summaryByHostId: null,
    });
    expect(hostIds(result)).toEqual(["host-a"]);
    expect(countText(result)).toBe("No differences");
    const host = result.virtualItems.find((item) => item.kind === "host");
    expect(host?.rightStatusOverride).toBeNull();
  });

  it("omits the narrowed host when the loaded summary is empty and no host is sticky", () => {
    const result = presentation({
      envHosts: [row("host-a", false)],
      hostFilter: ["host-a"],
      stickHostId: null,
      summaryByHostId: new Map(),
    });
    expect(hostIds(result)).toEqual([]);
    expect(result.virtualItems.some((item) => item.kind === "empty")).toBe(
      true,
    );
  });

  it("leaves a cleared host out of an unfiltered Differs list unless it is stuck", () => {
    const envHosts = [row("host-a", true), row("host-b", false)];
    const open = presentation({
      envHosts,
      hostFilter: null,
      stickHostId: null,
      summaryByHostId: new Map(),
    });
    expect(hostIds(open)).toEqual(["host-a"]);
    expect(countText(open)).toBe("1");

    const stuck = presentation({
      envHosts,
      hostFilter: null,
      stickHostId: "host-b",
      summaryByHostId: new Map(),
    });
    expect(hostIds(stuck)).toEqual(["host-a", "host-b"]);
    expect(countText(stuck)).toBe("1");
  });

  it("counts only the host that still differs when a narrowed sibling has cleared", () => {
    const result = presentation({
      envHosts: [row("host-a", true), row("host-b", false)],
      hostFilter: ["host-a", "host-b"],
      stickHostId: "host-b",
      summaryByHostId: new Map(),
    });
    expect(countText(result)).toBe("1 of 1");
    expect(hostIds(result)).toEqual(["host-a", "host-b"]);
    const cleared = result.virtualItems.find(
      (item) => item.kind === "host" && item.host.hostId === "host-b",
    );
    expect(cleared?.kind === "host" ? cleared.rightStatusOverride : null).toBe(
      "Matches Personal",
    );
  });

  it("counts a narrowed host whose summary is loaded and still differs", () => {
    const result = presentation({
      envHosts: [row("host-a", true)],
      hostFilter: ["host-a"],
      stickHostId: null,
      summaryByHostId: new Map([["host-a", []]]),
    });
    expect(countText(result)).toBe("1 of 1");
    expect(hostIds(result)).toEqual(["host-a"]);
  });

  it("offers Show all when a scoped list excludes a differing host", () => {
    const result = presentation({
      envHosts: [
        row("host-a", true),
        row("host-b", true),
        row("host-c", false),
      ],
      hostFilter: ["host-a"],
      stickHostId: "host-c",
      summaryByHostId: new Map(),
    });
    expect(result.virtualItems[0]).toMatchObject({
      countText: "1 of 2",
      showAllTotal: 2,
    });
  });
});

describe("compareSemver", () => {
  it("rejects missing and non-decimal core components", () => {
    expect(compareSemver("2.0.", "2.0.1")).toBeNull();
    expect(compareSemver("2..1", "2.0.1")).toBeNull();
    expect(compareSemver("2.0.1", "2.0.1e2")).toBeNull();
  });

  it("orders prereleases and ignores version prefixes and build metadata", () => {
    expect(
      compareSemver("2.0.0-rc.2+build.7", "2.0.0-rc.10+build.9"),
    ).toBeLessThan(0);
    expect(compareSemver("v2.0.0+build.1", "2.0.0+build.2")).toBe(0);
  });
});
