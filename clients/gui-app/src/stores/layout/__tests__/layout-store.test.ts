import { rateLimitCapableProviderIdSchema } from "@traycer/protocol/host/rate-limit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTEXT_USAGE_ROW_KEYS } from "@/lib/context-usage-rows";
import {
  DEFAULT_ARRANGEMENT,
  USAGE_PROVIDER_IDS,
} from "@/lib/layout/layout-arrangement";
import {
  DEFAULT_RAIL,
  railStackId,
  visibleRailPanelIds,
  type RailEntry,
} from "@/lib/layout/rail";
import { layoutChanges, regionChangedKeys } from "@/lib/layout/layout-diff";
import { type LayoutValues } from "@/lib/layout/layout-values";
import {
  effectiveLayoutValues,
  PRESET_VALUES,
} from "@/lib/layout/layout-presets";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  getLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { migrateLayoutPersistedState } from "@/stores/layout/layout-persisted";

const LAYOUT_KEY = persistKey(STORE_KEYS.layout);
const SETTINGS_KEY = persistKey(STORE_KEYS.settings);
const LEFT_PANEL_KEY = persistKey(STORE_KEYS.leftPanel);
/** The version this build writes (`LAYOUT_PERSIST_VERSION` in `layout-store.ts`). */
const LAYOUT_VERSION = 11;

/**
 * What an install from before File Tree went off by default carries: the panel
 * on, as an override, because the shipped value is now hidden.
 */
const FILE_TREE_SHOWN = { railFileTree: { shown: "shown" } };

/** The number of Styles lines on the change list - what `changeCount` used to return. */
function changeCount(snapshot: LayoutSnapshot): number {
  return layoutChanges(snapshot).styles.length;
}

/** Every panel the rail holds, hiding nothing. */
function everyRailPanelId(
  rail: ReadonlyArray<RailEntry>,
): ReadonlyArray<string> {
  return visibleRailPanelIds(rail, () => true);
}

/** The rail's stack entries only, in rail order. */
function railStacks(rail: ReadonlyArray<RailEntry>): ReadonlyArray<RailEntry> {
  return rail.filter((entry) => entry.kind === "stack");
}

function reset(): void {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  window.localStorage.clear();
}

function writeLayoutRecord(state: unknown): void {
  writeLayoutRecordAtVersion(state, LAYOUT_VERSION);
}

function writeLayoutRecordAtVersion(state: unknown, version: number): void {
  window.localStorage.setItem(LAYOUT_KEY, JSON.stringify({ state, version }));
}

/** The version field of whatever is currently stored under the layout key. */
function storedLayoutVersion(): unknown {
  const raw = window.localStorage.getItem(LAYOUT_KEY);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null && "version" in parsed
    ? parsed.version
    : null;
}

async function rehydrateFrom(state: unknown): Promise<void> {
  writeLayoutRecord(state);
  await useLayoutStore.persist.rehydrate();
}

/** The same, from a record written before the version this build writes. */
async function rehydrateFromVersion(
  state: unknown,
  version: number,
): Promise<void> {
  writeLayoutRecordAtVersion(state, version);
  await useLayoutStore.persist.rehydrate();
}

function writeSettingsRecord(state: unknown): void {
  window.localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({ state, version: 1 }),
  );
}

/**
 * An OLDER version than the sidebar store's current one, which is what a
 * machine updating from before this migration has - and what makes zustand
 * rewrite the record through the CURRENT `partialize` the moment the sidebar
 * store is created (`legacy-layout-records.ts`'s reason to capture at load).
 */
function writeLeftPanelRecord(state: unknown): void {
  window.localStorage.setItem(
    LEFT_PANEL_KEY,
    JSON.stringify({ state, version: 2 }),
  );
}

/**
 * A second launch of the store, module load and all - the only way to observe
 * a migration, which runs before the store exists.
 */
async function relaunchStore(): Promise<{
  readonly state: () => LayoutSnapshot;
}> {
  vi.resetModules();
  const module = await import("@/stores/layout/layout-store");
  return {
    state: () => ({
      basePreset: module.useLayoutStore.getState().basePreset,
      overrides: module.useLayoutStore.getState().overrides,
      arrangement: module.useLayoutStore.getState().arrangement,
    }),
  };
}

describe("useLayoutStore", () => {
  beforeEach(reset);
  afterEach(reset);

  /**
   * Keep explicit picks even when a new preset happens to match them.
   * Measure changes against the current base.
   */
  describe("the delta is the user's picks", () => {
    it("writes only the key the caller named", () => {
      useLayoutStore.getState().setRegionValues("model", { style: "bars" });

      expect(getLayoutSnapshot().overrides).toEqual({
        model: { style: "bars" },
      });
      expect(
        effectiveLayoutValues("default", getLayoutSnapshot().overrides).model,
      ).toEqual({
        style: "bars",
        ultracodeStyle: "text",
        reasoningControl: "slider",
        toolbarStyle: "flat",
      });
    });

    it("keeps a key set back to the base's own value, and stops counting it", () => {
      const store = useLayoutStore.getState();
      store.setRegionValues("model", { style: "bars" });
      store.setRegionValues("model", { style: "text" });

      // The pick is on record - Compact draws this region as bars, so it is
      // the user's answer again the moment they switch density.
      expect(getLayoutSnapshot().overrides).toEqual({
        model: { style: "text" },
      });
      // ... and it is NOT a change, because nothing about the picture differs
      // from the base. That is the half the header, the dot and the revert
      // read, and it is measured rather than stored.
      expect(regionChangedKeys(getLayoutSnapshot(), "model")).toEqual([]);
      expect(changeCount(getLayoutSnapshot())).toBe(0);
    });

    it("counts a pinned-field list by its rows, not by its identity", () => {
      const store = useLayoutStore.getState();
      store.setRegionValues("contextUsage", {
        pinnedFields: [...CONTEXT_USAGE_ROW_KEYS],
      });

      // A fresh array with the same rows in the same order is not a change.
      expect(changeCount(getLayoutSnapshot())).toBe(0);

      store.setRegionValues("contextUsage", { pinnedFields: ["used"] });

      expect(getLayoutSnapshot().overrides).toEqual({
        contextUsage: { pinnedFields: ["used"] },
      });
      expect(changeCount(getLayoutSnapshot())).toBe(1);
    });
  });

  describe("applying a preset (L-133 overturned)", () => {
    it("replaces every value with the preset's, clears the delta, and leaves the arrangement alone", () => {
      const store = useLayoutStore.getState();
      // Placement, order, reading width and a hidden provider all moved from
      // what shipped: none of them is a value, so the apply must keep them all.
      store.setArrangement({
        ...DEFAULT_ARRANGEMENT,
        minimapSide: "left",
        tabStripPlacement: "left",
        sidebarSide: "left",
        usageHost: "header",
        usageSide: "left",
        dock: [...DEFAULT_ARRANGEMENT.dock].reverse(),
        rail: [...DEFAULT_ARRANGEMENT.rail].reverse(),
        hiddenProviders: [DEFAULT_ARRANGEMENT.usageProviders[0]],
        readingWidth: "wide",
        highlightUnread: "worth-reading",
      });
      const arrangementBefore = getLayoutSnapshot().arrangement;
      store.setRegionValues("mic", { shown: "hidden" });
      store.setRegionValues("timestamps", { shown: "hidden" });

      useLayoutStore.getState().applyPreset("compact");

      expect(getLayoutSnapshot().basePreset).toBe("compact");
      // Applying is total, not a merge: the delta a person had built up under
      // the old base is gone, not re-minimized against the new one.
      expect(getLayoutSnapshot().overrides).toEqual({});
      expect(getLayoutSnapshot().arrangement).toEqual(arrangementBefore);
      expect(
        effectiveLayoutValues("compact", getLayoutSnapshot().overrides),
      ).toEqual(PRESET_VALUES.compact);
    });
  });

  describe("readings on agent rows by preset", () => {
    it.each([
      ["default", false],
      ["compact", false],
      ["detailed", true],
    ] as const)(
      "%s resolves agentRows to %s, whatever was set before",
      (presetId, expected) => {
        useLayoutStore
          .getState()
          .setRegionValues("resourceMonitor", { agentRows: !expected });

        useLayoutStore.getState().applyPreset(presetId);

        expect(
          effectiveLayoutValues(presetId, getLayoutSnapshot().overrides)
            .resourceMonitor.agentRows,
        ).toBe(expected);
      },
    );
  });

  describe("applying a preset keeps the panels the rail shows", () => {
    it("keeps a hidden panel and a shown File Tree while clearing a display override", () => {
      const store = useLayoutStore.getState();
      store.setRegionValues("railFileTree", { shown: "shown" });
      store.setRegionValues("railBrowsers", { shown: "hidden" });
      store.setRegionValues("mic", { shown: "hidden" });

      useLayoutStore.getState().applyPreset("compact");

      expect(getLayoutSnapshot().basePreset).toBe("compact");
      expect(getLayoutSnapshot().overrides).toEqual({
        railFileTree: { shown: "shown" },
        railBrowsers: { shown: "hidden" },
      });
    });

    it("writes nothing when the current preset is re-applied over rail overrides alone", () => {
      useLayoutStore
        .getState()
        .setRegionValues("railFileTree", { shown: "shown" });
      const listener = vi.fn();
      const unsubscribe = useLayoutStore.subscribe(listener);
      window.localStorage.clear();

      useLayoutStore.getState().applyPreset(getLayoutSnapshot().basePreset);
      unsubscribe();

      expect(listener).not.toHaveBeenCalled();
      expect(window.localStorage.getItem(LAYOUT_KEY)).toBeNull();
    });
  });

  describe("applying a preset that changes nothing", () => {
    it("neither notifies subscribers nor writes storage when the current preset is applied over no overrides", () => {
      const listener = vi.fn();
      const unsubscribe = useLayoutStore.subscribe(listener);
      window.localStorage.clear();

      useLayoutStore.getState().applyPreset(getLayoutSnapshot().basePreset);
      unsubscribe();

      expect(listener).not.toHaveBeenCalled();
      expect(window.localStorage.getItem(LAYOUT_KEY)).toBeNull();
    });

    it("still notifies for a different preset", () => {
      const listener = vi.fn();
      const unsubscribe = useLayoutStore.subscribe(listener);

      useLayoutStore.getState().applyPreset("compact");
      unsubscribe();

      expect(listener).toHaveBeenCalled();
    });

    it("still notifies for the current preset when overrides are present", () => {
      useLayoutStore.getState().setRegionValues("mic", { shown: "hidden" });
      const listener = vi.fn();
      const unsubscribe = useLayoutStore.subscribe(listener);

      useLayoutStore.getState().applyPreset(getLayoutSnapshot().basePreset);
      unsubscribe();

      expect(listener).toHaveBeenCalled();
      expect(getLayoutSnapshot().overrides).toEqual({});
      expect(getLayoutSnapshot().basePreset).toBe("default");
    });
  });

  describe("the arrangement", () => {
    it("repairs a drag that lands impossibly", () => {
      useLayoutStore.getState().setArrangement({
        ...DEFAULT_ARRANGEMENT,
        toolbarLeft: ["model", "attachImage"],
        toolbarRight: [],
      });

      const { arrangement } = getLayoutSnapshot();

      expect(arrangement.toolbarLeft).toEqual(["attachImage", "access"]);
      expect(arrangement.toolbarRight).toEqual(["model", "mic", "call"]);
    });
  });

  describe("counting", () => {
    it("counts VALUES only, never the arrangement (L-57)", () => {
      const store = useLayoutStore.getState();
      store.setRegionValues("model", { style: "bars" });
      store.setRegionValues("usageLimits", {
        density: "compact",
        reset: false,
      });
      store.setArrangement({
        ...DEFAULT_ARRANGEMENT,
        dock: ["background", "changedFiles", "runningAgents"],
        hiddenProviders: ["codex"],
      });

      // Three values. The reorder and the hidden provider are POSITION, which
      // the header's count deliberately leaves to the per-row dots.
      expect(changeCount(getLayoutSnapshot())).toBe(3);
    });

    it("marks the changed region and leaves the others alone", () => {
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { density: "compact" });
      const snapshot = getLayoutSnapshot();

      expect(regionChangedKeys(snapshot, "usageLimits")).toEqual(["density"]);
      expect(regionChangedKeys(snapshot, "model")).toEqual([]);
    });
  });

  describe("the write path parses like a rehydrate (G1-08)", () => {
    it("refuses a value this build has no case for", () => {
      // The registry's control seam writes by a dynamic key, so a typo reaches
      // the store as a real patch. It has to die here rather than render from
      // a default branch for a session and vanish on the next launch.
      const patch: Partial<LayoutValues["mic"]> = {};
      Reflect.set(patch, "shown", "sideways");
      useLayoutStore.getState().setRegionValues("mic", patch);

      expect(getLayoutSnapshot().overrides).toEqual({});
    });
  });

  describe("rehydration", () => {
    it("keeps message buttons below the message on the next launch", async () => {
      useLayoutStore
        .getState()
        .setRegionValues("messageButtons", { position: "below" });

      const { basePreset, overrides } = (await relaunchStore()).state();
      expect(
        effectiveLayoutValues(basePreset, overrides).messageButtons.position,
      ).toBe("below");
    });

    it("drops a value this build has no case for and a region it does not know, and keeps a pick the base already makes", async () => {
      await rehydrateFrom({
        basePreset: "compact",
        overrides: {
          // Compact's own model style. Kept, because it is still a pick -
          // and it costs nothing, since nothing measures presence (L-133).
          model: { style: "bars" },
          mic: { shown: "sideways" },
          messageButtons: { position: "floating" },
          nowhere: { shown: "hidden" },
          timestamps: { shown: "hidden" },
        },
        arrangement: DEFAULT_ARRANGEMENT,
      });

      const { basePreset, overrides } = getLayoutSnapshot();
      expect(basePreset).toBe("compact");
      expect(
        effectiveLayoutValues(basePreset, overrides).messageButtons.position,
      ).toBe("above");
      expect(overrides).toEqual({
        model: { style: "bars" },
        timestamps: { shown: "hidden" },
      });
      expect(changeCount(getLayoutSnapshot())).toBe(1);
    });

    it("reads a saved bar checkbox against the record's own preset", async () => {
      // The same stored key means opposite things on two presets: bar off on
      // Default leaves the percent, and bar on on Compact adds a bar beside
      // the percent Compact always had.
      await rehydrateFrom({
        basePreset: "default",
        overrides: { usageLimits: { bar: false } },
        arrangement: DEFAULT_ARRANGEMENT,
      });
      expect(getLayoutSnapshot().overrides).toEqual({
        usageLimits: { readingStyle: "percent" },
      });

      await rehydrateFrom({
        basePreset: "compact",
        overrides: { usageLimits: { bar: true } },
        arrangement: DEFAULT_ARRANGEMENT,
      });
      expect(getLayoutSnapshot().overrides).toEqual({
        usageLimits: { readingStyle: "both" },
      });
    });

    /**
     * The saved dock order omits Todo but the overrides keep its hidden
     * chip size. Restore Todo first with those values, without a migration
     * or version bump.
     *
     * The Hidden-with-a-size half is the part a `shown`-only read would lose:
     * a member switched off keeps the size it would come back at, so turning
     * it on again returns the layout the user left rather than a full row
     * they never asked for.
     *
     * The same record can carry a `queue` value bag and a `queue` dock
     * entry, from builds that had the Message queue as a dock region. Neither
     * is read back: its size is `messageQueue` here, and `mergeOrder` drops an
     * id the canonical dock order does not name.
     */
    it("materialises the new dock members a stored record predates, sizes intact, and drops a stale queue", async () => {
      await rehydrateFrom({
        basePreset: "default",
        overrides: {
          todo: { shown: "hidden", size: "chip" },
          queue: { shown: "hidden", size: "chip" },
        },
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          dock: ["queue", "changedFiles", "runningAgents", "background"],
        },
      });

      const snapshot = getLayoutSnapshot();
      expect(snapshot.overrides).not.toHaveProperty("queue");
      expect(snapshot.arrangement.dock).toEqual([
        "todo",
        "goal",
        "changedFiles",
        "runningAgents",
        "background",
        "sandboxes",
      ]);
      const values = effectiveLayoutValues(
        snapshot.basePreset,
        snapshot.overrides,
      );
      expect(values.todo).toEqual({ shown: "hidden", size: "chip" });
    });

    it("keeps every stored pick of a record written before Sandboxes", async () => {
      const overrides = {
        todo: { shown: "hidden", size: "chip" },
        background: { size: "full" },
      };
      const arrangement = {
        ...DEFAULT_ARRANGEMENT,
        dock: ["background", "todo", "changedFiles", "runningAgents"],
        usageHost: "header",
        minimapSide: "left",
      };
      await rehydrateFrom({ basePreset: "compact", overrides, arrangement });

      const snapshot = getLayoutSnapshot();
      expect(snapshot.basePreset).toBe("compact");
      expect(snapshot.overrides).toEqual(overrides);
      expect(snapshot.arrangement).toEqual({
        ...arrangement,
        dock: [
          "background",
          "sandboxes",
          "todo",
          "goal",
          "changedFiles",
          "runningAgents",
        ],
      });
    });

    it("falls back to the defaults on a record it cannot read", async () => {
      await rehydrateFrom("not a layout record");

      expect(getLayoutSnapshot()).toEqual(DEFAULT_LAYOUT_SNAPSHOT);
    });

    it("reads the Highlight unread messages choice back on the next launch", async () => {
      useLayoutStore.getState().setArrangement({
        ...DEFAULT_ARRANGEMENT,
        highlightUnread: "worth-reading",
      });

      const relaunched = await relaunchStore();

      expect(relaunched.state().arrangement.highlightUnread).toBe(
        "worth-reading",
      );
    });

    it("keeps a current-version record's own taskTabLayout regardless of the legacy settings record", async () => {
      // Tab overflow shipped on the settings store before it moved into the
      // arrangement (carried once, on a version-0 or version-1 launch); a
      // record already at this build's version answers for itself, and
      // `migrate` never runs to consult the settings record at all.
      writeSettingsRecord({ taskTabLayout: "shrink" });
      await rehydrateFrom({
        basePreset: "default",
        overrides: {},
        arrangement: { ...DEFAULT_ARRANGEMENT, taskTabLayout: "scroll" },
      });

      expect(getLayoutSnapshot().arrangement.taskTabLayout).toBe("scroll");
    });

    it("loads a version-11 rail that names the removed Skills entry, dropping the panel and the whole stack that names it", async () => {
      // The stack id names Skills, which this build cannot read, so the join
      // is not kept: Bots and Artifacts come back standing alone. The Skills
      // override is a key this build does not read.
      const botsWithArtifacts = railStackId(["railBots", "railArtifacts"]);
      const storedRail = DEFAULT_RAIL.flatMap(
        (entry): ReadonlyArray<{ kind: string; id: string }> =>
          entry.id === botsWithArtifacts
            ? [
                {
                  kind: "stack",
                  id: "stack:railBots+railArtifacts+railSkills",
                },
                { kind: "panel", id: "railSkills" },
              ]
            : [entry],
      );

      writeLayoutRecordAtVersion(
        {
          basePreset: "default",
          overrides: {
            railSkills: { shown: "hidden" },
            railArtifacts: { shown: "hidden" },
          },
          arrangement: { ...DEFAULT_ARRANGEMENT, rail: storedRail },
        },
        11,
      );
      await useLayoutStore.persist.rehydrate();

      const snapshot = getLayoutSnapshot();
      expect(snapshot.arrangement.rail).toEqual(
        DEFAULT_RAIL.filter((entry) => entry.id !== botsWithArtifacts),
      );
      expect(snapshot.overrides).toEqual({
        railArtifacts: { shown: "hidden" },
      });
    });

    it("drops Threads from a 3-member stack while keeping its other two members stacked, and ignores a stored Threads hidden override", async () => {
      const botsWithArtifacts = railStackId(["railBots", "railArtifacts"]);
      const storedRail = DEFAULT_RAIL.flatMap(
        (entry): ReadonlyArray<{ kind: string; id: string }> =>
          entry.id === botsWithArtifacts
            ? [
                {
                  kind: "stack",
                  id: "stack:railBots+railThreads+railArtifacts",
                },
                { kind: "panel", id: "railThreads" },
              ]
            : [entry],
      );

      await rehydrateFrom({
        basePreset: "default",
        overrides: {
          railThreads: { shown: "hidden" },
          railArtifacts: { shown: "hidden" },
        },
        arrangement: { ...DEFAULT_ARRANGEMENT, rail: storedRail },
      });

      const snapshot = getLayoutSnapshot();
      expect(snapshot.arrangement.rail).toEqual(DEFAULT_RAIL);
      expect(railStacks(snapshot.arrangement.rail)).toContainEqual({
        kind: "stack",
        id: botsWithArtifacts,
      });
      expect(snapshot.overrides).toEqual({
        railArtifacts: { shown: "hidden" },
      });
    });

    it("un-stacks a 2-member stack of Bots and Threads so Bots stands alone", async () => {
      const storedRail: ReadonlyArray<{ kind: string; id: string }> = [
        { kind: "panel", id: "railBots" },
        { kind: "stack", id: "stack:railBots+railThreads" },
        { kind: "panel", id: "railThreads" },
        { kind: "panel", id: "railArtifacts" },
        { kind: "panel", id: "railTerminals" },
        { kind: "panel", id: "railBrowsers" },
        { kind: "panel", id: "railSimulators" },
        { kind: "panel", id: "railGitDiff" },
        { kind: "panel", id: "railPullRequests" },
        { kind: "panel", id: "railFileTree" },
        { kind: "panel", id: "railSharing" },
        { kind: "panel", id: "railComments" },
      ];

      await rehydrateFrom({
        basePreset: "default",
        overrides: {},
        arrangement: { ...DEFAULT_ARRANGEMENT, rail: storedRail },
      });

      const snapshot = getLayoutSnapshot();
      expect(railStacks(snapshot.arrangement.rail)).toEqual([]);
      expect(everyRailPanelId(snapshot.arrangement.rail)).toEqual([
        "bots",
        "artifacts",
        "terminals",
        "browsers",
        "simulators",
        "git-diff",
        "pull-requests",
        "file-tree",
        "sharing",
        "comments",
      ]);
    });

    it("drops Threads from the middle of a reordered rail while keeping the other panels in their order", async () => {
      const storedRail: ReadonlyArray<{ kind: string; id: string }> = [
        { kind: "panel", id: "railComments" },
        { kind: "panel", id: "railFileTree" },
        { kind: "panel", id: "railBots" },
        { kind: "panel", id: "railThreads" },
        { kind: "panel", id: "railSharing" },
        { kind: "panel", id: "railArtifacts" },
        { kind: "panel", id: "railGitDiff" },
        { kind: "panel", id: "railPullRequests" },
        { kind: "panel", id: "railTerminals" },
        { kind: "panel", id: "railBrowsers" },
        { kind: "panel", id: "railSimulators" },
      ];

      await rehydrateFrom({
        basePreset: "default",
        overrides: { railThreads: { shown: "hidden" } },
        arrangement: { ...DEFAULT_ARRANGEMENT, rail: storedRail },
      });

      const snapshot = getLayoutSnapshot();
      expect(everyRailPanelId(snapshot.arrangement.rail)).toEqual([
        "comments",
        "file-tree",
        "bots",
        "sharing",
        "artifacts",
        "git-diff",
        "pull-requests",
        "terminals",
        "browsers",
        "simulators",
      ]);
      expect(snapshot.overrides).toEqual({});
    });

    it.each([
      {
        record: "stored before Call existed, the microphone moved first",
        stored: ["mic", "model"],
        overrides: {},
        right: ["mic", "model", "call"],
        call: "shown",
      },
      {
        record: "stored before Call existed, in the default order",
        stored: ["model", "mic"],
        overrides: {},
        right: ["model", "mic", "call"],
        call: "shown",
      },
      {
        record: "with Call moved first and hidden",
        stored: ["call", "model", "mic"],
        overrides: { call: { shown: "hidden" } },
        right: ["call", "model", "mic"],
        call: "hidden",
      },
    ])(
      "places Call in the toolbar of a record $record",
      async ({ stored, overrides, right, call }) => {
        await rehydrateFrom({
          basePreset: "default",
          overrides,
          arrangement: { ...DEFAULT_ARRANGEMENT, toolbarRight: stored },
        });

        const snapshot = getLayoutSnapshot();
        expect(snapshot.arrangement.toolbarRight).toEqual(right);
        expect(
          effectiveLayoutValues(snapshot.basePreset, snapshot.overrides).call
            .shown,
        ).toBe(call);
      },
    );

    it("takes another window's write through the storage event", async () => {
      writeLayoutRecord({
        basePreset: "detailed",
        overrides: { timestamps: { shown: "hidden" } },
        arrangement: DEFAULT_ARRANGEMENT,
      });

      window.dispatchEvent(new StorageEvent("storage", { key: LAYOUT_KEY }));
      await Promise.resolve();

      expect(getLayoutSnapshot().basePreset).toBe("detailed");
      expect(getLayoutSnapshot().overrides.timestamps?.shown).toBe("hidden");
    });
  });
});

describe("retired task title action pins", () => {
  beforeEach(reset);
  afterEach(reset);

  it("drops Workers and Office pins on read while keeping surviving pins and other arrangement picks", async () => {
    await rehydrateFrom({
      basePreset: "compact",
      overrides: {},
      arrangement: {
        ...DEFAULT_ARRANGEMENT,
        sidebarSide: "left",
        taskTitleActions: [
          "botsDepth",
          "dashboard",
          "workerOffice",
          "cleanUpWorktrees",
        ],
      },
    });

    expect(getLayoutSnapshot().arrangement.taskTitleActions).toEqual([
      "dashboard",
      "cleanUpWorktrees",
    ]);
    expect(getLayoutSnapshot().arrangement.sidebarSide).toBe("left");
  });
});

/**
 * A launch that finds no layout record at all (`seedMissingLayoutRecord`
 * writes one at version 0), so `migrateLayoutPersistedState` takes the
 * MISSING/SHIPPED branch and reads whatever the legacy settings and
 * left-panel records hold.
 */
describe("migrating a version-0 launch (no layout record) off the legacy settings and left-panel records", () => {
  beforeEach(reset);
  afterEach(reset);

  it("carries every mapped value whichever store module the entry path loads first", async () => {
    // The order dependence this pins is not hypothetical: a zustand store
    // rewrites its own record through the CURRENT `partialize` on its first
    // write, and both legacy record owners have since dropped the fields the
    // migration reads. They reach that write differently, and this exercises
    // both.
    for (const order of ["layout-first", "owners-first"] as const) {
      reset();
      writeSettingsRecord({
        contextIndicatorStyle: "ring",
        taskTabLayout: "shrink",
        pinContextUsageBreakdown: true,
        pinnedContextBreakdownFields: ["output", "used"],
        chatTurnMinimapSide: "left",
        showGlobalResourceMonitor: false,
        navigatorResourceMetrics: [],
      });
      writeLeftPanelRecord({
        panelGroups: [
          { panelIds: ["comments", "chats"] },
          { panelIds: ["artifacts", "terminals"] },
          { panelIds: ["browsers"] },
          { panelIds: ["git-diff"] },
          { panelIds: ["pull-requests"] },
          { panelIds: ["file-tree"] },
          { panelIds: ["sharing"] },
        ],
        panelVisibilityOverrideById: {
          comments: false,
          "pull-requests": true,
          "git-diff": "yes",
        },
      });
      vi.resetModules();
      if (order === "owners-first") {
        const settings = await import("@/stores/settings/settings-store");
        settings.useSettingsStore.setState({});
        await import("@/stores/epics/left-panel-store");
      }
      const module = await import("@/stores/layout/layout-store");
      const state = module.useLayoutStore.getState();

      expect(state.overrides, order).toEqual({
        contextUsage: {
          style: "ring",
          pinBreakdown: true,
          pinnedFields: ["used", "output"],
        },
        resourceMonitor: { shown: "hidden" },
        railComments: { shown: "hidden" },
        railPullRequests: { shown: "shown" },
        ...FILE_TREE_SHOWN,
      });
      expect(state.arrangement.minimapSide, order).toBe("left");
      expect(state.arrangement.taskTabLayout, order).toBe("shrink");
      // The group that held Comments with the Workers panel keeps Comments
      // alone: the Workers panel is not on this build's rail.
      expect(everyRailPanelId(state.arrangement.rail), order).toEqual([
        "bots",
        "comments",
        "artifacts",
        "terminals",
        "browsers",
        "simulators",
        "git-diff",
        "pull-requests",
        "file-tree",
        "sharing",
      ]);
      expect(railStacks(state.arrangement.rail), order).toEqual([
        { kind: "stack", id: "stack:railArtifacts+railTerminals" },
      ]);
    }
  });

  it("carries a hidden minimap as hidden, on the side the earlier build drew it", async () => {
    writeSettingsRecord({ chatTurnMinimapSide: "hide" });

    const { state } = await relaunchStore();

    expect(state().overrides).toEqual({
      minimap: { shown: "hidden" },
      ...FILE_TREE_SHOWN,
    });
    expect(state().arrangement.minimapSide).toBe("right");
  });

  it("carries a legacy group of three panels as one stack naming all three, leaving out the Workers panel it also held (L-181)", async () => {
    writeLeftPanelRecord({
      panelGroups: [
        { panelIds: ["chats", "artifacts", "terminals", "browsers"] },
        { panelIds: ["git-diff"] },
        { panelIds: ["pull-requests"] },
        { panelIds: ["file-tree"] },
        { panelIds: ["sharing"] },
        { panelIds: ["comments"] },
      ],
    });

    const { state } = await relaunchStore();

    expect(everyRailPanelId(state().arrangement.rail)).toEqual([
      "bots",
      "artifacts",
      "terminals",
      "browsers",
      "simulators",
      "git-diff",
      "pull-requests",
      "file-tree",
      "sharing",
      "comments",
    ]);
    expect(railStacks(state().arrangement.rail)).toEqual([
      {
        kind: "stack",
        id: "stack:railArtifacts+railTerminals+railBrowsers",
      },
    ]);
  });

  const LEGACY_OWN_GROUPS = [
    ["artifacts"],
    ["terminals"],
    ["browsers"],
    ["git-diff"],
    ["pull-requests"],
    ["file-tree"],
    ["sharing"],
    ["comments"],
  ];

  it.each([
    {
      shape: "flat",
      groups: [["chats"], ...LEGACY_OWN_GROUPS],
      stacks: [],
    },
    {
      shape: "with the Workers panel moved to the end",
      groups: [...LEGACY_OWN_GROUPS, ["chats"]],
      stacks: [],
    },
    {
      shape: "with only Git Diff and Pull Requests grouped",
      groups: [
        ["chats"],
        ["artifacts"],
        ["terminals"],
        ["browsers"],
        ["git-diff", "pull-requests"],
        ["file-tree"],
        ["sharing"],
        ["comments"],
      ],
      stacks: [{ kind: "stack", id: "stack:railGitDiff+railPullRequests" }],
    },
  ])(
    "keeps a carried sidebar rail $shape that names the Workers panel, and drops only that panel",
    async ({ groups, stacks }) => {
      writeLeftPanelRecord({
        panelGroups: groups.map((panelIds) => ({ panelIds })),
      });

      const { state } = await relaunchStore();
      const loaded = state().arrangement.rail;

      expect(loaded).not.toEqual(DEFAULT_RAIL);
      expect(
        everyRailPanelId(loaded).filter((id) => groups.flat().includes(id)),
      ).toEqual(groups.flat().filter((id) => id !== "chats"));
      expect(everyRailPanelId(loaded)).not.toContain("chats");
      expect(railStacks(loaded)).toEqual(stacks);
    },
  );

  it("moves a carried sidebar rail that is the one an earlier build shipped to today's default", async () => {
    writeLeftPanelRecord({
      panelGroups: [
        ["chats", "artifacts"],
        ["terminals"],
        ["browsers"],
        ["git-diff"],
        ["pull-requests"],
        ["file-tree"],
        ["sharing"],
        ["comments"],
      ].map((panelIds) => ({ panelIds })),
    });

    const { state } = await relaunchStore();

    expect(state().arrangement.rail).toEqual(DEFAULT_RAIL);
  });

  it("carries nothing but File Tree from legacy records sitting on the earlier defaults", async () => {
    // Every user hits this migration on the first launch after it lands, not
    // only users who changed something. A value equal to the Default the
    // record was written against must not be recorded: it would win over an
    // apply's cleared delta and read as "Detailed - Modified" on a layout
    // nobody touched. File Tree is the exception: the shipped value is now
    // hidden, so an install that had it on has to say so.
    writeSettingsRecord({
      chatTurnMinimapSide: "right",
      taskTabLayout: DEFAULT_ARRANGEMENT.taskTabLayout,
      contextIndicatorStyle: "text",
      pinContextUsageBreakdown: PRESET_VALUES.default.contextUsage.pinBreakdown,
      pinnedContextBreakdownFields: [...CONTEXT_USAGE_ROW_KEYS],
      showGlobalResourceMonitor: true,
    });

    const relaunched = await relaunchStore();

    expect(relaunched.state().overrides).toEqual(FILE_TREE_SHOWN);
  });

  it.each([
    {
      // Off is the shipped default, so nothing is recorded.
      name: "a valid empty list turns the agent rows off, which is the default",
      state: { navigatorResourceMetrics: [] },
      monitor: null,
    },
    {
      // The rows' own default is OFF (`SHIPPED_DEFAULT_VALUES.resourceMonitor.agentRows`),
      // so a nonempty list turns them on and that differs from the default -
      // it is recorded alongside the metrics that differ from the shipped set.
      name: "a nonempty list sets each metric from membership, under a hidden monitor",
      state: {
        showGlobalResourceMonitor: false,
        navigatorResourceMetrics: ["memory"],
      },
      monitor: {
        shown: "hidden",
        cpu: false,
        memory: true,
        processes: false,
        agentRows: true,
      },
    },
    {
      // The metrics and the switch equal the shipped Default; only the rows
      // differ (a nonempty list means rows on, the default is off).
      name: "a nonempty list matching the shipped metrics carries only the rows",
      state: {
        showGlobalResourceMonitor: true,
        navigatorResourceMetrics: ["cpu", "processes"],
      },
      monitor: { agentRows: true },
    },
    {
      name: "an invalid list carries no row or metric preference",
      state: {
        showGlobalResourceMonitor: false,
        navigatorResourceMetrics: "cpu",
      },
      monitor: { shown: "hidden" },
    },
  ])(
    "carries the legacy navigator metrics: $name",
    async ({ state, monitor }) => {
      writeSettingsRecord(state);

      const { state: carried } = await relaunchStore();

      expect(carried().overrides).toEqual({
        ...FILE_TREE_SHOWN,
        ...(monitor === null ? {} : { resourceMonitor: monitor }),
      });
    },
  );

  it("carries only the context-usage key that differs", async () => {
    writeSettingsRecord({
      pinContextUsageBreakdown: true,
      // Equal to the Default's own list, so this half is not an answer.
      pinnedContextBreakdownFields: [...CONTEXT_USAGE_ROW_KEYS],
    });

    const { state } = await relaunchStore();

    expect(state().overrides).toEqual({
      contextUsage: { pinBreakdown: true },
      ...FILE_TREE_SHOWN,
    });
  });

  it("carries nothing from a record it cannot read", async () => {
    window.localStorage.setItem(SETTINGS_KEY, "{ broken");
    window.localStorage.setItem(LEFT_PANEL_KEY, "[]");

    const relaunched = await relaunchStore();

    expect(relaunched.state()).toEqual(DEFAULT_LAYOUT_SNAPSHOT);
  });
});

/**
 * The one version that ever shipped: desktop-v1.4.0-rc.1's own layout record,
 * `{ statusBar, composer }`, read alongside the same legacy settings and
 * left-panel records version 0 reads.
 */
describe("migrating a version-1 launch (the shipped desktop-v1.4.0-rc.1 record)", () => {
  beforeEach(reset);
  afterEach(reset);

  /** Every field the mapping carries, each holding a NON-default value. */
  function seedFullV1Records(): void {
    writeLayoutRecordAtVersion(
      {
        statusBar: {
          placement: "header",
          mobileFooter: true,
          rateLimits: {
            enabled: false,
            hiddenProviders: ["codex"],
            providers: {
              // Automatic set alongside explicit keys: the keys win (lossy).
              cursor: { automatic: true, limitKeys: ["5h"] },
              // Automatic with no keys: no entry at all.
              grok: { automatic: true, limitKeys: [] },
            },
            shownProfiles: { "host-1": { codex: ["profile-a", null] } },
            percentMode: "remaining",
            showTimer: false,
            showBar: false,
            showModeWord: false,
          },
          resources: {
            enabled: true,
            metrics: ["cpu", "ramShare"],
            // Never read back: the monitor always reads the host (lossy).
            scope: "desktop-app",
          },
        },
        composer: {
          filesChanged: "compact",
          activeAgents: "compact",
          background: "compact",
          access: "compact",
          attachImage: "hidden",
          mic: "hidden",
          compactButton: "hidden",
          reasoningIndicator: "bars-text",
          reasoningFooterControl: "list",
        },
      },
      1,
    );
    writeSettingsRecord({
      contextIndicatorStyle: "ring",
      taskTabLayout: "shrink",
      pinContextUsageBreakdown: true,
      pinnedContextBreakdownFields: ["output", "used"],
      chatTurnMinimapSide: "left",
      showGlobalResourceMonitor: false,
      navigatorResourceMetrics: ["cpu"],
    });
    writeLeftPanelRecord({
      panelGroups: [
        // Five members, all carried into one stack: a stack has no cap.
        {
          panelIds: [
            "file-tree",
            "sharing",
            "comments",
            "browsers",
            "terminals",
          ],
        },
        { panelIds: ["chats"] },
        { panelIds: ["artifacts", "git-diff"] },
        { panelIds: ["pull-requests"] },
      ],
      panelVisibilityOverrideById: {
        comments: true,
        browsers: false,
        "pull-requests": true,
        chats: "not-a-boolean",
      },
    });
  }

  const EXPECTED_OVERRIDES = {
    // The bar is off, so the reading is the percent alone.
    usageLimits: { reset: false, amount: "remaining", readingStyle: "percent" },
    // Header placement: the sidebar chips (cpu) were the only metrics this
    // user saw and picked, so they win over the strip's never-drawn list.
    resourceMonitor: { shown: "hidden", processes: false, agentRows: true },
    contextUsage: {
      style: "ring",
      pinBreakdown: true,
      pinnedFields: ["used", "output"],
      // The v1.4.0 composer record above also stores `compactButton:
      // "hidden"`; the button is gone, so nothing of it is carried.
    },
    changedFiles: { size: "chip" },
    runningAgents: { size: "chip" },
    background: { size: "chip" },
    access: { size: "chip" },
    attachImage: { shown: "hidden" },
    mic: { shown: "hidden" },
    model: { style: "bars-text", reasoningControl: "list" },
    railComments: { shown: "shown" },
    railBrowsers: { shown: "hidden" },
    railPullRequests: { shown: "shown" },
    // The record does not hide it, so it keeps the panel it had.
    ...FILE_TREE_SHOWN,
  };

  function expectFullyCarried(state: LayoutSnapshot): void {
    expect(state.basePreset).toBe("default");
    expect(state.overrides).toEqual(EXPECTED_OVERRIDES);
    expect(state.arrangement).toMatchObject({
      usageHost: "header",
      // Resolved through the pre-L-156 legacy-header rule (L-161): one
      // `usageHost` used to mean both readings, drawn at the bar's right end.
      usageSide: "right",
      resourceHost: "header",
      hiddenProviders: ["codex"],
      shownProfiles: { "host-1": { codex: ["profile-a", null] } },
      minimapSide: "left",
      mobileFooter: true,
      taskTabLayout: "shrink",
    });
    expect(state.arrangement.providerLimits).toEqual({
      cursor: { limitKeys: ["5h"] },
    });
    expect(everyRailPanelId(state.arrangement.rail)).toEqual([
      "bots",
      "file-tree",
      "sharing",
      "comments",
      "browsers",
      "terminals",
      "simulators",
      "artifacts",
      "git-diff",
      "pull-requests",
    ]);
    expect(railStacks(state.arrangement.rail)).toEqual([
      {
        kind: "stack",
        id: "stack:railFileTree+railSharing+railComments+railBrowsers+railTerminals",
      },
      { kind: "stack", id: "stack:railArtifacts+railGitDiff" },
    ]);
  }

  it("carries every preservable v1 field into the version-11 snapshot, one-shot", async () => {
    seedFullV1Records();

    const first = await relaunchStore();
    expectFullyCarried(first.state());
    expect(storedLayoutVersion()).toBe(11);

    // Simulate the settings store's own module load rewriting its record
    // through today's `partialize`, which no longer carries these fields
    // (`legacy-layout-records.ts`'s whole reason to capture once at load).
    writeSettingsRecord({});

    const second = await relaunchStore();
    // Version 11 skips migration, so legacy records cannot apply twice.
    expect(second.state()).toEqual(first.state());
    expect(storedLayoutVersion()).toBe(11);
  });

  it("takes both Shown switches from the strip's own slice when the readings lived in the strip", async () => {
    writeLayoutRecordAtVersion(
      {
        statusBar: {
          placement: "status-bar",
          rateLimits: { enabled: false },
          resources: { enabled: false },
        },
        composer: {},
      },
      1,
    );
    // The header's switch never drew anything while the strip held the
    // monitor, so it must not decide the carried Shown.
    writeSettingsRecord({ showGlobalResourceMonitor: true });

    const { state } = await relaunchStore();

    expect(state().overrides.usageLimits).toEqual({ shown: "hidden" });
    expect(state().overrides.resourceMonitor).toEqual({ shown: "hidden" });
  });

  describe("the usage reading style from showBar and showModeWord", () => {
    async function readingStyleFor(
      showBar: unknown,
      showModeWord: unknown,
    ): Promise<unknown> {
      writeLayoutRecordAtVersion(
        {
          statusBar: {
            placement: "status-bar",
            rateLimits: { showBar, showModeWord },
          },
          composer: {},
        },
        1,
      );
      const { state } = await relaunchStore();
      return state().overrides.usageLimits?.readingStyle;
    }

    it("reads a bar turned off as the percent alone, whether or not the mode word was on", async () => {
      expect(await readingStyleFor(false, false)).toBe("percent");
      expect(await readingStyleFor(false, true)).toBe("percent");
    });

    it("reads the bar with the mode word off as both", async () => {
      expect(await readingStyleFor(true, false)).toBe("both");
    });

    it("carries nothing for the bar with the mode word on, the shipped reading", async () => {
      expect(await readingStyleFor(true, true)).toBeUndefined();
    });

    it("carries nothing when showBar is not a boolean", async () => {
      expect(await readingStyleFor("yes", false)).toBeUndefined();
      expect(await readingStyleFor(undefined, false)).toBeUndefined();
    });

    it("carries the style under the header placement too", async () => {
      writeLayoutRecordAtVersion(
        {
          statusBar: {
            placement: "header",
            rateLimits: { showBar: false, showModeWord: true },
          },
          composer: {},
        },
        1,
      );

      const { state } = await relaunchStore();

      expect(state().overrides.usageLimits).toEqual({
        readingStyle: "percent",
      });
    });
  });

  describe("the monitor's metrics from the strip list and the sidebar chips", () => {
    async function monitorFor(placement: string): Promise<unknown> {
      writeLayoutRecordAtVersion(
        {
          statusBar: {
            placement,
            resources: { enabled: true, metrics: ["cpu", "ramShare"] },
          },
          composer: {},
        },
        1,
      );
      writeSettingsRecord({ navigatorResourceMetrics: ["memory"] });
      const { state } = await relaunchStore();
      return state().overrides.resourceMonitor;
    }

    // Only a value that differs from the shipped Default is kept (cpu is on
    // there; memory, ramShare and agentRows are off), which is why each
    // expectation names just the metrics that moved.
    it("takes the sidebar chips under the header, where the strip list was never on screen", async () => {
      // Chips are memory alone: memory on, the shipped cpu and processes off,
      // and the strip's ramShare is not carried.
      expect(await monitorFor("header")).toEqual({
        cpu: false,
        memory: true,
        processes: false,
        agentRows: true,
      });
    });

    it("keeps the strip list under the status bar", async () => {
      // The strip list is cpu and ramShare, so the chips' memory is ignored.
      expect(await monitorFor("status-bar")).toEqual({
        processes: false,
        ramShare: true,
        agentRows: true,
      });
    });
  });

  it("produces no overrides for a v1 record already sitting on its own shipped defaults", async () => {
    writeLayoutRecordAtVersion(
      {
        statusBar: {
          placement: "status-bar",
          mobileFooter: false,
          rateLimits: {
            enabled: true,
            hiddenProviders: [],
            providers: {},
            shownProfiles: {},
            percentMode: "used",
            showTimer: true,
            showBar: true,
            showModeWord: true,
          },
          resources: { enabled: true, metrics: ["cpu", "processes"] },
        },
        composer: {
          filesChanged: "visible",
          activeAgents: "visible",
          background: "visible",
          access: "visible",
          attachImage: "visible",
          mic: "visible",
          compactButton: "visible",
          reasoningIndicator: "text",
          reasoningFooterControl: "slider",
        },
      },
      1,
    );
    writeSettingsRecord({
      contextIndicatorStyle: "text",
      taskTabLayout: "scroll",
      pinContextUsageBreakdown: false,
      pinnedContextBreakdownFields: [...CONTEXT_USAGE_ROW_KEYS],
      chatTurnMinimapSide: "right",
      showGlobalResourceMonitor: true,
    });

    const { state } = await relaunchStore();

    expect(state().overrides).toEqual(FILE_TREE_SHOWN);
    // An untouched v1.4.0 value is what v1.4.0 drew, not a pick: it gets
    // today's Default, the gauge alone and the composer's chips.
    const values = effectiveLayoutValues("default", state().overrides);
    expect(values.contextUsage.style).toBe("ring-only");
    expect(values.changedFiles.size).toBe("chip");
    expect(values.runningAgents.size).toBe("chip");
    expect(values.background.size).toBe("chip");
    expect(values.access.size).toBe("chip");
  });

  describe("the context usage style against what v1.4.0 drew", () => {
    async function stateForStyle(contextIndicatorStyle: string) {
      writeLayoutRecordAtVersion(
        {
          statusBar: { placement: "status-bar" },
          composer: {},
        },
        1,
      );
      writeSettingsRecord({ contextIndicatorStyle });
      const { state } = await relaunchStore();
      return state();
    }

    it("carries no override for the untouched text style, and draws the gauge alone", async () => {
      const snapshot = await stateForStyle("text");

      expect(snapshot.overrides.contextUsage).toBeUndefined();
      expect(
        effectiveLayoutValues("default", snapshot.overrides).contextUsage.style,
      ).toBe("ring-only");
    });

    it("keeps the ring style a person picked as an override", async () => {
      const snapshot = await stateForStyle("ring");

      expect(snapshot.overrides.contextUsage).toEqual({ style: "ring" });
      expect(
        effectiveLayoutValues("default", snapshot.overrides).contextUsage.style,
      ).toBe("ring");
    });

    it("keeps the ring-only style a person picked as an override", async () => {
      const snapshot = await stateForStyle("ring-only");

      expect(snapshot.overrides.contextUsage).toEqual({ style: "ring-only" });
    });
  });

  it("ignores the composer's retired compact button without error and records nothing about it", async () => {
    writeLayoutRecordAtVersion(
      {
        statusBar: { placement: "status-bar" },
        composer: { compactButton: "hidden" },
      },
      1,
    );

    const { state } = await relaunchStore();

    expect(JSON.stringify(state().overrides)).not.toContain("compactButton");
    expect(state().overrides.contextUsage).toBeUndefined();
  });
});

/**
 * Versions 2 through 6 were written only by pre-release builds of this store,
 * never shipped, and are deliberately not reused: zustand skips `migrate` when
 * the stored version equals the current one, so reusing one of them would load
 * a development record as-is. Any of them - and any future version this build
 * has never written - resets to the defaults rather than guessing at a shape
 * it never defined.
 */
describe("migrating an unrecognized version resets to the defaults", () => {
  beforeEach(reset);
  afterEach(reset);

  it.each([
    {
      version: 2,
      state: {
        basePreset: "default",
        overrides: {},
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          rail: [
            { kind: "panel", id: "railAgents" },
            { kind: "divider", id: "divider:1" },
            ...DEFAULT_ARRANGEMENT.rail.slice(1),
          ],
          dividerSeq: 1,
        },
      },
    },
    {
      version: 4,
      state: {
        basePreset: "compact",
        overrides: { resourceMonitor: { shown: "hidden" } },
        arrangement: DEFAULT_ARRANGEMENT,
      },
    },
    {
      version: 5,
      state: {
        basePreset: "default",
        overrides: { resourceMonitor: { shown: "hidden", agentRows: true } },
        arrangement: DEFAULT_ARRANGEMENT,
      },
    },
    {
      version: 6,
      state: {
        basePreset: "detailed",
        overrides: { model: { style: "bars" } },
        arrangement: { ...DEFAULT_ARRANGEMENT, taskTabLayout: "shrink" },
      },
    },
    {
      version: 99,
      state: {
        basePreset: "compact",
        overrides: { model: { style: "bars" } },
        arrangement: { ...DEFAULT_ARRANGEMENT, minimapSide: "left" },
      },
    },
  ])(
    "resets a version-$version record to the defaults without throwing, and rewrites it at version 11",
    async ({ version, state }) => {
      await rehydrateFromVersion(state, version);

      expect(getLayoutSnapshot()).toEqual(DEFAULT_LAYOUT_SNAPSHOT);
      expect(storedLayoutVersion()).toBe(11);
    },
  );
});

/**
 * A new install ships tabs at the left edge, the task sidebar on the right
 * with Browsers stacked on Simulators and Git Diff stacked on Pull Requests,
 * File Tree off, and the side strip listing agents; the minimap is on the
 * right, as it was. An install that exists is told apart by
 * what it left behind: a layout record at an earlier version, or, with none, a
 * legacy settings or sidebar record from a build before the layout store. Each
 * of those reads what its record does not say against the EARLIER defaults.
 */
describe("the defaults that changed for a new install only", () => {
  beforeEach(reset);
  afterEach(reset);

  /**
   * The rails earlier builds shipped, as they were stored: raw data naming the
   * Workers panel's `railAgents`, which this build no longer has a region for.
   */
  interface StoredRailEntry {
    readonly kind: "panel" | "stack" | "divider";
    readonly id: string;
  }

  const EARLIER_INSTALL_RAIL: ReadonlyArray<StoredRailEntry> = [
    { kind: "panel", id: "railAgents" },
    { kind: "stack", id: "stack:railAgents+railArtifacts" },
    { kind: "panel", id: "railArtifacts" },
    { kind: "panel", id: "railTerminals" },
    { kind: "panel", id: "railBrowsers" },
    { kind: "panel", id: "railSimulators" },
    { kind: "panel", id: "railGitDiff" },
    { kind: "panel", id: "railPullRequests" },
    { kind: "panel", id: "railFileTree" },
    { kind: "panel", id: "railSharing" },
    { kind: "panel", id: "railComments" },
  ];

  const DESKTOP_V15_RAIL = EARLIER_INSTALL_RAIL.filter(
    (entry) => entry.id !== "railSimulators",
  );
  const VERSION_9_RAIL: ReadonlyArray<StoredRailEntry> = [
    { kind: "panel", id: "railAgents" },
    { kind: "stack", id: "stack:railAgents+railArtifacts" },
    { kind: "panel", id: "railArtifacts" },
    { kind: "panel", id: "railTerminals" },
    { kind: "panel", id: "railBrowsers" },
    {
      kind: "stack",
      id: railStackId(["railBrowsers", "railSimulators"]),
    },
    { kind: "panel", id: "railSimulators" },
    { kind: "panel", id: "railGitDiff" },
    { kind: "stack", id: railStackId(["railGitDiff", "railPullRequests"]) },
    { kind: "panel", id: "railPullRequests" },
    { kind: "panel", id: "railFileTree" },
    { kind: "panel", id: "railSharing" },
    { kind: "panel", id: "railComments" },
  ];

  // The first rail version 9 shipped: Browsers and Simulators alone, with
  // Git Diff stacked on Pull Requests.
  const VERSION_9_FIRST_RAIL: ReadonlyArray<StoredRailEntry> = [
    { kind: "panel", id: "railAgents" },
    { kind: "stack", id: "stack:railAgents+railArtifacts" },
    { kind: "panel", id: "railArtifacts" },
    { kind: "panel", id: "railTerminals" },
    { kind: "panel", id: "railBrowsers" },
    { kind: "panel", id: "railSimulators" },
    { kind: "panel", id: "railGitDiff" },
    { kind: "stack", id: railStackId(["railGitDiff", "railPullRequests"]) },
    { kind: "panel", id: "railPullRequests" },
    { kind: "panel", id: "railFileTree" },
    { kind: "panel", id: "railSharing" },
    { kind: "panel", id: "railComments" },
  ];

  it.each(
    [7, 8, 9, 10].flatMap((version) =>
      [
        EARLIER_INSTALL_RAIL,
        DESKTOP_V15_RAIL,
        VERSION_9_FIRST_RAIL,
        VERSION_9_RAIL,
      ].map((rail) => ({
        version,
        rail,
      })),
    ),
  )(
    "moves the version-$version shipped rail to today's default",
    ({ version, rail }) => {
      const migrated = migrateLayoutPersistedState(
        {
          basePreset: "default",
          overrides: {},
          arrangement: { ...DEFAULT_ARRANGEMENT, rail },
        },
        version,
        { present: false, settings: {}, leftPanel: {} },
      );

      expect(migrated.arrangement.rail).toEqual(DEFAULT_RAIL);
    },
  );

  /** A rail someone arranged: Workers stacked with Terminals, and a divider. */
  const ARRANGED_V10_RAIL: ReadonlyArray<StoredRailEntry> = [
    { kind: "panel", id: "railArtifacts" },
    { kind: "panel", id: "railAgents" },
    { kind: "stack", id: "stack:railAgents+railTerminals" },
    { kind: "panel", id: "railTerminals" },
    { kind: "divider", id: "divider:1" },
    { kind: "panel", id: "railBrowsers" },
    { kind: "panel", id: "railSimulators" },
    { kind: "panel", id: "railGitDiff" },
    { kind: "panel", id: "railPullRequests" },
    { kind: "panel", id: "railFileTree" },
    { kind: "panel", id: "railSharing" },
    { kind: "panel", id: "railComments" },
  ];

  it("keeps an arranged version-10 rail and its hidden panel override while adding the new members, and drops the Workers panel and the stack that named it", () => {
    const migrated = migrateLayoutPersistedState(
      {
        basePreset: "default",
        overrides: { railArtifacts: { shown: "hidden" } },
        arrangement: { ...DEFAULT_ARRANGEMENT, rail: ARRANGED_V10_RAIL },
      },
      10,
      { present: false, settings: {}, leftPanel: {} },
    );

    expect(migrated.arrangement.rail).toEqual([
      { kind: "panel", id: "railBots" },
      { kind: "panel", id: "railArtifacts" },
      { kind: "panel", id: "railTerminals" },
      { kind: "divider", id: "divider:1" },
      { kind: "panel", id: "railBrowsers" },
      { kind: "panel", id: "railSimulators" },
      { kind: "panel", id: "railGitDiff" },
      { kind: "panel", id: "railPullRequests" },
      { kind: "panel", id: "railFileTree" },
      { kind: "panel", id: "railSharing" },
      { kind: "panel", id: "railComments" },
    ]);
    expect(migrated.overrides.railArtifacts).toEqual({ shown: "hidden" });
  });

  it("drops the Workers panel from an arranged rail that had it alone, keeping the order of the rest", () => {
    const migrated = migrateLayoutPersistedState(
      {
        basePreset: "default",
        overrides: {},
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          rail: [
            { kind: "panel", id: "railComments" },
            { kind: "panel", id: "railAgents" },
            { kind: "panel", id: "railTerminals" },
          ],
        },
      },
      10,
      { present: false, settings: {}, leftPanel: {} },
    );

    expect(everyRailPanelId(migrated.arrangement.rail)).toEqual([
      "bots",
      "artifacts",
      "comments",
      "terminals",
      "browsers",
      "simulators",
      "git-diff",
      "pull-requests",
      "file-tree",
      "sharing",
    ]);
    expect(railStacks(migrated.arrangement.rail)).toEqual([]);
  });

  it("migrates an arranged version-10 record once: a second launch reads the same state at version 11", async () => {
    writeLayoutRecordAtVersion(
      {
        basePreset: "default",
        overrides: {},
        arrangement: { ...DEFAULT_ARRANGEMENT, rail: ARRANGED_V10_RAIL },
      },
      10,
    );

    const first = (await relaunchStore()).state();
    const second = (await relaunchStore()).state();

    expect(first.arrangement.rail).not.toEqual(ARRANGED_V10_RAIL);
    expect(second).toEqual(first);
    expect(storedLayoutVersion()).toBe(11);
  });

  /**
   * A rail someone arranged around the Workers panel, as an earlier build
   * stored it: each shape is one the shipped rails are not, so it keeps its
   * own order and stacks and loses only the Workers panel.
   */
  const OWN_PANELS: ReadonlyArray<StoredRailEntry> = [
    { kind: "panel", id: "railArtifacts" },
    { kind: "panel", id: "railTerminals" },
    { kind: "panel", id: "railBrowsers" },
    { kind: "panel", id: "railSimulators" },
    { kind: "panel", id: "railGitDiff" },
    { kind: "panel", id: "railPullRequests" },
    { kind: "panel", id: "railFileTree" },
    { kind: "panel", id: "railSharing" },
    { kind: "panel", id: "railComments" },
  ];
  const WORKERS: StoredRailEntry = { kind: "panel", id: "railAgents" };
  const OWN_PANEL_IDS = [
    "artifacts",
    "terminals",
    "browsers",
    "simulators",
    "git-diff",
    "pull-requests",
    "file-tree",
    "sharing",
    "comments",
  ];
  const GIT_DIFF_PULL_REQUESTS_STACK: StoredRailEntry = {
    kind: "stack",
    id: railStackId(["railGitDiff", "railPullRequests"]),
  };
  const CUSTOMISED_RAILS = [
    {
      shape: "flat",
      rail: [WORKERS, ...OWN_PANELS],
      stacks: [],
    },
    {
      shape: "with Agents moved to the end",
      rail: [...OWN_PANELS, WORKERS],
      stacks: [],
    },
    {
      shape: "with only Git Diff and Pull Requests stacked",
      rail: [
        WORKERS,
        ...OWN_PANELS.flatMap((entry) =>
          entry.id === "railGitDiff"
            ? [entry, GIT_DIFF_PULL_REQUESTS_STACK]
            : [entry],
        ),
      ],
      stacks: [GIT_DIFF_PULL_REQUESTS_STACK],
    },
  ];

  it.each(
    [7, 8, 9, 10].flatMap((version) =>
      CUSTOMISED_RAILS.map((customised) => ({ version, ...customised })),
    ),
  )(
    "keeps a version-$version rail $shape that names the Workers panel, and drops only that panel",
    async ({ version, rail, stacks }) => {
      const arrangement = { ...DEFAULT_ARRANGEMENT, rail };
      const stored = {
        7: v15Arrangement({ rail: rail as never }),
        8: v8Arrangement({ rail: rail as never }),
        9: arrangement,
        10: arrangement,
      }[version];
      writeLayoutRecordAtVersion(
        { basePreset: "default", overrides: {}, arrangement: stored },
        version,
      );

      const { state } = await relaunchStore();
      const loaded = state().arrangement.rail;

      expect(loaded).not.toEqual(DEFAULT_RAIL);
      expect(
        everyRailPanelId(loaded).filter((id) => OWN_PANEL_IDS.includes(id)),
      ).toEqual(OWN_PANEL_IDS);
      expect(everyRailPanelId(loaded)).not.toContain("chats");
      expect(everyRailPanelId(loaded)).not.toContain("threads");
      expect(everyRailPanelId(loaded)).toContain("bots");
      expect(railStacks(loaded)).toEqual(stacks);
    },
  );

  describe("the context usage style a stored record carries into the gauge Default", () => {
    function styleAfterRelaunch(state: LayoutSnapshot): unknown {
      return effectiveLayoutValues(state.basePreset, state.overrides)
        .contextUsage.style;
    }

    it.each([
      { version: 10, label: "version-10" },
      { version: LAYOUT_VERSION, label: "current-version" },
    ])(
      "keeps a text style picked in a $label record, and draws it as text",
      async ({ version }) => {
        writeLayoutRecordAtVersion(
          {
            basePreset: "default",
            overrides: { contextUsage: { style: "text" } },
            arrangement: DEFAULT_ARRANGEMENT,
          },
          version,
        );

        const state = (await relaunchStore()).state();

        expect(state.overrides.contextUsage).toEqual({ style: "text" });
        expect(styleAfterRelaunch(state)).toBe("text");
      },
    );

    it("still moves a version-10 shipped rail to today's default beside a kept text style", async () => {
      writeLayoutRecordAtVersion(
        {
          basePreset: "default",
          overrides: { contextUsage: { style: "text" } },
          arrangement: { ...DEFAULT_ARRANGEMENT, rail: VERSION_9_RAIL },
        },
        10,
      );

      const state = (await relaunchStore()).state();

      expect(state.overrides.contextUsage).toEqual({ style: "text" });
      expect(state.arrangement.rail).toEqual(DEFAULT_RAIL);
    });

    it.each([
      { version: 10, label: "version-10" },
      { version: LAYOUT_VERSION, label: "current-version" },
    ])(
      "draws the gauge alone for a $label record with no style pick",
      async ({ version }) => {
        writeLayoutRecordAtVersion(
          {
            basePreset: "default",
            overrides: {},
            arrangement: DEFAULT_ARRANGEMENT,
          },
          version,
        );

        const state = (await relaunchStore()).state();

        expect(state.overrides.contextUsage).toBeUndefined();
        expect(styleAfterRelaunch(state)).toBe("ring-only");
      },
    );
  });

  /** The arrangement fields a pre-change install holds, whatever else its record says. */
  const EARLIER_INSTALL_FIELDS: Partial<LayoutSnapshot["arrangement"]> = {
    tabStripPlacement: "top",
    sidebarSide: "left",
    minimapSide: "right",
    sidebarStartCollapsed: false,
  };

  function expectEarlierInstall(state: LayoutSnapshot): void {
    expect(state.arrangement).toMatchObject({
      ...EARLIER_INSTALL_FIELDS,
      showWorkers: false,
      botsOrdering: null,
    });
    expect(state.arrangement.rail).toEqual(DEFAULT_RAIL);
    expect(fileTreeShown(state)).toBe("shown");
  }

  function fileTreeShown(state: LayoutSnapshot): string {
    return effectiveLayoutValues(state.basePreset, state.overrides).railFileTree
      .shown;
  }

  /** What a v1.5.x record wrote: this build's shape minus `sidebarStartCollapsed`, on the defaults of that build. */
  function v15Arrangement(
    patch: Partial<LayoutSnapshot["arrangement"]>,
  ): Record<string, unknown> {
    const arrangement: Record<string, unknown> = {
      ...DEFAULT_ARRANGEMENT,
      ...EARLIER_INSTALL_FIELDS,
      rail: EARLIER_INSTALL_RAIL,
      ...patch,
    };
    delete arrangement.sidebarStartCollapsed;
    delete arrangement.showWorkers;
    delete arrangement.botsOrdering;
    return arrangement;
  }

  /** What an unreleased version-8 record wrote: v1.5.x's shape plus `sidebarStartCollapsed`. */
  function v8Arrangement(
    patch: Partial<LayoutSnapshot["arrangement"]>,
  ): Record<string, unknown> {
    return {
      ...v15Arrangement(patch),
      sidebarStartCollapsed: patch.sidebarStartCollapsed ?? false,
    };
  }

  it("gives a fresh install - no layout record, no legacy record - the shipped defaults and no overrides", async () => {
    const { state } = await relaunchStore();

    expect(state()).toEqual(DEFAULT_LAYOUT_SNAPSHOT);
    expect(state().overrides).toEqual({});
    expect(state().arrangement).toMatchObject({
      tabStripPlacement: "left",
      minimapSide: "right",
      sidebarSide: "right",
      sidebarStartCollapsed: false,
    });
    expect(railStacks(state().arrangement.rail)).toEqual([
      { kind: "stack", id: "stack:railBots+railArtifacts" },
      { kind: "stack", id: "stack:railBrowsers+railSimulators" },
      { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
    ]);
    expect(fileTreeShown(state())).toBe("hidden");
    expect(storedLayoutVersion()).toBe(11);
  });

  it("keeps the left-hand panel a stored record holds, whether picked or written while it was the default", async () => {
    writeLayoutRecord({
      basePreset: "default",
      overrides: {},
      arrangement: { ...DEFAULT_ARRANGEMENT, sidebarSide: "left" },
    });

    const { state } = await relaunchStore();

    expect(state().arrangement.sidebarSide).toBe("left");
  });

  it.each([
    {
      name: "a version-0 launch beside a legacy settings record",
      seed: () => {
        writeSettingsRecord({});
      },
    },
    {
      name: "a version-0 launch beside a legacy sidebar record",
      seed: () => {
        writeLeftPanelRecord({});
      },
    },
    {
      name: "a version-1 record",
      seed: () => {
        writeLayoutRecordAtVersion({ statusBar: {}, composer: {} }, 1);
      },
    },
  ])(
    "keeps $name on top tabs, the left sidebar, the right minimap, one stack and File Tree shown",
    async ({ seed }) => {
      seed();

      const { state } = await relaunchStore();

      expectEarlierInstall(state());
      expect(storedLayoutVersion()).toBe(11);
    },
  );

  it.each([
    {
      name: "a version-0 launch beside a legacy settings record",
      seed: () => {
        writeSettingsRecord({ chatTurnMinimapSide: "hide" });
      },
    },
    {
      name: "a version-1 record",
      seed: () => {
        writeLayoutRecordAtVersion({ statusBar: {}, composer: {} }, 1);
        writeSettingsRecord({ chatTurnMinimapSide: "hide" });
      },
    },
  ])(
    "keeps the minimap hidden and on the right for $name",
    async ({ seed }) => {
      seed();

      const { state } = await relaunchStore();

      expect(state().overrides.minimap).toEqual({ shown: "hidden" });
      expect(state().arrangement.minimapSide).toBe("right");
    },
  );

  it.each([
    {
      name: "a version-0 launch beside a legacy sidebar record",
      seed: () => {
        writeLeftPanelRecord({
          panelVisibilityOverrideById: { "file-tree": false },
        });
      },
    },
    {
      name: "a version-1 record",
      seed: () => {
        writeLayoutRecordAtVersion({ statusBar: {}, composer: {} }, 1);
        writeLeftPanelRecord({
          panelVisibilityOverrideById: { "file-tree": false },
        });
      },
    },
  ])(
    "keeps File Tree hidden when the legacy record hid it: $name",
    async ({ seed }) => {
      seed();

      const { state } = await relaunchStore();

      expect(fileTreeShown(state())).toBe("hidden");
    },
  );

  it("reads a version-7 record's absent sidebarStartCollapsed as off, its File Tree as shown, and the rest of it as written", async () => {
    writeLayoutRecordAtVersion(
      {
        basePreset: "compact",
        overrides: { model: { style: "bars" } },
        arrangement: v15Arrangement({ minimapSide: "left" }),
      },
      7,
    );

    const { state } = await relaunchStore();

    expect(state().basePreset).toBe("compact");
    expect(state().overrides).toEqual({
      model: { style: "bars" },
      ...FILE_TREE_SHOWN,
    });
    expect(state().arrangement).toMatchObject({
      ...EARLIER_INSTALL_FIELDS,
      minimapSide: "left",
    });
    expect(storedLayoutVersion()).toBe(11);
  });

  it("keeps a version-8 record's own arrangement and gives it File Tree shown", async () => {
    writeLayoutRecordAtVersion(
      {
        basePreset: "default",
        overrides: {},
        arrangement: v8Arrangement({
          sidebarStartCollapsed: true,
        }),
      },
      8,
    );

    const { state } = await relaunchStore();

    expect(state().arrangement).toMatchObject({
      ...EARLIER_INSTALL_FIELDS,
      sidebarStartCollapsed: true,
    });
    expect(state().arrangement.rail).toEqual(DEFAULT_RAIL);
    expect(state().overrides).toEqual(FILE_TREE_SHOWN);
    expect(storedLayoutVersion()).toBe(11);
  });

  it.each([7, 8])(
    "keeps File Tree hidden when a version-%i record's overrides hid it",
    async (version) => {
      writeLayoutRecordAtVersion(
        {
          basePreset: "default",
          overrides: { railFileTree: { shown: "hidden" } },
          arrangement: version === 7 ? v15Arrangement({}) : v8Arrangement({}),
        },
        version,
      );

      const { state } = await relaunchStore();

      expect(state().overrides).toEqual({ railFileTree: { shown: "hidden" } });
      expect(fileTreeShown(state())).toBe("hidden");
    },
  );

  it("leaves File Tree hidden on a version-9 record that has no override for it: the guard does not run on a current record", async () => {
    writeLayoutRecordAtVersion(
      {
        basePreset: "default",
        overrides: {},
        arrangement: DEFAULT_ARRANGEMENT,
      },
      9,
    );

    const { state } = await relaunchStore();

    expect(state().overrides).toEqual({});
    expect(fileTreeShown(state())).toBe("hidden");
    expect(state().arrangement).toEqual(DEFAULT_ARRANGEMENT);
  });

  it("keeps a version-7 record's own picks: a vertical strip at the right, the pair unstacked", async () => {
    writeLayoutRecordAtVersion(
      {
        basePreset: "default",
        overrides: {},
        arrangement: v15Arrangement({
          tabStripPlacement: "right",
          rail: DEFAULT_ARRANGEMENT.rail.filter(
            (entry) => entry.kind === "panel",
          ),
        }),
      },
      7,
    );

    const { state } = await relaunchStore();

    expect(state().arrangement.tabStripPlacement).toBe("right");
    expect(state().arrangement.sidebarStartCollapsed).toBe(false);
    expect(railStacks(state().arrangement.rail)).toEqual([]);
  });

  it("keeps a current record's own sidebarStartCollapsed, whichever way it says", async () => {
    await rehydrateFrom({
      basePreset: "default",
      overrides: {},
      arrangement: { ...DEFAULT_ARRANGEMENT, sidebarStartCollapsed: true },
    });

    expect(getLayoutSnapshot().arrangement.sidebarStartCollapsed).toBe(true);
  });

  it("reads an invalid stored Bots ordering as Custom", async () => {
    await rehydrateFrom({
      basePreset: "default",
      overrides: {},
      arrangement: {
        ...DEFAULT_ARRANGEMENT,
        botsOrdering: { field: "priority", direction: "sideways" },
      },
    });

    expect(getLayoutSnapshot().arrangement.botsOrdering).toBeNull();
  });

  it("keeps the worker setting across presets", async () => {
    await rehydrateFrom({
      basePreset: "default",
      overrides: {},
      arrangement: {
        ...DEFAULT_ARRANGEMENT,
        showWorkers: true,
        botsOrdering: { field: "name", direction: "asc" },
      },
    });

    useLayoutStore.getState().applyPreset("compact");
    expect(getLayoutSnapshot().arrangement.showWorkers).toBe(true);
    expect(getLayoutSnapshot().arrangement.botsOrdering).toEqual({
      field: "name",
      direction: "asc",
    });
  });

  it("reads the stored title buttons in the menu's order, without one this build does not know", async () => {
    await rehydrateFrom({
      basePreset: "default",
      overrides: {},
      arrangement: {
        ...DEFAULT_ARRANGEMENT,
        taskTitleActions: ["cleanUpWorktrees", "usage", "dashboard"],
      },
    });
    expect(getLayoutSnapshot().arrangement.taskTitleActions).toEqual([
      "dashboard",
      "cleanUpWorktrees",
    ]);

    // Applying a preset keeps them.
    useLayoutStore.getState().applyPreset("compact");
    expect(getLayoutSnapshot().arrangement.taskTitleActions).toEqual([
      "dashboard",
      "cleanUpWorktrees",
    ]);
  });

  it("reads a record from before the title buttons as none chosen", async () => {
    const arrangement: Record<string, unknown> = { ...DEFAULT_ARRANGEMENT };
    delete arrangement.taskTitleActions;
    await rehydrateFrom({ basePreset: "default", overrides: {}, arrangement });

    expect(getLayoutSnapshot().arrangement.taskTitleActions).toEqual([]);
  });

  it("migrates a former schema-order usageProviders list saved alongside an unrelated edit on upgrade, while preserving custom orders", async () => {
    const legacySchemaOrder = rateLimitCapableProviderIdSchema.options;
    writeLayoutRecordAtVersion(
      {
        basePreset: "default",
        overrides: {},
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          sidebarSide: "left",
          usageProviders: legacySchemaOrder,
        },
      },
      9,
    );

    const upgraded = await relaunchStore();
    expect(upgraded.state().arrangement.usageProviders).toEqual(
      USAGE_PROVIDER_IDS,
    );
    expect(upgraded.state().arrangement.sidebarSide).toBe("left");
    expect(fileTreeShown(upgraded.state())).toBe("hidden");
    expect(storedLayoutVersion()).toBe(11);

    // Earlier shorter prefix without antigravity/kimi also migrates to canonical order.
    reset();
    writeLayoutRecordAtVersion(
      {
        basePreset: "default",
        overrides: {},
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          usageProviders: legacySchemaOrder.filter(
            (id) => id !== "antigravity" && id !== "kimi",
          ),
        },
      },
      8,
    );
    const upgradedShort = await relaunchStore();
    expect(upgradedShort.state().arrangement.usageProviders).toEqual(
      USAGE_PROVIDER_IDS,
    );

    // A genuinely customized v9 order (e.g., opencode moved ahead of openrouter) survives.
    const customOrder = [
      "codex",
      "claude-code",
      "opencode",
      "openrouter",
      "kilocode",
      "grok",
      "huggingface",
      "cursor",
      "antigravity",
      "kimi",
    ] as const;
    reset();
    writeLayoutRecordAtVersion(
      {
        basePreset: "default",
        overrides: {},
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          usageProviders: customOrder,
        },
      },
      9,
    );
    const upgradedCustom = await relaunchStore();
    expect(upgradedCustom.state().arrangement.usageProviders).toEqual(
      customOrder,
    );

    // An explicit v10 record saved in the old schema order stays as saved.
    reset();
    writeLayoutRecordAtVersion(
      {
        basePreset: "default",
        overrides: {},
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          usageProviders: legacySchemaOrder,
        },
      },
      10,
    );
    const currentSchemaOrder = await relaunchStore();
    expect(currentSchemaOrder.state().arrangement.usageProviders).toEqual(
      legacySchemaOrder,
    );
  });
});
