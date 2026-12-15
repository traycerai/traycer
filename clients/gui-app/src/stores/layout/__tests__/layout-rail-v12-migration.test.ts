import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { readRailEntries } from "@/lib/layout/arrangement-persist";
import { layoutChanges, resetWouldChange } from "@/lib/layout/layout-diff";
import { DEFAULT_RAIL, normalizeRail, type RailEntry } from "@/lib/layout/rail";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import { migrateLayoutPersistedState } from "@/stores/layout/layout-persisted";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  getLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";

type StoredRailEntry = {
  readonly kind: string;
  readonly id: string;
};

const VERSION_12_DEFAULT_RAIL: ReadonlyArray<RailEntry> = [
  { kind: "panel", id: "railBots" },
  { kind: "stack", id: "stack:railBots+railArtifacts" },
  { kind: "panel", id: "railArtifacts" },
  { kind: "panel", id: "railTerminals" },
  { kind: "panel", id: "railBrowsers" },
  { kind: "stack", id: "stack:railBrowsers+railSimulators" },
  { kind: "panel", id: "railSimulators" },
  { kind: "panel", id: "railGitDiff" },
  { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
  { kind: "panel", id: "railPullRequests" },
  { kind: "panel", id: "railFileTree" },
  { kind: "panel", id: "railSharing" },
  { kind: "panel", id: "railComments" },
];

const OLD_VERSION_11_RAIL: ReadonlyArray<RailEntry> = [
  { kind: "panel", id: "railBots" },
  { kind: "stack", id: "stack:railBots+railArtifacts" },
  { kind: "panel", id: "railArtifacts" },
  { kind: "panel", id: "railTerminals" },
  {
    kind: "stack",
    id: "stack:railTerminals+railBrowsers+railSimulators",
  },
  { kind: "panel", id: "railBrowsers" },
  { kind: "panel", id: "railSimulators" },
  { kind: "panel", id: "railGitDiff" },
  { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
  { kind: "panel", id: "railPullRequests" },
  { kind: "panel", id: "railFileTree" },
  { kind: "panel", id: "railSharing" },
  { kind: "panel", id: "railComments" },
];

function storedState(rail: ReadonlyArray<unknown>): Record<string, unknown> {
  return {
    basePreset: "default",
    overrides: {},
    arrangement: { ...DEFAULT_ARRANGEMENT, rail },
  };
}

function migrate(
  rail: ReadonlyArray<unknown>,
  version: number,
): LayoutSnapshot {
  return migrateLayoutPersistedState(storedState(rail), version, {
    present: false,
    settings: {},
    leftPanel: {},
  });
}

const LAYOUT_KEY = persistKey(STORE_KEYS.layout);

function writeLayoutRecordAtVersion(state: unknown, version: number): void {
  window.localStorage.setItem(LAYOUT_KEY, JSON.stringify({ state, version }));
}

async function rehydrateStored(
  rail: ReadonlyArray<unknown>,
  version: number,
): Promise<LayoutSnapshot> {
  writeLayoutRecordAtVersion(storedState(rail), version);
  await useLayoutStore.persist.rehydrate();
  return getLayoutSnapshot();
}

describe("version 12 rail migration", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  it("moves an untouched version-11 rail to the new default", () => {
    expect(migrate(OLD_VERSION_11_RAIL, 11).arrangement.rail).toEqual(
      VERSION_12_DEFAULT_RAIL,
    );
  });

  it("recognizes the earlier version-11 rail with legacy panels that reading drops", () => {
    const legacyPanels: ReadonlyArray<StoredRailEntry> = [
      ...OLD_VERSION_11_RAIL,
      { kind: "panel", id: "railAgents" },
      { kind: "panel", id: "railThreads" },
      { kind: "panel", id: "railSkills" },
    ];

    expect(migrate(legacyPanels, 11).arrangement.rail).toEqual(
      VERSION_12_DEFAULT_RAIL,
    );
  });

  it("keeps a version-11 rail with a divider exactly as stored", () => {
    const arranged: ReadonlyArray<RailEntry> = [
      ...OLD_VERSION_11_RAIL,
      { kind: "divider", id: "divider:1" },
    ];

    expect(migrate(arranged, 11).arrangement.rail).toEqual(arranged);
  });

  it("keeps a version-11 rail with Terminals unstacked", () => {
    const arranged = OLD_VERSION_11_RAIL.filter(
      (entry) => entry.id !== "stack:railTerminals+railBrowsers+railSimulators",
    );

    expect(migrate(arranged, 11).arrangement.rail).toEqual(arranged);
  });

  it.each([7, 8, 9, 10])(
    "moves an untouched version-%i rail to the current default",
    (version) => {
      const formerDefault: ReadonlyArray<StoredRailEntry> = [
        { kind: "panel", id: "railAgents" },
        { kind: "stack", id: "stack:railAgents+railArtifacts" },
        { kind: "panel", id: "railArtifacts" },
        { kind: "panel", id: "railTerminals" },
        { kind: "panel", id: "railBrowsers" },
        ...(version === 10
          ? [
              { kind: "stack", id: "stack:railBrowsers+railSimulators" },
              { kind: "panel", id: "railSimulators" },
            ]
          : [{ kind: "panel", id: "railSimulators" }]),
        { kind: "panel", id: "railGitDiff" },
        ...(version >= 9
          ? [{ kind: "stack", id: "stack:railGitDiff+railPullRequests" }]
          : []),
        { kind: "panel", id: "railPullRequests" },
        { kind: "panel", id: "railFileTree" },
        { kind: "panel", id: "railSharing" },
        { kind: "panel", id: "railComments" },
      ];

      expect(migrate(formerDefault, version).arrangement.rail).toEqual(
        DEFAULT_RAIL,
      );
    },
  );

  it("keeps an arranged version-10 rail", () => {
    const arranged: ReadonlyArray<StoredRailEntry> = [
      { kind: "panel", id: "railAgents" },
      { kind: "stack", id: "stack:railAgents+railArtifacts" },
      { kind: "panel", id: "railArtifacts" },
      { kind: "panel", id: "railTerminals" },
      { kind: "panel", id: "railBrowsers" },
      { kind: "panel", id: "railSimulators" },
      { kind: "panel", id: "railGitDiff" },
      { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
      { kind: "panel", id: "railPullRequests" },
      { kind: "panel", id: "railFileTree" },
      { kind: "panel", id: "railSharing" },
      { kind: "panel", id: "railComments" },
      { kind: "divider", id: "divider:1" },
    ];

    expect(migrate(arranged, 10).arrangement.rail).toEqual(
      normalizeRail(readRailEntries(arranged)),
    );
  });

  it("rehydrates a version-12 old rail without migration", async () => {
    const snapshot = await rehydrateStored(OLD_VERSION_11_RAIL, 12);

    expect(snapshot.arrangement.rail).toEqual(
      normalizeRail(OLD_VERSION_11_RAIL),
    );
  });

  it("rehydrates an untouched version-11 old rail to the new default", async () => {
    const snapshot = await rehydrateStored(OLD_VERSION_11_RAIL, 11);

    expect(snapshot.arrangement.rail).toEqual(VERSION_12_DEFAULT_RAIL);
  });

  it("makes the migrated default rail invisible to the layout change list and reset", () => {
    const snapshot = migrate(OLD_VERSION_11_RAIL, 11);

    expect(snapshot.basePreset).toBe("default");
    expect(snapshot.overrides).toEqual({});
    expect(layoutChanges(snapshot).arrangement).not.toContainEqual(
      expect.objectContaining({ kind: "order", group: "rail" }),
    );
    expect(resetWouldChange(snapshot)).toBe(false);

    const oldRailSnapshot: LayoutSnapshot = {
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: { ...DEFAULT_ARRANGEMENT, rail: OLD_VERSION_11_RAIL },
    };
    expect(layoutChanges(oldRailSnapshot).arrangement).toContainEqual(
      expect.objectContaining({ kind: "order", group: "rail" }),
    );
    expect(resetWouldChange(oldRailSnapshot)).toBe(true);
  });
});
