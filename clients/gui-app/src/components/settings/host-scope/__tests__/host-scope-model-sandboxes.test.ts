import { describe, expect, it } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  sandboxPickerLine,
  hostForNewWork,
  groupHostOptions,
  hostOptionCanActivate,
  hostOptionKindLabel,
  hostOptionPickerGroup,
  hostOptionStatusWord,
  isHostOptionSelectable,
  isSleepingSandboxPick,
  pickableHostOptions,
  sandboxStateWord,
} from "@/components/settings/host-scope/host-option-model";
import { restingTargetFor } from "@/hooks/sandboxes/use-task-sandbox-placement";
import {
  hostLeaseFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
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
    nowMs: 0,
  });
  return new Map(options.map((option) => [option.hostId, option]));
}

describe("buildHostScopeOptions sandbox facts", () => {
  it("leaves a personal host with no sandbox facts", () => {
    const option = build({ registry: [item({})], sandboxes: [] }).get("host-a");
    expect(option?.kind).toBe("personal");
    expect(option?.sandbox).toBeNull();
  });

  it("takes a sandbox's lifecycle from the registry row and its summary from the control plane's row for the same host", () => {
    const summary = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: "sbx-host",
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
      frozen: true,
      summary,
      ownerKind: "unknown",
      teamOwned: false,
    });
    // The join is by host id: another sandbox does not inherit this summary.
    expect(options.get("other-host")?.sandbox?.summary).toBeNull();
  });

  it("names a legacy team sandbox's team from its environment, so it is not read as Personal", () => {
    const summary = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: "sbx-host",
      burst: true,
      idleMinutes: 30,
      environmentId: "env-team",
      createdBy: { userId: "u-1", displayName: "Ada" },
    });
    const row = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [],
      registry: [
        item({ hostId: "sbx-host", kind: "sandbox", sandboxState: "awake" }),
      ],
      environments: [
        {
          environmentId: "env-team",
          ownerKind: "organization",
          ownerId: "team-a",
          label: "Acme",
          roomId: "room-a",
        },
      ],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: [summary],
      nowMs: 0,
    }).find((option) => option.hostId === "sbx-host");
    if (row === undefined) throw new Error("the sandbox's row was not built");

    const line = sandboxPickerLine(row, false) ?? "";
    expect(line).toContain("Acme");
    expect(line).not.toContain("Personal");
    expect(row.sandbox?.teamOwned).toBe(true);
    expect(hostOptionCanActivate(row)).toBe(false);
  });

  it.each([
    ["no frozen flag", {}],
    ["a stale false frozen flag", { sandboxFrozen: false }],
  ] as const)(
    "blocks new work on an awake registry row with %s when the control plane's summary says frozen",
    (_name, flag) => {
      const row = build({
        registry: [
          item({
            hostId: "sbx-host",
            kind: "sandbox",
            sandboxState: "awake",
            ...flag,
          }),
        ],
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_1",
            hostId: "sbx-host",
            frozen: true,
          }),
        ],
      }).get("sbx-host");
      if (row === undefined) throw new Error("the sandbox's row was not built");

      expect(row.sandbox?.frozen).toBe(true);
      expect(
        isHostOptionSelectable(row, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE),
      ).toBe(false);
      expect(hostForNewWork([row], "sbx-host")).toBeNull();
      expect(hostOptionCanActivate(row)).toBe(false);
    },
  );

  it.each([
    ["stopping", "stopped"],
    ["suspending", "suspended"],
    ["destroying", "destroyed"],
  ] as const)(
    "reads the control plane's %s while the registry already reads its destination %s",
    (inFlight, destination) => {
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
            sandboxState: destination,
          }),
        ],
        sandboxes: [summary],
      }).get("sbx-host");
      expect(option?.sandbox?.state).toBe(inFlight);
    },
  );

  it("keeps the registry's state when the control plane's row is not on its way there", () => {
    // A stale summary from before a wake: the registry's newer word stands.
    const summary = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: "sbx-host",
      state: "stopping",
    });
    const option = build({
      registry: [
        item({ hostId: "sbx-host", kind: "sandbox", sandboxState: "awake" }),
      ],
      sandboxes: [summary],
    }).get("sbx-host");
    expect(option?.sandbox?.state).toBe("awake");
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
      frozen: false,
      summary: sandboxSummaryFixture({ hostId: "n", burst: false }),
      ownerKind: "user",
      teamOwned: false,
    },
  });
  const burst = hostScopeOptionFixture({
    hostId: "b",
    kind: "sandbox",
    sandbox: {
      state: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId: "b", burst: true }),
      ownerKind: "user",
      teamOwned: false,
    },
  });
  const unanswered = hostScopeOptionFixture({
    hostId: "u",
    kind: "sandbox",
    sandbox: {
      state: "awake",
      frozen: false,
      summary: null,
      ownerKind: "user",
      teamOwned: false,
    },
  });

  it("puts each row in the group the host list and the pickers agree on", () => {
    expect(hostOptionPickerGroup(personal, false, null)).toBe("personal");
    expect(hostOptionPickerGroup(normal, false, null)).toBe("sandbox");
    expect(hostOptionPickerGroup(burst, true, null)).toBe("agent-sandbox");
    expect(hostOptionPickerGroup(burst, false, null)).toBe("sandbox");
    expect(hostOptionPickerGroup(unanswered, false, null)).toBe("hidden");
    expect(hostOptionPickerGroup(unanswered, true, null)).toBe("sandbox");
  });

  it("offers Activate for enrolled personal hosts with agent support", () => {
    const pod = hostScopeOptionFixture({
      hostId: "a",
      kind: "sandbox",
      sandbox: {
        state: "awake",
        frozen: false,
        summary: sandboxSummaryFixture({ hostId: "a", kind: "automation" }),
        ownerKind: "user",
        teamOwned: false,
      },
    });
    expect(hostOptionCanActivate(personal)).toBe(true);
    expect(hostOptionCanActivate(normal)).toBe(true);
    expect(hostOptionCanActivate(pod)).toBe(false);
    expect(hostOptionCanActivate(burst)).toBe(true);
    expect(hostOptionCanActivate(unanswered)).toBe(false);
  });

  it.each([
    ["a team's sandbox", true, "unknown"],
    [
      "a legacy team-owned row whose owner the directory does not name",
      false,
      "team",
    ],
    [
      "a row whose owner no registry row or environment proves",
      false,
      "unknown",
    ],
  ] as const)(
    "never offers Activate or a wake for %s",
    (_name, teamOwned, ownerKind) => {
      const row = hostScopeOptionFixture({
        hostId: "t",
        kind: "sandbox",
        sandbox: {
          state: "suspended",
          frozen: false,
          summary: sandboxSummaryFixture({ hostId: "t", state: "suspended" }),
          ownerKind,
          teamOwned,
        },
      });
      expect(hostOptionCanActivate(row)).toBe(false);
      expect(restingTargetFor(row)).toBeNull();
    },
  );

  it.each([
    ["awake", "stopped", true],
    ["failed", "failed", false],
  ] as const)(
    "words a burst picker row with merged status %s and summary %s: the idle suspension only while it runs",
    (state, summaryState, suspends) => {
      const row = hostScopeOptionFixture({
        hostId: "b",
        kind: "sandbox",
        sandbox: {
          state,
          frozen: false,
          summary: sandboxSummaryFixture({
            hostId: "b",
            burst: true,
            idleMinutes: 30,
            state: summaryState,
          }),
          ownerKind: "user",
          teamOwned: false,
        },
      });
      const line = sandboxPickerLine(row, false) ?? "";

      expect(line).toContain("$0.12 an hour while awake");
      expect(line.includes("Suspends after 30 idle min")).toBe(suspends);
      expect(line).not.toContain("destroys itself");
    },
  );

  it("keeps the list's own order inside each group and drops an unconfirmed row", () => {
    const groups = groupHostOptions(
      [normal, burst, personal, unanswered],
      false,
      null,
    );
    expect(groups.personal.map((h) => h.hostId)).toEqual(["p"]);
    expect(groups.sandboxes.map((h) => h.hostId)).toEqual(["n", "b"]);
    expect(groups.agentSandboxes).toEqual([]);
  });

  it("flattens a picker to personal hosts first and the user's sandboxes after, a burst one included", () => {
    expect(
      pickableHostOptions([normal, burst, personal, unanswered]).map(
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
        frozen: input.frozen,
        summary: sandboxSummaryFixture({
          hostId: "s",
          state: input.state,
          frozen: input.frozen,
          kind: input.kind,
        }),
        ownerKind: "user",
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
    expect(hostOptionPickerGroup(pod, false, null)).toBe("hidden");
    expect(hostOptionPickerGroup(pod, true, null)).toBe("hidden");
    expect(pickableHostOptions([pod])).toEqual([]);
  });

  it("hides the Automations pod from every picker and the host list, and never activates it", () => {
    for (const state of ["awake", "released"] as const) {
      const pod = sandboxOption({
        state,
        frozen: false,
        connectable: state === "awake",
        kind: "automation",
      });
      expect(hostOptionPickerGroup(pod, false, null)).toBe("hidden");
      expect(hostOptionPickerGroup(pod, false, { userId: "u" })).toBe("hidden");
      expect(hostOptionPickerGroup(pod, true, null)).toBe("hidden");
      expect(hostOptionCanActivate(pod)).toBe(false);
      expect(groupHostOptions([pod], false, null).sandboxes).toEqual([]);
      expect(groupHostOptions([pod], true, null).sandboxes).toEqual([]);
    }
  });

  it("lets a composer viewer see a confirmed burst sandbox but never an unanswered one", () => {
    const burstRow = hostScopeOptionFixture({
      hostId: "b",
      kind: "sandbox",
      sandbox: {
        state: "awake",
        frozen: false,
        summary: sandboxSummaryFixture({ hostId: "b", burst: true }),
        ownerKind: "user",
        teamOwned: false,
      },
    });
    const unansweredRow = hostScopeOptionFixture({
      hostId: "u",
      kind: "sandbox",
      sandbox: {
        state: "awake",
        frozen: false,
        summary: null,
        ownerKind: "user",
        teamOwned: false,
      },
    });
    const viewer = { userId: "u" };
    expect(hostOptionPickerGroup(burstRow, false, viewer)).toBe("sandbox");
    expect(hostOptionPickerGroup(unansweredRow, false, viewer)).toBe("hidden");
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
        frozen: true,
        summary: null,
        ownerKind: "user",
        teamOwned: false,
      }),
    ).toBe("Suspended");
    expect(
      sandboxStateWord({
        state: "stopped",
        frozen: false,
        summary: null,
        ownerKind: "user",
        teamOwned: false,
      }),
    ).toBe("Stopped");
    expect(
      sandboxStateWord({
        state: null,
        frozen: false,
        summary: null,
        ownerKind: "user",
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
            frozen: false,
            summary: null,
            ownerKind: "user",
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

describe("buildHostScopeOptions against the viewer's fleet membership", () => {
  // Render and dispatch (`readHostRows`) both build rows through this model.
  const ASLEEP = item({
    hostId: "sbx-asleep",
    kind: "sandbox",
    sandboxState: "suspended",
    owner: { kind: "user", id: "viewer" },
  });
  const rows = [item({ hostId: "host-a" }), item({ hostId: "host-b" }), ASLEEP];

  function fleet(
    fleetMembership: { complete: boolean; accountId: string },
    accountId: string,
  ): ReadonlyMap<string, HostScopeOption> {
    return new Map(
      buildHostScopeOptions({
        leases: [hostLeaseFixture("host-a", null)],
        authorityAttached: true,
        fleetMembership: {
          ...fleetMembership,
          hostIds: ["host-a", "sbx-asleep"],
        },
        accountId,
        directory: rows.map((row) =>
          hostListItemToDirectoryEntry(row, "wss://relay.example.test"),
        ),
        registry: rows,
        localHostId: null,
        activeHostId: null,
        localService: undefined,
        localPlatform: null,
        hasLiveSession: () => false,
        localHostSettingUp: false,
        localHostTerminalRunNote: null,
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_asleep",
            hostId: "sbx-asleep",
            state: "suspended",
          }),
        ],
        nowMs: 0,
      }).map((option) => [option.hostId, option]),
    );
  }
  const newWork = (
    options: ReadonlyMap<string, HostScopeOption>,
    hostId: string,
  ): HostScopeOption | null => hostForNewWork([...options.values()], hostId);

  it("keeps a host outside the complete fleet visible to Settings but never a target for new work", () => {
    const options = fleet({ complete: true, accountId: "viewer" }, "viewer");

    expect(options.has("host-b")).toBe(true);
    expect(newWork(options, "host-b")).toBeNull();
    expect(newWork(options, "host-a")).not.toBeNull();
  });

  it("keeps a sleeping enrolled personal sandbox a target, though it holds no lease", () => {
    const options = fleet({ complete: true, accountId: "viewer" }, "viewer");

    expect(newWork(options, "sbx-asleep")).not.toBeNull();
  });

  it.each([
    [
      "incomplete membership",
      { complete: false, accountId: "viewer" },
      "viewer",
    ],
    [
      "another account's membership",
      { complete: true, accountId: "other" },
      "viewer",
    ],
  ] as const)(
    "keeps every cached host eligible under %s",
    (_name, membership, account) => {
      const options = fleet(membership, account);

      expect(newWork(options, "host-b")).not.toBeNull();
    },
  );
});
