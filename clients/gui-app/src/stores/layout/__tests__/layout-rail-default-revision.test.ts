import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRailEntries } from "@/lib/layout/arrangement-persist";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { layoutChanges, resetWouldChange } from "@/lib/layout/layout-diff";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import { DEFAULT_RAIL, normalizeRail, type RailEntry } from "@/lib/layout/rail";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  getLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";

type StoredRailEntry = { readonly kind: string; readonly id: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const LAYOUT_KEY = persistKey(STORE_KEYS.layout);
const OLD_VERSION_11_RAIL: ReadonlyArray<RailEntry> = [
  { kind: "panel", id: "railBots" },
  { kind: "stack", id: "stack:railBots+railArtifacts" },
  { kind: "panel", id: "railArtifacts" },
  { kind: "panel", id: "railTerminals" },
  { kind: "stack", id: "stack:railTerminals+railBrowsers+railSimulators" },
  { kind: "panel", id: "railBrowsers" },
  { kind: "panel", id: "railSimulators" },
  { kind: "panel", id: "railGitDiff" },
  { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
  { kind: "panel", id: "railPullRequests" },
  { kind: "panel", id: "railFileTree" },
  { kind: "panel", id: "railSharing" },
  { kind: "panel", id: "railComments" },
];

function recordState(
  rail: ReadonlyArray<unknown>,
  fields: {
    readonly basePreset?: "default";
    readonly overrides?: {
      readonly railBrowsers?: { readonly shown: "hidden" };
    };
    readonly railDefaultRevision?: number;
  },
) {
  return {
    basePreset: "default",
    overrides: {},
    ...fields,
    arrangement: { ...DEFAULT_ARRANGEMENT, rail },
  };
}

function writeLayoutRecordAtVersion(state: unknown, version: number): void {
  window.localStorage.setItem(LAYOUT_KEY, JSON.stringify({ state, version }));
}

function storedRecord(): { version: number; state: Record<string, unknown> } {
  const raw = window.localStorage.getItem(LAYOUT_KEY);
  if (raw === null) throw new Error("Expected a stored layout record");
  const parsed: unknown = JSON.parse(raw);
  if (
    !isRecord(parsed) ||
    typeof parsed.version !== "number" ||
    !isRecord(parsed.state)
  ) {
    throw new Error("Expected a versioned layout record");
  }
  return { version: parsed.version, state: parsed.state };
}

async function rehydrateStored(state: unknown, version: number): Promise<void> {
  writeLayoutRecordAtVersion(state, version);
  await useLayoutStore.persist.rehydrate();
}

async function reloadStore(): Promise<{
  readonly snapshot: LayoutSnapshot;
  readonly revision: number;
  readonly railBeforeDefault: ReadonlyArray<RailEntry> | null;
}> {
  vi.resetModules();
  const module = await import("@/stores/layout/layout-store");
  return {
    snapshot: module.getLayoutSnapshot(),
    revision: module.useLayoutStore.getState().railDefaultRevision,
    railBeforeDefault: module.useLayoutStore.getState().railBeforeDefault,
  };
}

function reset(): void {
  window.localStorage.clear();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
}

describe("layout rail default revision", () => {
  beforeEach(reset);
  afterEach(reset);

  it("moves a v11 shipped rail on read, writes the revision only on edit, and reloads", async () => {
    const original = JSON.stringify({
      state: recordState(OLD_VERSION_11_RAIL, {}),
      version: 11,
    });
    window.localStorage.setItem(LAYOUT_KEY, original);
    await useLayoutStore.persist.rehydrate();

    const moved: LayoutSnapshot = getLayoutSnapshot();
    expect(moved.arrangement.rail).toEqual(DEFAULT_RAIL);
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBe(original);
    expect(useLayoutStore.getState().railDefaultRevision).toBe(0);
    expect(useLayoutStore.getState().railBeforeDefault).toEqual(
      OLD_VERSION_11_RAIL,
    );

    expect(layoutChanges(moved).arrangement).not.toContainEqual(
      expect.objectContaining({ kind: "order", group: "rail" }),
    );
    expect(resetWouldChange(moved)).toBe(false);

    const old: LayoutSnapshot = {
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: { ...DEFAULT_ARRANGEMENT, rail: OLD_VERSION_11_RAIL },
    };
    expect(layoutChanges(old).arrangement).toContainEqual(
      expect.objectContaining({ kind: "order", group: "rail" }),
    );
    expect(resetWouldChange(old)).toBe(true);

    useLayoutStore.getState().setArrangement({ ...moved.arrangement });
    const saved = storedRecord();
    expect(saved.version).toBe(11);
    expect(saved.state.railDefaultRevision).toBe(1);
    expect(saved.state.arrangement).toEqual(moved.arrangement);
    expect(useLayoutStore.getState().railBeforeDefault).toBeNull();
    expect(useLayoutStore.getState().railDefaultRevision).toBe(1);

    const second = await reloadStore();
    expect(second.snapshot).toEqual(moved);
    expect(second.revision).toBe(1);
    expect(second.railBeforeDefault).toBeNull();
  });

  it("moves the old rail even when the stored copy lists retired panels", async () => {
    const legacyRail: ReadonlyArray<StoredRailEntry> = [
      ...OLD_VERSION_11_RAIL,
      { kind: "panel", id: "railAgents" },
      { kind: "panel", id: "railThreads" },
      { kind: "panel", id: "railSkills" },
    ];
    await rehydrateStored(recordState(legacyRail, {}), 11);
    expect(getLayoutSnapshot().arrangement.rail).toEqual(DEFAULT_RAIL);
    expect(useLayoutStore.getState().railDefaultRevision).toBe(0);
    expect(useLayoutStore.getState().railBeforeDefault).toEqual(
      OLD_VERSION_11_RAIL,
    );
  });

  it.each([1, 2])(
    "keeps a deliberately recreated old rail at revision %i through write and reload",
    async (revision) => {
      await rehydrateStored(
        recordState(OLD_VERSION_11_RAIL, { railDefaultRevision: revision }),
        11,
      );
      expect(getLayoutSnapshot().arrangement.rail).toEqual(OLD_VERSION_11_RAIL);
      expect(useLayoutStore.getState().railDefaultRevision).toBe(revision);
      expect(useLayoutStore.getState().railBeforeDefault).toBeNull();

      useLayoutStore
        .getState()
        .setArrangement({ ...getLayoutSnapshot().arrangement });
      const saved = storedRecord();
      expect(saved.state.arrangement).toEqual(getLayoutSnapshot().arrangement);
      expect(saved.state.railDefaultRevision).toBe(1);
      expect(useLayoutStore.getState().railDefaultRevision).toBe(1);
      expect(useLayoutStore.getState().railBeforeDefault).toBeNull();
      const second = await reloadStore();
      expect(second.snapshot.arrangement.rail).toEqual(OLD_VERSION_11_RAIL);
    },
  );

  it("keeps every field in a custom v11 layout and records the applied revision on write", async () => {
    const customRail: ReadonlyArray<RailEntry> = [
      { kind: "panel", id: "railSharing" },
      { kind: "panel", id: "railBots" },
      { kind: "stack", id: "stack:railBots+railArtifacts" },
      { kind: "panel", id: "railArtifacts" },
      { kind: "panel", id: "railTerminals" },
      { kind: "stack", id: "stack:railTerminals+railBrowsers" },
      { kind: "panel", id: "railBrowsers" },
      { kind: "divider", id: "divider:3" },
      { kind: "panel", id: "railSimulators" },
      { kind: "panel", id: "railGitDiff" },
      { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
      { kind: "panel", id: "railPullRequests" },
      { kind: "panel", id: "railFileTree" },
      { kind: "panel", id: "railComments" },
    ];
    const originalState = {
      ...recordState(customRail, {
        overrides: { railBrowsers: { shown: "hidden" } },
      }),
      arrangement: {
        ...DEFAULT_ARRANGEMENT,
        rail: customRail,
        dividerSeq: 3,
        sidebarSide: "right" as const,
        tabStripPlacement: "top" as const,
      },
    };
    const expectedSnapshot: LayoutSnapshot = {
      basePreset: "default",
      overrides: { railBrowsers: { shown: "hidden" } },
      arrangement: originalState.arrangement,
    };

    await rehydrateStored(originalState, 11);
    expect(getLayoutSnapshot()).toEqual(expectedSnapshot);
    expect(useLayoutStore.getState().railDefaultRevision).toBe(0);
    expect(useLayoutStore.getState().railBeforeDefault).toBeNull();

    useLayoutStore
      .getState()
      .setArrangement({ ...expectedSnapshot.arrangement });
    expect(storedRecord()).toEqual({
      version: 11,
      state: { ...originalState, railDefaultRevision: 1 },
    });
    expect(useLayoutStore.getState().railDefaultRevision).toBe(1);
    expect(useLayoutStore.getState().railBeforeDefault).toBeNull();
    const second = await reloadStore();
    expect(second.snapshot).toEqual(expectedSnapshot);
    expect(second.revision).toBe(1);
    expect(second.railBeforeDefault).toBeNull();
  });

  const formerDefaults: Partial<
    Readonly<Record<number, ReadonlyArray<StoredRailEntry>>>
  > = {
    7: [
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
    ],
    8: [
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
    ],
    9: [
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
    ],
    10: [
      { kind: "panel", id: "railAgents" },
      { kind: "stack", id: "stack:railAgents+railArtifacts" },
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
    ],
  };

  it.each([7, 8, 9, 10])(
    "moves v%i shipped rails and keeps arranged rails through the store",
    async (version) => {
      const formerDefault = formerDefaults[version];
      if (formerDefault === undefined) throw new Error("Missing former rail");
      await rehydrateStored(recordState(formerDefault, {}), version);
      expect(getLayoutSnapshot().arrangement.rail).toEqual(DEFAULT_RAIL);

      const arranged = [...formerDefault, { kind: "divider", id: "divider:3" }];
      await rehydrateStored(
        {
          ...recordState(arranged, {}),
          arrangement: {
            ...DEFAULT_ARRANGEMENT,
            rail: arranged,
            dividerSeq: 3,
          },
        },
        version,
      );
      expect(getLayoutSnapshot().arrangement.rail).toEqual(
        normalizeRail(readRailEntries(arranged)),
      );
    },
  );
});
