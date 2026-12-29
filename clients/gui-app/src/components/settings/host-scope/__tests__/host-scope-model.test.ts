import { hostRowDemotion } from "../host-scope-status";
import { hostSwitcherChoices } from "../host-switcher-choices";
import * as versions from "@traycer-clients/shared/host-client/minimum-host-version";
import { describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  HostConnectivity,
  HostListItem,
} from "@traycer/protocol/host/host-status";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  buildHostScopeOptions,
  resolveScopedHost,
  transientClientEntry,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { composerComputerSubLine } from "@/components/settings/host-scope/host-option-model";
import {
  hostLeaseFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { dialableHostEndpoint } from "@/lib/host/transport-key";

/**
 * `connectable` is the model's answer to "can this row be administered", and
 * every downstream decision leans on it: the scope's status machine, whether a
 * transient client is built, and whether the Add-host dialog announces a
 * machine as ready to run agents.
 *
 * It therefore has to agree with the layer that actually opens the socket. The
 * repository's canonical rule lives in `dialableHostEndpoint` /
 * `hostTransportKey`, and the case that separates them is a directory entry
 * that still carries a `websocketUrl` while its status has gone
 * `unavailable` — a stale address left behind by a host that went away.
 */

function entry(overrides: Partial<HostDirectoryEntry>): HostDirectoryEntry {
  return {
    hostId: "host-a",
    label: "Host A",
    kind: "remote",
    websocketUrl: "wss://relay.example/host-a",
    version: "2.0.0",
    transportDialability: "dialable",
    ...overrides,
  };
}

function buildOne(input: {
  readonly entry: HostDirectoryEntry | null;
  readonly item: HostListItem | null;
  readonly localHostId: string | null;
}): HostScopeOption {
  const [option] = buildHostScopeOptions({
    leases: [],
    authorityAttached: false,
    directory: input.entry === null ? [] : [input.entry],
    registry: input.item === null ? [] : [input.item],
    localHostId: input.localHostId,
    activeHostId: null,
    localService: undefined,
    localPlatform: null,
    hasLiveSession: () => false,
    // The helper models one host at a time and none of these cases is about a
    // machine mid-install; the "setting up" row state has its own test.
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: null,
    sandboxListFailed: false,
    nowMs: 0,
  });
  return option;
}

function connectableFor(directoryEntry: HostDirectoryEntry): boolean {
  return buildOne({
    entry: directoryEntry,
    item: null,
    localHostId: null,
  }).connectable;
}

function registryItem(displayName: string | null): HostListItem {
  return {
    hostId: "host-a",
    displayName,
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
  };
}

it("lists this computer first and the others by name even when the last one serves", () => {
  const rows = buildHostScopeOptions({
    leases: [],
    authorityAttached: false,
    directory: [],
    registry: [
      { ...registryItem("Studio"), hostId: "serving" },
      { ...registryItem("Workstation"), hostId: "local" },
      { ...registryItem("Laptop"), hostId: "other" },
    ],
    localHostId: "local",
    activeHostId: "serving",
    localService: undefined,
    localPlatform: null,
    hasLiveSession: (hostId) => hostId === "serving",
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: null,
    sandboxListFailed: false,
    nowMs: 0,
  });
  expect(rows.map((row) => row.hostId)).toEqual(["local", "other", "serving"]);
});

describe("buildHostScopeOptions connectable", () => {
  it("marks an available entry with a URL connectable", () => {
    expect(connectableFor(entry({}))).toBe(true);
  });

  it("refuses an unavailable entry even when it still carries a URL", () => {
    // The regression: URL-only said yes here, so the scope reached `ready` and
    // mounted host-RPC panels against a machine nothing could dial. The client
    // builder does not re-check status, so nothing downstream would have
    // caught it.
    expect(
      connectableFor(entry({ transportDialability: "not-dialable" })),
    ).toBe(false);
  });

  it("refuses an entry with no URL", () => {
    expect(connectableFor(entry({ websocketUrl: null }))).toBe(false);
  });

  it("agrees with the canonical transport rule on every combination", () => {
    // Pinned to the real helper rather than restated: if dialability changes,
    // this fails instead of quietly letting the two definitions drift.
    for (const transportDialability of ["dialable", "not-dialable"] as const) {
      for (const websocketUrl of ["wss://relay.example/host-a", null]) {
        const candidate = entry({ transportDialability, websocketUrl });
        expect({
          transportDialability,
          websocketUrl,
          connectable: connectableFor(candidate),
        }).toEqual({
          transportDialability,
          websocketUrl,
          connectable: dialableHostEndpoint(candidate) !== null,
        });
      }
    }
  });

  it("keeps this machine's own host administrable", () => {
    // The relay never decides whether this machine's own host can be reached,
    // so a local host stays administrable whatever the cloud says about it.
    expect(
      buildOne({
        entry: entry({ hostId: "host-a", kind: "local" }),
        item: null,
        localHostId: "host-a",
      }).connectable,
    ).toBe(true);
  });
});

describe("buildHostScopeOptions connectable — the route, not the lease", () => {
  // `connectable` answers a ROUTE question and `health` answers a STATUS one.
  // A lease says what the authority concluded about a host; it never decides
  // whether this app has a route to it.
  it("takes connectable from the route alone, whatever the lease says", () => {
    const options = buildHostScopeOptions({
      directory: [entry({ hostId: "down" }), entry({ hostId: "healthy" })],
      registry: [],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      leases: [
        hostLeaseFixture("healthy", null),
        hostLeaseFixture("down", { reason: "offline" }),
      ],
      authorityAttached: true,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });
    const byId = new Map(options.map((option) => [option.hostId, option]));

    expect(byId.get("down")?.connectable).toBe(true);
    expect(byId.get("down")?.health.state).toBe("offline");
    expect(byId.get("healthy")?.connectable).toBe(true);
    expect(byId.get("healthy")?.health.state).toBe("online");
  });
});

describe("buildHostScopeOptions connectable — composed against real mapped entries", () => {
  // `entry()` above and `buildOne`'s hard-coded `hasLiveSession: () => false`
  // build synthetic literals with no `remoteStatus`. This composes the REAL
  // mapper output instead, so the route decision sees exactly the entry the
  // directory would hand it, and varies `hasLiveSession` to prove which cases
  // a ready session changes.
  function mappedItem(
    displayName: string,
    connectivity: HostConnectivity,
  ): HostListItem {
    return {
      hostId: "host-a",
      displayName,
      platform: "darwin-arm64",
      kind: "personal",
      publicKey: "pk-a",
      createdAt: "2026-01-01T00:00:00Z",
      updatePolicy: "manual",
      status: {
        connectivity,
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "2.0.0",
        lastSeenAt: "2026-01-01T00:00:00Z",
      },
    };
  }

  function buildMapped(
    item: HostListItem,
    hasLiveSession: boolean,
  ): HostScopeOption {
    const [option] = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [
        hostListItemToDirectoryEntry(item, "wss://relay.example.test/attach"),
      ],
      registry: [item],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => hasLiveSession,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });
    return option;
  }

  it.each([true, false])(
    "uses the directory version when only one source reports 1.x (directory old = %s)",
    (old) => {
      const current = mappedItem("Computer", "connectable");
      const older = {
        ...current,
        status: { ...current.status, appVersion: "1.5.5" },
      };
      const directory = hostListItemToDirectoryEntry(
        old ? older : current,
        "wss://relay.example.test/attach",
      );
      const option = buildOne({
        entry: directory,
        item: old ? current : older,
        localHostId: null,
      });
      expect(option.connectable).toBe(!old);
      expect(option.health.state === "update-required").toBe(old);
      expect(
        buildOne({ entry: null, item: older, localHostId: null }).health.state,
      ).toBe("update-required");
    },
  );

  it("checks the version once for both the route and the label", () => {
    const item = mappedItem("Computer", "connectable");
    const check = vi.spyOn(versions, "hostDirectoryEntryNeedsUpdate");
    try {
      expect(buildMapped(item, false).connectable).toBe(true);
      expect(check).toHaveBeenCalledTimes(1);
    } finally {
      check.mockRestore();
    }
  });

  it.each([
    ["connectable", "Update required", "needs-update"],
    ["offline", "Offline", null],
  ] as const)(
    "explains a %s 1.x computer in Settings, the picker and its info",
    (connectivity, label, demotion) => {
      const item = mappedItem("Old Mac", connectivity);
      const host = buildMapped(
        {
          ...item,
          status: { ...item.status, appVersion: "1.5.5-staging.345.gecc5e7f" },
        },
        false,
      );
      expect(host.connectable).toBe(false);
      const [choice] = hostSwitcherChoices(
        {
          hosts: [host],
          composer: null,
          action: null,
          intent: "bind",
          refusalByHostId: new Map(),
          inertExceptHostId: null,
          disabled: false,
        },
        null,
      ).rows;
      expect(choice.compactLabel).toBe(label);
      expect(choice.info?.host.health.label).toBe(label);
      expect(choice.detail ?? "").not.toContain("Unavailable");
      expect(
        hostRowDemotion({ host, readRefused: true, outdated: false }),
      ).toBe(demotion);
    },
  );

  it("is connectable for a host the cloud reports connectable, with or without a session", () => {
    const connectable = mappedItem("Desktop", "connectable");
    expect(buildMapped(connectable, false).connectable).toBe(true);
    expect(buildMapped(connectable, true).connectable).toBe(true);
  });

  it("is NOT connectable for a host the cloud reports OFFLINE, and reads Offline", () => {
    const option = buildMapped(mappedItem("Laptop", "offline"), false);
    expect(option.connectable).toBe(false);
    expect(option.health.state).toBe("offline");
  });

  it("keeps a host the cloud could not read dialable, and reads it as Status unknown", () => {
    // A blind liveness read is not a refusal: the transport tries, and the
    // row claims nothing about the machine. The retired `local-only` wire
    // value is the same absence of an answer and reads identically.
    for (const connectivity of ["unknown", "local-only"] as const) {
      const option = buildMapped(mappedItem("Blind", connectivity), false);
      expect({
        connectivity,
        connectable: option.connectable,
        state: option.health.state,
        label: option.health.label,
      }).toEqual({
        connectivity,
        connectable: true,
        state: "unknown",
        label: "Status unknown",
      });
    }
  });
});

describe("resolveScopedHost", () => {
  const PINNED = hostScopeOptionFixture({ hostId: "host-pinned" });
  const ACTIVE = hostScopeOptionFixture({ hostId: "host-active" });

  function resolve(input: {
    readonly hosts: readonly HostScopeOption[];
    readonly scopedHostId: string | null;
    readonly listsResolved: boolean;
    readonly listsFailed: boolean;
  }): {
    readonly hostId: string | null;
    readonly vanishedHostId: string | null;
  } {
    const result = resolveScopedHost({
      hosts: input.hosts,
      scopedHostId: input.scopedHostId,
      activeHostId: ACTIVE.hostId,
      listsResolved: input.listsResolved,
      listsFailed: input.listsFailed,
      defaultsToFirstHost: true,
    });
    return {
      hostId: result.host?.hostId ?? null,
      vanishedHostId: result.vanishedHostId,
    };
  }

  it("withholds the vanished verdict when a host list failed", () => {
    // The fix-induced regression. Counting a rejection as "settled" is right
    // for leaving `connecting`, but wrong as evidence of ABSENCE: a directory
    // failure hides every directory-only host, so the pinned host is missing
    // from the union for a reason that has nothing to do with it. Claiming
    // `vanished` here tells someone their machine is no longer registered on
    // the strength of a request that never came back.
    expect(
      resolve({
        hosts: [ACTIVE],
        scopedHostId: PINNED.hostId,
        listsResolved: true,
        listsFailed: true,
      }),
    ).toEqual({ hostId: null, vanishedHostId: null });
  });

  it("still names a host that genuinely left a healthy list", () => {
    // The counterweight: suppressing the verdict on failure must not suppress
    // it when both lists answered cleanly, or deregistering a host would go
    // unreported and the surface would sit blank.
    expect(
      resolve({
        hosts: [ACTIVE],
        scopedHostId: PINNED.hostId,
        listsResolved: true,
        listsFailed: false,
      }),
    ).toEqual({ hostId: null, vanishedHostId: PINNED.hostId });
  });

  it("says nothing at all while the lists are still in flight", () => {
    expect(
      resolve({
        hosts: [],
        scopedHostId: PINNED.hostId,
        listsResolved: false,
        listsFailed: false,
      }),
    ).toEqual({ hostId: null, vanishedHostId: null });
  });

  it("leaves a failed pick unresolved even when a computer serves the app", () => {
    // Falling back could direct a destructive action to a computer the user never chose.
    for (const listsFailed of [true, false]) {
      expect(
        resolve({
          hosts: [ACTIVE],
          scopedHostId: PINNED.hostId,
          listsResolved: true,
          listsFailed,
        }).hostId,
      ).toBeNull();
    }
  });

  it("follows the serving computer when nothing is pinned", () => {
    expect(
      resolve({
        hosts: [ACTIVE, PINNED],
        scopedHostId: null,
        listsResolved: true,
        listsFailed: false,
      }),
    ).toEqual({ hostId: ACTIVE.hostId, vanishedHostId: null });
  });

  describe("when nothing is pinned and the serving computer is missing from the list", () => {
    const OTHER = hostScopeOptionFixture({ hostId: "host-other" });

    function following(input: {
      readonly activeHostId: string | null;
      readonly listsResolved: boolean;
      readonly listsFailed: boolean;
      readonly defaultsToFirstHost: boolean;
    }): string | null {
      return (
        resolveScopedHost({ hosts: [OTHER], scopedHostId: null, ...input }).host
          ?.hostId ?? null
      );
    }

    it.each([
      { lists: "still loading", listsResolved: false, listsFailed: false },
      { lists: "failed", listsResolved: true, listsFailed: true },
    ])(
      "stands no other computer in for it while the lists are $lists",
      ({ listsResolved, listsFailed }) => {
        for (const defaultsToFirstHost of [true, false]) {
          expect(
            following({
              activeHostId: ACTIVE.hostId,
              listsResolved,
              listsFailed,
              defaultsToFirstHost,
            }),
          ).toBeNull();
        }
      },
    );

    it.each([ACTIVE.hostId, null])(
      "reads the window's own host (active %s) as no host once settled lists leave it out",
      (activeHostId) => {
        expect(
          following({
            activeHostId,
            listsResolved: true,
            listsFailed: false,
            defaultsToFirstHost: false,
          }),
        ).toBeNull();
      },
    );

    it("lets a surface with its own host picker default to the first computer once settled lists leave it out", () => {
      expect(
        following({
          activeHostId: ACTIVE.hostId,
          listsResolved: true,
          listsFailed: false,
          defaultsToFirstHost: true,
        }),
      ).toBe(OTHER.hostId);
    });
  });
});

describe("transientClientEntry", () => {
  it("withholds the entry for a non-connectable host, URL or not", () => {
    // Panels read `scope.client` before their gate renders, so withholding an
    // unavailable row here prevents them mounting a client for a target the
    // scope has already ruled not administrable.
    const host = hostScopeOptionFixture({
      hostId: "host-a",
      connectable: false,
      entry: entry({ transportDialability: "not-dialable" }),
    });
    expect(transientClientEntry(host, false)).toBeNull();
  });

  it("hands out the entry for a connectable non-followed host", () => {
    const directoryEntry = entry({});
    const host = hostScopeOptionFixture({
      hostId: "host-a",
      connectable: true,
      entry: directoryEntry,
    });
    expect(transientClientEntry(host, false)).toBe(directoryEntry);
  });

  it("builds nothing while following — the ambient client already exists", () => {
    const host = hostScopeOptionFixture({
      hostId: "host-a",
      connectable: true,
      entry: entry({}),
    });
    expect(transientClientEntry(host, true)).toBeNull();
  });

  it("builds nothing for no host at all", () => {
    expect(transientClientEntry(null, false)).toBeNull();
  });
});

describe("buildHostScopeOptions name resolution", () => {
  it("prefers the registry name for THIS MACHINE too, with no local exception", () => {
    // The local-machine special case is gone, and this pins its absence.
    //
    // It existed because a rename wrote a local file the registry never learned
    // about — the registry name went stale for good, so the fresher directory
    // label was the only honest answer for this computer. The heartbeat now
    // publishes the host's `effectiveName` and authn writes it to
    // `displayName`, so the registry is kept fresh for every host and the two
    // sources agree. Re-adding the exception would reintroduce a way for them
    // not to, and this list is the UNREACHABLE-host answer: a reachable host is
    // named by `host.identity.get` at the panel, one layer up.
    expect(
      buildOne({
        entry: entry({ hostId: "host-a", kind: "local", label: "Old Label" }),
        item: registryItem("Registry Name"),
        localHostId: "host-a",
      }).name,
    ).toBe("Registry Name");
  });

  it("still prefers the registry name for a host that is not this machine", () => {
    expect(
      buildOne({
        entry: entry({ hostId: "host-a", label: "directory-label" }),
        item: registryItem("Deliberate Name"),
        localHostId: null,
      }).name,
    ).toBe("Deliberate Name");
  });

  it("falls back to the directory label when the registry has no name", () => {
    // The rung below: a directory-only host, or a registry row whose
    // `displayName` is empty, must still render something a person recognizes.
    expect(
      buildOne({
        entry: entry({ hostId: "host-a", label: "directory-label" }),
        item: registryItem(null),
        localHostId: "host-a",
      }).name,
    ).toBe("directory-label");
  });

  it("falls back to the registry name for a local host that is down", () => {
    // While the local host is stopped the directory carries the registry
    // twin's label, so the local branch resolves to the registry name rather
    // than to nothing.
    expect(
      buildOne({
        entry: entry({ hostId: "host-a", kind: "local", label: "" }),
        item: registryItem("Registry Name"),
        localHostId: "host-a",
      }).name,
    ).toBe("Registry Name");
  });
});

describe("buildHostScopeOptions settingUp", () => {
  // M5's host-scope narration. The mutation lane belongs to the LOCAL host
  // controller, so it says nothing about any other machine — a fleet-wide
  // "setting up" would tell a user their colleague's laptop was mid-install.
  // Derived here rather than read per row: a runner-host read inside the row
  // component sits below the boundary every picker suite mocks.
  it("marks only THIS machine's row while the local mutation lane is busy", () => {
    const options = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [
        entry({ hostId: "local-host", kind: "local" }),
        entry({ hostId: "remote-host", kind: "remote" }),
      ],
      registry: [],
      localHostId: "local-host",
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: true,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });

    const local = options.find((o) => o.hostId === "local-host");
    const remote = options.find((o) => o.hostId === "remote-host");
    expect(local?.settingUp).toBe(true);
    expect(remote?.settingUp).toBe(false);
  });

  it("keeps the local 1.x host setting up until its replacement finishes", () => {
    const [host] = buildHostScopeOptions({
      leases: [{ hostId: "host-a", status: "connecting", dead: null }],
      authorityAttached: true,
      directory: [entry({ kind: "local", version: "1.5.4" })],
      registry: [registryItem("Local")],
      localHostId: "host-a",
      activeHostId: "host-a",
      localService: {
        state: "running",
        version: "1.5.4",
        listenUrl: null,
        pid: null,
      },
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: true,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });
    expect(host.health.state).toBe("online");
    expect(
      hostRowDemotion({ host, readRefused: false, outdated: false }),
    ).toBeNull();
    expect(composerComputerSubLine(host, false)).toContain("Setting up");
  });

  it("marks nothing when the lane is idle", () => {
    const options = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [entry({ hostId: "local-host", kind: "local" })],
      registry: [],
      localHostId: "local-host",
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });

    expect(options[0]?.settingUp).toBe(false);
  });
});

describe("buildHostScopeOptions health — leases are looked up PER HOST", () => {
  /**
   * The pin, at the layer that does the lookup.
   *
   * A sealed probe degraded `useHostLease`'s `find(hostId)` to `leases[0]`
   * and SURVIVED, because every suite seeded exactly one lease — so a
   * wrong-host answer and a right one produced identical output. The builder
   * does the same lookup for every row, so it inherits the same blind spot
   * unless a test arranges two hosts whose verdicts DIFFER.
   *
   * Both directions are asserted. Checking only the first row would pass under
   * `leases[0]`; checking only the second would pass under `leases[1]`.
   */
  it("gives each row its own lease, not the first one in the array", () => {
    const options = buildHostScopeOptions({
      leases: [
        hostLeaseFixture("host-b", { reason: "offline" }),
        hostLeaseFixture("host-a", null),
      ],
      authorityAttached: true,
      directory: [
        entry({ hostId: "host-a", label: "Host A" }),
        entry({ hostId: "host-b", label: "Host B" }),
      ],
      registry: [],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });

    const a = options.find((o) => o.hostId === "host-a");
    const b = options.find((o) => o.hostId === "host-b");
    expect(a?.health.state).toBe("online");
    expect(b?.health.state).toBe("offline");
    // The words a person reads, not just the internal states.
    expect(a?.health.label).toBe("Online");
    expect(b?.health.label).toBe("Offline");
  });

  /**
   * The fail-closed guard, at the builder rather than at the derivation.
   *
   * Before the authority attaches, EVERY host has no lease. If that read as
   * evidence, opening Settings during bootstrap would show an account's whole
   * fleet as dead — including in the picker a person would use to fix it.
   */
  it("does not manufacture a verdict for any row while the authority is unattached", () => {
    const options = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [
        entry({ hostId: "host-a", label: "Host A" }),
        entry({ hostId: "host-b", label: "Host B" }),
      ],
      registry: [],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });

    for (const option of options) {
      expect(option.health.state).not.toBe("offline");
      expect(option.health.state).not.toBe("removed");
    }
  });
});

describe("buildHostScopeOptions the computer's OS in the composer sub-line", () => {
  function composerSubLines(input: {
    readonly localPlatform: string | null;
    readonly registryPlatform: string | null;
  }): { readonly local: string; readonly other: string } {
    const options = buildHostScopeOptions({
      leases: [
        hostLeaseFixture("windows-host", null),
        hostLeaseFixture("linux-host", null),
      ],
      authorityAttached: true,
      directory: [
        entry({
          hostId: "windows-host",
          kind: "local",
          label: "windows-test-machine",
        }),
        entry({ hostId: "linux-host", label: "build-box" }),
      ],
      registry: [
        {
          ...registryItem("build-box"),
          hostId: "linux-host",
          platform: "linux-x64",
        },
        {
          ...registryItem("windows-test-machine"),
          hostId: "windows-host",
          platform: input.registryPlatform,
        },
      ],
      localHostId: "windows-host",
      activeHostId: null,
      localService: undefined,
      localPlatform: input.localPlatform,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });
    const line = (hostId: string): string => {
      const option = options.find((candidate) => candidate.hostId === hostId);
      if (option === undefined) throw new Error(`no row for ${hostId}`);
      return composerComputerSubLine(option, true);
    };
    return { local: line("windows-host"), other: line("linux-host") };
  }

  it("names this machine's OS from the desktop when the registry row has none", () => {
    expect(
      composerSubLines({ localPlatform: "win32", registryPlatform: null })
        .local,
    ).toBe("Windows · Active");
  });

  it("names another computer's OS from its registry row", () => {
    expect(
      composerSubLines({ localPlatform: "win32", registryPlatform: null })
        .other,
    ).toBe("Linux · Active");
  });
});
