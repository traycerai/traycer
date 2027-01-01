import { describe, expect, it } from "vitest";
import {
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
  type HostKind,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  hostOptionKindLabel,
  hostOptionPickerGroup,
  type HostPickerGroup,
  hostOptionStatusWord,
  hostOptionUpdateBadge,
  isHostOptionSelectable,
  sandboxWordYieldsToHealth,
} from "@/components/settings/host-scope/host-option-model";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import {
  buildAutomationHostScopeOptionFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import {
  UNKNOWN_FLEET_UPDATE_VIEW,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";

// Route availability affects selection. The status word follows health,
// so a registry-only host can be reported reachable without a usable route.

function option(overrides: {
  readonly state?: HostHealthState;
  readonly settingUp?: boolean;
  readonly connectable?: boolean;
}) {
  return hostScopeOptionFixture({
    hostId: "host-a",
    settingUp: overrides.settingUp ?? false,
    terminalRunNote: null,
    connectable: overrides.connectable ?? true,
    health: {
      state: overrides.state ?? "online",
      label: "irrelevant to the word",
      detail: null,
      tone: "idle",
    },
  });
}

describe("hostOptionStatusWord — the row speaks the health vocabulary", () => {
  it.each([
    ["restarting", "restarting"],
    ["offline", "offline"],
    ["update-required", "update required"],
    ["removed", "removed"],
    ["stopped", "stopped"],
    ["not-installed", "not installed"],
  ] as const)("says %s → %s", (state, word) => {
    expect(
      hostOptionStatusWord(option({ state }), AVAILABLE_HOST_ROW_SURFACE_STATE),
    ).toBe(word);
  });

  /**
   * Silence is a decision here, not a gap, and each of the four has its own
   * reason — which is why they are asserted rather than left to the absence of
   * a test.
   */
  it.each([
    // Nothing to add: the dot carries it.
    ["online"],
    // Pickable and will dial. The muted dot already withholds the liveness
    // claim; a word would turn a nuance into a warning.
    ["reported-reachable"],
    // A blind cloud read is not something a person acts on from a picker.
    ["unknown"],
    // A WINDOW-scope fact the global narrator owns — repeating it on every
    // row is the layered-narration class this epic deletes.
    ["viewer-offline"],
  ] as const)("stays silent for %s", (state) => {
    expect(
      hostOptionStatusWord(option({ state }), AVAILABLE_HOST_ROW_SURFACE_STATE),
    ).toBeNull();
  });

  /**
   * M5. A machine mid-install is not "offline" in any sense a
   * person can act on, and `settingUp` is a MUTATION-LANE fact rather than a
   * status one — which is why it sits outside the table instead of in it.
   */
  it("lets setting up outrank every health state", () => {
    expect(
      hostOptionStatusWord(
        option({ state: "offline", settingUp: true }),
        AVAILABLE_HOST_ROW_SURFACE_STATE,
      ),
    ).toBe("setting up");
    expect(
      hostOptionStatusWord(
        option({ state: "online", settingUp: true }),
        AVAILABLE_HOST_ROW_SURFACE_STATE,
      ),
    ).toBe("setting up");
  });

  it("no longer contradicts its own health line on an undialable reported-reachable host", () => {
    const host = option({ state: "reported-reachable", connectable: false });

    expect(
      hostOptionStatusWord(host, AVAILABLE_HOST_ROW_SURFACE_STATE),
    ).toBeNull();
    // The refusal is carried by legality, not by a word.
    expect(
      isHostOptionSelectable(host, "bind", AVAILABLE_HOST_ROW_SURFACE_STATE),
    ).toBe(false);
    expect(
      isHostOptionSelectable(host, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE),
    ).toBe(false);
    // ...and viewing it is still legal: that is how you get back to it.
    expect(
      isHostOptionSelectable(host, "view", AVAILABLE_HOST_ROW_SURFACE_STATE),
    ).toBe(true);
  });

  it("keeps the word fixed to health while the route varies underneath it", () => {
    for (const connectable of [true, false]) {
      expect(
        hostOptionStatusWord(
          option({ state: "offline", connectable }),
          AVAILABLE_HOST_ROW_SURFACE_STATE,
        ),
      ).toBe("offline");
      expect(
        hostOptionStatusWord(
          option({ state: "online", connectable }),
          AVAILABLE_HOST_ROW_SURFACE_STATE,
        ),
      ).toBeNull();
    }
  });
});

describe("hostOptionKindLabel", () => {
  it("uses the protocol word for a registered Personal computer", () => {
    expect(
      hostOptionKindLabel(
        hostScopeOptionFixture({
          hostId: "host-a",
          isLocalMachine: true,
          kind: "personal",
        }),
      ),
    ).toBe("Computer");
  });

  it("falls back to Host when no directory entry says otherwise", () => {
    expect(
      hostOptionKindLabel(
        hostScopeOptionFixture({
          hostId: "host-a",
          isLocalMachine: false,
          kind: null,
          entry: null,
        }),
      ),
    ).toBe("Host");
  });
});

// The selector row's update badge, decorated from `FleetUpdateView` alone.
// The `unknown`-with-`lastKnownKind` case is named directly:
// a pre-`@1.3` peer (`unknown`, no
// retained phase) must render NOTHING — the noise case a blank badge exists
// to avoid claiming.
describe("hostOptionUpdateBadge", () => {
  function viewOf(overrides: Partial<FleetUpdateView>): FleetUpdateView {
    return { ...UNKNOWN_FLEET_UPDATE_VIEW, ...overrides };
  }

  // viewOf defaults to qualified, which can show a retained badge even for
  // a specific phase. Live fixtures must explicitly set qualified to false.
  it("a LIVE updating phase reads 'updating'", () => {
    expect(
      hostOptionUpdateBadge(viewOf({ kind: "downloading", qualified: false })),
    ).toBe("updating");
  });

  it("a retained (last-known) updating phase reads 'last seen updating'", () => {
    expect(
      hostOptionUpdateBadge(
        viewOf({ kind: "unknown", lastKnownKind: "downloading" }),
      ),
    ).toBe("last seen updating");
  });

  it("a retained failed attempt reads 'last seen update failed'", () => {
    expect(
      hostOptionUpdateBadge(
        viewOf({ kind: "unknown", lastKnownKind: "failed" }),
      ),
    ).toBe("last seen update failed");
  });

  it("a LIVE failed attempt reads 'update failed' (no 'last seen' prefix — it is current)", () => {
    expect(
      hostOptionUpdateBadge(viewOf({ kind: "failed", qualified: false })),
    ).toBe("update failed");
  });

  // A stale reading can still carry a specific phase.
  it("a QUALIFIED (stale-but-not-decayed) downloading view reads 'last seen updating', never the present-tense word", () => {
    expect(
      hostOptionUpdateBadge(viewOf({ kind: "downloading", qualified: true })),
    ).toBe("last seen updating");
  });

  it("A BARE unknown with NO retained phase renders NULL — the pre-@1.3-peer noise case", () => {
    expect(
      hostOptionUpdateBadge(viewOf({ kind: "unknown", lastKnownKind: null })),
    ).toBeNull();
  });

  it("a retained terminal 'complete' or 'idle' phase also renders null — nothing worth badging about the past", () => {
    expect(
      hostOptionUpdateBadge(
        viewOf({ kind: "unknown", lastKnownKind: "complete" }),
      ),
    ).toBeNull();
    expect(
      hostOptionUpdateBadge(viewOf({ kind: "unknown", lastKnownKind: "idle" })),
    ).toBeNull();
  });

  it("an idle (up-to-date) host renders no badge at all", () => {
    expect(hostOptionUpdateBadge(viewOf({ kind: "idle" }))).toBeNull();
  });

  // The coarse `kind: "updating"` view — the legacy update path's own signal,
  // which names no finer phase. It collapses into the same "updating" /
  // "last seen updating" vocabulary as every other mid-update phase.
  it("a LIVE 'updating' view reads 'updating'", () => {
    expect(
      hostOptionUpdateBadge(viewOf({ kind: "updating", qualified: false })),
    ).toBe("updating");
  });

  it("a retained (last-known) 'updating' phase reads 'last seen updating'", () => {
    expect(
      hostOptionUpdateBadge(
        viewOf({ kind: "unknown", lastKnownKind: "updating" }),
      ),
    ).toBe("last seen updating");
  });
});

describe("hostOptionStatusWord - a sandbox's lifecycle word against its health", () => {
  function sandboxOption(input: {
    readonly state: "awake" | "suspended";
    readonly frozen: boolean;
    readonly health: HostHealthState;
  }) {
    return hostScopeOptionFixture({
      hostId: "sbx-a",
      kind: "sandbox",
      health: {
        state: input.health,
        label: "irrelevant to the word",
        detail: null,
        tone: "idle",
      },
      sandbox: {
        state: input.state,
        registryState: input.state,
        frozen: input.frozen,
        summary: null,
        ownerKind: "unknown",
        teamOwned: false,
      },
    });
  }
  const available = AVAILABLE_HOST_ROW_SURFACE_STATE;

  it("gives way to the health word for an awake sandbox that cannot be reached", () => {
    expect(
      hostOptionStatusWord(
        sandboxOption({ state: "awake", frozen: false, health: "offline" }),
        available,
      ),
    ).toBe("offline");
    expect(
      hostOptionStatusWord(
        sandboxOption({ state: "awake", frozen: false, health: "restarting" }),
        available,
      ),
    ).toBe("restarting");
  });

  it("says awake for an awake sandbox whose health has nothing to add", () => {
    for (const health of ["online", "reported-reachable", "unknown"] as const) {
      expect(
        hostOptionStatusWord(
          sandboxOption({ state: "awake", frozen: false, health }),
          available,
        ),
      ).toBe("Awake");
    }
  });

  it("lets a surface refusal word outrank awake, but not a health word", () => {
    const refused = { kind: "refused" as const, word: "needs update" };
    expect(
      hostOptionStatusWord(
        sandboxOption({ state: "awake", frozen: false, health: "online" }),
        refused,
      ),
    ).toBe("needs update");
    expect(
      hostOptionStatusWord(
        sandboxOption({ state: "awake", frozen: false, health: "offline" }),
        refused,
      ),
    ).toBe("offline");
  });

  it("keeps every other lifecycle word over the health word", () => {
    expect(
      hostOptionStatusWord(
        sandboxOption({ state: "suspended", frozen: false, health: "offline" }),
        available,
      ),
    ).toBe("Suspended");
    expect(
      hostOptionStatusWord(
        sandboxOption({ state: "awake", frozen: true, health: "offline" }),
        available,
      ),
    ).toBe("Awake");
  });

  it("uses the sandbox list row's state on computer list and picker rows for a split-state row", () => {
    expect(
      hostOptionStatusWord(
        buildAutomationHostScopeOptionFixture({
          state: "starting",
          registryState: "released",
          updating: true,
          connectivity: "connectable",
        }),
        AVAILABLE_HOST_ROW_SURFACE_STATE,
      ),
    ).toBe("Starting");
  });
});

describe("sandboxWordYieldsToHealth", () => {
  function row(input: {
    readonly state: "awake" | "suspended";
    readonly health: HostHealthState;
  }) {
    return hostScopeOptionFixture({
      hostId: "sbx-a",
      kind: "sandbox",
      health: {
        state: input.health,
        label: "irrelevant",
        detail: null,
        tone: "idle",
      },
      sandbox: {
        state: input.state,
        registryState: input.state,
        frozen: false,
        summary: null,
        ownerKind: "unknown",
        teamOwned: false,
      },
    });
  }

  it("is true only for an awake sandbox whose health has a word", () => {
    expect(
      sandboxWordYieldsToHealth(row({ state: "awake", health: "offline" })),
    ).toBe(true);
    expect(
      sandboxWordYieldsToHealth(row({ state: "awake", health: "online" })),
    ).toBe(false);
    expect(
      sandboxWordYieldsToHealth(row({ state: "suspended", health: "offline" })),
    ).toBe(false);
  });

  it("is false for a personal host, whatever its health", () => {
    expect(sandboxWordYieldsToHealth(option({ state: "offline" }))).toBe(false);
  });
});

describe("hostOptionPickerGroup by directory kind", () => {
  // Exhaustive over `HostKind`: a kind added later fails to compile here until
  // someone decides which picker group it belongs to.
  const GROUP_BY_KIND: Readonly<Record<HostKind, HostPickerGroup>> = {
    local: "personal",
    remote: "personal",
    mock: "personal",
    pool: "hidden",
  };
  const KINDS: readonly HostKind[] = ["local", "remote", "mock", "pool"];

  function entryOf(kind: HostKind): HostDirectoryEntry {
    if (kind === "pool") {
      const pool = poolHostDirectoryEntry("wss://pool.test/v1/session");
      if (pool === null) {
        throw new Error("a non-empty pool URL synthesizes an entry");
      }
      return pool;
    }
    return {
      hostId: `host-${kind}`,
      label: kind,
      kind,
      websocketUrl: "ws://127.0.0.1:4455/ws",
      version: null,
      transportDialability: "dialable",
    };
  }

  it.each(KINDS)("a %s entry lands in its group on every surface", (kind) => {
    const option = hostScopeOptionFixture({
      hostId: `host-${kind}`,
      entry: entryOf(kind),
    });
    for (const listsAgentSandboxes of [false, true]) {
      expect(hostOptionPickerGroup(option, listsAgentSandboxes)).toBe(
        GROUP_BY_KIND[kind],
      );
    }
  });
});
