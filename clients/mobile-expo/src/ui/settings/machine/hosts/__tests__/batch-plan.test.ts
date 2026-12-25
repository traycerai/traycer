import "../../../../../live/__tests__/browser-globals";
import { describe, expect, it } from "vitest";
import type { HostListRowItem } from "@/components/settings/hosts/hosts-page-model";
import { batchOf, highestTarget } from "../batch-plan";

function host(
  hostId: string,
  latestAvailableVersion: string | null,
  policyRoute: HostListRowItem["policyRoute"],
): HostListRowItem {
  return {
    hostId,
    name: hostId,
    shortId: hostId,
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
    currentVersion: "1.0.0",
    desiredVersion: null,
    latestAvailableVersion,
    updatesExternallyManaged: false,
    policyRoute,
    canUpdate: true,
    isQueuedForUpdate: false,
    versionFacts: null,
    hasDifferences: false,
  };
}

const registry = { kind: "registry" } as const;

describe("highestTarget", () => {
  it("picks the newest by version order, skipping hosts with none", () => {
    const hosts = [
      host("a", "1.9.0", registry),
      host("b", null, registry),
      host("c", "1.10.0", registry),
      host("d", "1.2.0", registry),
    ];
    expect(highestTarget(hosts, null)).toBe("1.10.0");
    expect(highestTarget(hosts, "2.0.0")).toBe("2.0.0");
  });
});

describe("batchOf", () => {
  it("leaves out hosts whose policy cannot be written", () => {
    const batch = batchOf(
      [
        host("a", "2.0.0", registry),
        host("b", "3.0.0", { kind: "denied" }),
        host("c", "3.0.0", { kind: "unknown" }),
        host("d", "2.0.0", { kind: "sandbox", sandboxId: "box" }),
      ],
      "2.0.0",
    );
    expect(batch.targets.map(({ hostId }) => hostId)).toEqual(["a", "d"]);
    expect(batch.title).toBe("Update 2 hosts to Traycer 2.0.0");
    expect(batch.action).toBe("Update 2 hosts");
  });

  it("keeps each host's own version and drops it from the title when they differ", () => {
    const batch = batchOf(
      [host("a", "1.5.0", registry), host("b", null, registry)],
      "2.0.0",
    );
    expect(batch.targets.map(({ targetVersion }) => targetVersion)).toEqual([
      "1.5.0",
      "2.0.0",
    ]);
    expect(batch).toMatchObject({
      title: "Update 2 hosts",
      showsTarget: true,
      version: "2.0.0",
    });
  });

  it("names one host in the singular", () => {
    expect(batchOf([host("a", "2.0.0", registry)], "2.0.0")).toMatchObject({
      title: "Update 1 host to Traycer 2.0.0",
      action: "Update 1 host",
      showsTarget: false,
    });
  });
});
