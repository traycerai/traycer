import { describe, expect, it } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  buildHostScopeOptions,
  sandboxStateOfSnapshotAgainstEntry,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  groupHostOptions,
  hostOptionKindLabel,
  hostOptionPickerGroup,
  hostOptionStatusWord,
  isHostOptionSelectable,
  isSleepingSandboxPick,
  pickableHostOptions,
  sandboxStateWord,
} from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

function item(overrides: Partial<HostListItem>): HostListItem {
  return {
    hostId: "host-a",
    displayName: "Host A",
    platform: "linux",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
    ...overrides,
  };
}

function build(input: {
  readonly registry: readonly HostListItem[];
  readonly sandboxes: readonly SandboxSummary[] | null;
  readonly listFailed?: boolean;
}): ReadonlyMap<string, HostScopeOption> {
  const options = buildHostScopeOptions({
    leases: [],
    authorityAttached: false,
    directory: input.registry.map((row) =>
      hostListItemToDirectoryEntry(row, "wss://relay.example.test"),
    ),
    registry: input.registry,
    localHostId: null,
    activeHostId: null,
    localService: undefined,
    localPlatform: null,
    hasLiveSession: () => false,
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: input.sandboxes,
    sandboxListFailed: input.listFailed === true,
    nowMs: 0,
  });
  return new Map(options.map((option) => [option.hostId, option]));
}

describe("sandboxStateOfSnapshotAgainstEntry", () => {
  it("reads a create-time snapshot's creating as the directory entry's later word", () => {
    const snapshot = sandboxSummaryFixture({ state: "creating" });
    expect(sandboxStateOfSnapshotAgainstEntry("stopped", snapshot)).toBe(
      "stopped",
    );
    expect(sandboxStateOfSnapshotAgainstEntry(null, snapshot)).toBe("creating");
  });

  it("keeps the snapshot while it is still on its way to the entry's destination", () => {
    const snapshot = sandboxSummaryFixture({ state: "stopping" });
    expect(sandboxStateOfSnapshotAgainstEntry("stopped", snapshot)).toBe(
      "stopping",
    );
  });
});

describe("buildHostScopeOptions sandbox facts", () => {
  it("leaves a personal host with no sandbox facts", () => {
    const option = build({ registry: [item({})], sandboxes: [] }).get("host-a");
    expect(option?.kind).toBe("personal");
    expect(option?.sandbox).toBeNull();
  });

  it("takes a sandbox's state, frozen flag and summary from the control plane's row for the same host", () => {
    const summary = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: "sbx-host",
      state: "suspended",
      frozen: false,
      burst: true,
    });
    const options = build({
      registry: [
        item({
          hostId: "sbx-host",
          kind: "sandbox",
          sandboxState: "suspended",
          sandboxFrozen: true,
          profile: "agent",
        }),
        item({ hostId: "other-host", kind: "sandbox", sandboxState: "awake" }),
      ],
      sandboxes: [summary],
    });
    expect(options.get("sbx-host")?.kind).toBe("sandbox");
    expect(options.get("sbx-host")?.sandbox).toEqual({
      state: "suspended",
      registryState: "suspended",
      frozen: false,
      summary,
      ownerKind: "unknown",
      teamOwned: false,
    });
    // The join is by host id: another sandbox does not inherit this summary.
    expect(options.get("other-host")?.sandbox?.summary).toBeNull();
  });

  it.each([
    ["stopping", "stopped"],
    ["suspending", "suspended"],
    ["destroying", "destroyed"],
    ["suspending", "awake"],
    ["resuming", "suspended"],
    ["starting", "stopped"],
  ] as const)(
    "reads the control plane's %s while the registry still says %s",
    (inFlight, registryState) => {
      const summary = sandboxSummaryFixture({
        id: "sbx_1",
        hostId: "sbx-host",
        state: inFlight,
      });
      const option = build({
        registry: [
          item({
            hostId: "sbx-host",
            kind: "sandbox",
            sandboxState: registryState,
          }),
        ],
        sandboxes: [summary],
      }).get("sbx-host");
      expect(option?.sandbox?.state).toBe(inFlight);
    },
  );

  it("lets the registry's state and frozen show when the list's latest read failed, whatever stale row it kept", () => {
    const stale = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: "sbx-host",
      state: "awake",
      frozen: false,
    });
    const option = build({
      registry: [
        item({
          hostId: "sbx-host",
          kind: "sandbox",
          sandboxState: "suspended",
          sandboxFrozen: true,
        }),
      ],
      sandboxes: [stale],
      listFailed: true,
    }).get("sbx-host");
    expect(option?.sandbox?.state).toBe("suspended");
    expect(option?.sandbox?.frozen).toBe(true);
    expect(option?.sandbox?.summary).toBe(stale);
  });

  it("says Waiting for room from the list row only while that row is the lifecycle's source", () => {
    const waiting = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: "sbx-host",
      state: "resuming",
      wakeOperationId: "op_1",
      capacityWait: {
        operationId: "op_1",
        since: 1,
      },
    });
    const registry = [
      item({
        hostId: "sbx-host",
        kind: "sandbox",
        sandboxState: "suspended",
      }),
    ];
    const current = build({ registry, sandboxes: [waiting] }).get("sbx-host");
    const stale = build({
      registry,
      sandboxes: [waiting],
      listFailed: true,
    }).get("sbx-host");
    expect(current?.sandbox ? sandboxStateWord(current.sandbox) : null).toBe(
      "Waiting for room",
    );
    expect(stale?.sandbox ? sandboxStateWord(stale.sandbox) : null).toBe(
      "Suspended",
    );
    expect(stale?.sandbox?.summary).toBe(waiting);
  });

  it("shows a thawed sandbox unfrozen and selectable while the registry still says frozen", () => {
    const thawed = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: "sbx-host",
      state: "resuming",
      frozen: false,
    });
    const option = build({
      registry: [
        item({
          hostId: "sbx-host",
          kind: "sandbox",
          sandboxState: "suspended",
          sandboxFrozen: true,
        }),
      ],
      sandboxes: [thawed],
    }).get("sbx-host");
    expect(option?.sandbox?.state).toBe("resuming");
    expect(option?.sandbox?.frozen).toBe(false);
    expect(option?.sandbox ? sandboxStateWord(option.sandbox) : null).not.toBe(
      "Frozen",
    );
  });

  it("reads a sandbox the registry still has as creating by the list row that is past it", () => {
    // The send to a new sandbox dispatches on the list's `awake`; the registry
    // is re-read only on the directory's tick, so it can still say `creating`.
    const summary = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: "sbx-host",
      state: "awake",
    });
    const option = build({
      registry: [
        item({ hostId: "sbx-host", kind: "sandbox", sandboxState: "creating" }),
      ],
      sandboxes: [summary],
    }).get("sbx-host");
    expect(option?.sandbox?.state).toBe("awake");
    expect(
      option === undefined
        ? null
        : hostOptionStatusWord(option, AVAILABLE_HOST_ROW_SURFACE_STATE),
    ).toBe("Awake");
  });

  it("never reads a destroyed sandbox as frozen, whatever flag the registry kept", () => {
    const option = build({
      registry: [
        item({
          hostId: "sbx-host",
          kind: "sandbox",
          sandboxState: "destroyed",
          sandboxFrozen: true,
          profile: "agent",
        }),
      ],
      sandboxes: null,
    }).get("sbx-host");
    expect(option?.sandbox?.state).toBe("destroyed");
    expect(option?.sandbox?.frozen).toBe(false);
    expect(option?.sandbox ? sandboxStateWord(option.sandbox) : null).toBe(
      "Destroyed",
    );
  });

  it("keeps every sandbox's summary unknown until the control plane's list has answered", () => {
    const option = build({
      registry: [
        item({ hostId: "sbx-host", kind: "sandbox", sandboxState: "awake" }),
      ],
      sandboxes: null,
    }).get("sbx-host");
    expect(option?.sandbox).toEqual({
      state: "awake",
      registryState: "awake",
      frozen: false,
      summary: null,
      ownerKind: "unknown",
      teamOwned: false,
    });
  });

  it("falls back to the control plane's row for a sandbox the registry has no state for yet", () => {
    const option = build({
      registry: [
        item({ hostId: "sbx-host", kind: "sandbox", sandboxState: null }),
      ],
      sandboxes: [
        sandboxSummaryFixture({
          id: "sbx_1",
          hostId: "sbx-host",
          state: "creating",
        }),
      ],
    }).get("sbx-host");
    expect(option?.sandbox?.state).toBe("creating");
  });
});

describe("sandbox grouping predicates", () => {
  const personal = hostScopeOptionFixture({ hostId: "p" });
  const normal = hostScopeOptionFixture({
    hostId: "n",
    kind: "sandbox",
    sandbox: {
      state: "awake",
      registryState: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId: "n", burst: false }),
      ownerKind: "unknown",
      teamOwned: false,
    },
  });
  const burst = hostScopeOptionFixture({
    hostId: "b",
    kind: "sandbox",
    sandbox: {
      state: "awake",
      registryState: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId: "b", burst: true }),
      ownerKind: "unknown",
      teamOwned: false,
    },
  });
  const unanswered = hostScopeOptionFixture({
    hostId: "u",
    kind: "sandbox",
    sandbox: {
      state: "awake",
      registryState: "awake",
      frozen: false,
      summary: null,
      ownerKind: "unknown",
      teamOwned: false,
    },
  });

  it("puts each row in the group the host list and the pickers agree on", () => {
    expect(hostOptionPickerGroup(personal, false)).toBe("personal");
    expect(hostOptionPickerGroup(normal, false)).toBe("sandbox");
    expect(hostOptionPickerGroup(burst, true)).toBe("agent-sandbox");
    expect(hostOptionPickerGroup(burst, false)).toBe("agent-sandbox");
    expect(hostOptionPickerGroup(unanswered, false)).toBe("hidden");
    expect(hostOptionPickerGroup(unanswered, true)).toBe("sandbox");
  });

  it("keeps the list's own order inside each group and never drops the row a surface points at", () => {
    const groups = groupHostOptions(
      [normal, burst, personal, unanswered],
      false,
      "u",
    );
    expect(groups.personal.map((h) => h.hostId)).toEqual(["p"]);
    expect(groups.sandboxes.map((h) => h.hostId)).toEqual(["n", "u"]);
    expect(groups.agentSandboxes.map((h) => h.hostId)).toEqual(["b"]);
  });

  it("flattens a picker to personal hosts first then the user's sandboxes, with a burst one last", () => {
    expect(
      pickableHostOptions([burst, normal, personal, unanswered], null).map(
        (h) => h.hostId,
      ),
    ).toEqual(["p", "n", "b"]);
  });
});

describe("sleeping sandbox picks", () => {
  function sandboxOption(input: {
    readonly state: NonNullable<HostListItem["sandboxState"]>;
    readonly frozen: boolean;
    readonly connectable: boolean;
    readonly kind: SandboxSummary["kind"];
  }): HostScopeOption {
    return hostScopeOptionFixture({
      hostId: "s",
      kind: "sandbox",
      connectable: input.connectable,
      sandbox: {
        state: input.state,
        registryState: input.state,
        frozen: input.frozen,
        summary: sandboxSummaryFixture({
          hostId: "s",
          state: input.state,
          frozen: input.frozen,
          kind: input.kind,
        }),
        ownerKind: "unknown",
        teamOwned: false,
      },
    });
  }
  const available = AVAILABLE_HOST_ROW_SURFACE_STATE;

  it("offers a suspended or stopped, not frozen sandbox to pin and bind although its route is down", () => {
    for (const state of ["suspended", "stopped"] as const) {
      const host = sandboxOption({
        state,
        frozen: false,
        connectable: false,
        kind: "agent",
      });
      expect(isHostOptionSelectable(host, "pin", available)).toBe(true);
      expect(isHostOptionSelectable(host, "bind", available)).toBe(true);
    }
  });

  it("never offers a frozen sandbox to pin or bind, even one that still dials, but still lets it be viewed", () => {
    const host = sandboxOption({
      state: "suspended",
      frozen: true,
      connectable: true,
      kind: "agent",
    });
    expect(isHostOptionSelectable(host, "pin", available)).toBe(false);
    expect(isHostOptionSelectable(host, "bind", available)).toBe(false);
    expect(isHostOptionSelectable(host, "view", available)).toBe(true);
  });

  it("still needs a route for a sandbox that is not asleep", () => {
    const host = sandboxOption({
      state: "awake",
      frozen: false,
      connectable: false,
      kind: "agent",
    });
    expect(isHostOptionSelectable(host, "pin", available)).toBe(false);
  });

  it("lists the Automations pod in no host list and offers it to no picker", () => {
    const pod = sandboxOption({
      state: "awake",
      frozen: false,
      connectable: true,
      kind: "automation",
    });
    expect(hostOptionPickerGroup(pod, false)).toBe("hidden");
    expect(hostOptionPickerGroup(pod, true)).toBe("hidden");
    expect(pickableHostOptions([pod], null)).toEqual([]);
  });

  it("hides the Automations pod from every picker and the host list", () => {
    for (const state of ["awake", "released"] as const) {
      const pod = sandboxOption({
        state,
        frozen: false,
        connectable: state === "awake",
        kind: "automation",
      });
      expect(hostOptionPickerGroup(pod, false)).toBe("hidden");
      expect(hostOptionPickerGroup(pod, true)).toBe("hidden");
      expect(groupHostOptions([pod], false, null).sandboxes).toEqual([]);
      expect(groupHostOptions([pod], true, null).sandboxes).toEqual([]);
    }
  });

  it("treats a released, not frozen pod as a sleeping pick and a frozen one as not", () => {
    const released = sandboxOption({
      state: "released",
      frozen: false,
      connectable: false,
      kind: "automation",
    });
    expect(isSleepingSandboxPick(released)).toBe(true);
    expect(isHostOptionSelectable(released, "pin", available)).toBe(true);
    expect(
      isSleepingSandboxPick(
        sandboxOption({
          state: "released",
          frozen: true,
          connectable: false,
          kind: "automation",
        }),
      ),
    ).toBe(false);
  });
});

describe("sandbox row words", () => {
  it("shows the lifecycle word and reports an unknown state directly", () => {
    expect(
      sandboxStateWord({
        state: "suspended",
        registryState: "suspended",
        frozen: true,
        summary: null,
        ownerKind: "unknown",
        teamOwned: false,
      }),
    ).toBe("Suspended");
    expect(
      sandboxStateWord({
        state: "stopped",
        registryState: "stopped",
        frozen: false,
        summary: null,
        ownerKind: "unknown",
        teamOwned: false,
      }),
    ).toBe("Stopped");
    expect(
      sandboxStateWord({
        state: null,
        registryState: null,
        frozen: false,
        summary: null,
        ownerKind: "unknown",
        teamOwned: false,
      }),
    ).toBe("Status unknown");
  });

  it("labels a sandbox row Sandbox ahead of its transport kind", () => {
    expect(
      hostOptionKindLabel(
        hostScopeOptionFixture({
          hostId: "n",
          isLocalMachine: false,
          kind: "sandbox",
          sandbox: {
            state: "awake",
            registryState: "awake",
            frozen: false,
            summary: null,
            ownerKind: "unknown",
            teamOwned: false,
          },
        }),
      ),
    ).toBe("Sandbox");
    expect(
      hostOptionKindLabel(
        hostScopeOptionFixture({
          hostId: "p",
          isLocalMachine: false,
          kind: null,
        }),
      ),
    ).toBe("Host");
  });
});
