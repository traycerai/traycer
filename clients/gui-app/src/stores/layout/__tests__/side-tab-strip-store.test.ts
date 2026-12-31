import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MAX_WIDTH_PX,
  SIDE_STRIP_MIN_WIDTH_PX,
  SIDE_STRIP_TITLE_ROW_DEFAULT_WIDTH_PX,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  useSideStripCollapsed,
  useSideStripWidthPx,
  useSideTabStripStore,
} from "@/stores/layout/side-tab-strip-store";

const KEY = persistKey(STORE_KEYS.sideTabStrip);

function writeRecord(state: unknown): void {
  window.localStorage.setItem(KEY, JSON.stringify({ state, version: 1 }));
}

function snapshot(): { widthPx: number; collapsed: boolean } {
  const { widthPx, collapsed } = useSideTabStripStore.getState();
  return { widthPx, collapsed };
}

beforeEach(() => {
  window.localStorage.clear();
  useSideTabStripStore.setState({
    widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
    mobileWidthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
    collapsed: false,
    dragCollapsed: null,
    groupBy: "none",
    sectionOrderByGroup: { none: [], kind: [], ownership: [], environment: [] },
    foldedSectionKeys: [],
  });
});

afterEach(() => {
  window.localStorage.clear();
  useSideTabStripStore.setState({
    widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
    mobileWidthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
    collapsed: false,
    dragCollapsed: null,
    groupBy: "none",
    sectionOrderByGroup: { none: [], kind: [], ownership: [], environment: [] },
    foldedSectionKeys: [],
  });
});

describe("writes", () => {
  it.each([
    { name: "keeps a width inside the range", widthPx: 300, stored: 300 },
    {
      name: "clamps to the minimum",
      widthPx: 100,
      stored: SIDE_STRIP_MIN_WIDTH_PX,
    },
    {
      name: "clamps to the maximum",
      widthPx: 900,
      stored: SIDE_STRIP_MAX_WIDTH_PX,
    },
    {
      name: "resolves NaN to the default",
      widthPx: Number.NaN,
      stored: SIDE_STRIP_DEFAULT_WIDTH_PX,
    },
    {
      name: "resolves Infinity to the default",
      widthPx: Number.POSITIVE_INFINITY,
      stored: SIDE_STRIP_DEFAULT_WIDTH_PX,
    },
  ])("setWidthPx $name", ({ widthPx, stored }) => {
    useSideTabStripStore.getState().setWidthPx(widthPx);
    expect(useSideTabStripStore.getState().widthPx).toBe(stored);
  });

  it("opens at the title row's default under the traffic lights only until a resize, and again after a reset", () => {
    useSideTabStripStore.getState().resetWidth();
    const { result } = renderHook(() => ({
      underLights: useSideStripWidthPx(true),
      elsewhere: useSideStripWidthPx(false),
    }));
    const unresized = {
      underLights: SIDE_STRIP_TITLE_ROW_DEFAULT_WIDTH_PX,
      elsewhere: SIDE_STRIP_DEFAULT_WIDTH_PX,
    };
    expect(result.current).toEqual(unresized);

    // The other default, chosen by hand, stands.
    act(() => {
      useSideTabStripStore.getState().setWidthPx(SIDE_STRIP_DEFAULT_WIDTH_PX);
    });
    expect(result.current).toEqual({
      underLights: SIDE_STRIP_DEFAULT_WIDTH_PX,
      elsewhere: SIDE_STRIP_DEFAULT_WIDTH_PX,
    });

    act(() => {
      useSideTabStripStore.getState().resetWidth();
    });
    expect(result.current).toEqual(unresized);
  });

  it("persists width and collapsed state", () => {
    useSideTabStripStore.getState().setWidthPx(320);
    useSideTabStripStore.getState().setCollapsed(true);
    const stored: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "");
    expect(stored).toMatchObject({ state: { widthPx: 320, collapsed: true } });
  });
});

describe("groupBy", () => {
  it("starts as one flat list", () => {
    expect(useSideTabStripStore.getInitialState().groupBy).toBe("none");
  });

  it("saves the chosen grouping with the device's other preferences", () => {
    useSideTabStripStore.getState().setGroupBy("ownership");

    expect(JSON.parse(window.localStorage.getItem(KEY) ?? "{}")).toMatchObject({
      state: { groupBy: "ownership" },
    });
  });

  it("restores a saved grouping", async () => {
    writeRecord({ widthPx: 280, collapsed: false, groupBy: "environment" });
    await useSideTabStripStore.persist.rehydrate();

    expect(useSideTabStripStore.getState().groupBy).toBe("environment");
  });

  it.each([
    { name: "a grouping this build has no name for", groupBy: "team" },
    { name: "a value that is not a name", groupBy: 3 },
    { name: "no grouping at all", groupBy: undefined },
  ])("reads $name as none", async ({ groupBy }) => {
    useSideTabStripStore.setState({ groupBy: "environment" });
    writeRecord({ widthPx: 280, collapsed: false, groupBy });
    await useSideTabStripStore.persist.rehydrate();
    expect(useSideTabStripStore.getState().groupBy).toBe("none");
  });
});

describe("sectionOrderByGroup", () => {
  it("persists section order independently for each grouping", () => {
    useSideTabStripStore
      .getState()
      .setSectionOrder("kind", ["tasks", "factories"]);
    useSideTabStripStore.getState().setSectionOrder("ownership", ["others"]);
    expect(useSideTabStripStore.getState().sectionOrderByGroup).toEqual({
      none: [],
      kind: ["tasks", "factories"],
      ownership: ["others"],
      environment: [],
    });
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? "{}")).toMatchObject({
      state: {
        sectionOrderByGroup: {
          kind: ["tasks", "factories"],
          ownership: ["others"],
        },
      },
    });
  });
});

describe("dragCollapsed (F9)", () => {
  it("excludes dragCollapsed from what is persisted", () => {
    useSideTabStripStore.getState().setDragCollapsed(true);

    const stored: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "");
    expect(stored).toMatchObject({
      state: { widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX, collapsed: false },
    });
    const storedState = (stored as { state: Record<string, unknown> }).state;
    expect("dragCollapsed" in storedState).toBe(false);
  });

  it("useSideStripCollapsed prefers dragCollapsed while set, and falls back to collapsed", () => {
    const { result } = renderHook(() => useSideStripCollapsed());
    expect(result.current).toBe(false);

    act(() => {
      useSideTabStripStore.getState().setDragCollapsed(true);
    });
    expect(result.current).toBe(true);

    act(() => {
      // A stored `collapsed` write underneath a live drag has no visible
      // effect until the drag clears - dragCollapsed still wins.
      useSideTabStripStore.getState().setCollapsed(true);
      useSideTabStripStore.getState().setDragCollapsed(false);
    });
    expect(result.current).toBe(false);

    act(() => {
      useSideTabStripStore.getState().setDragCollapsed(null);
    });
    // Falls back to the stored `collapsed`, written above.
    expect(result.current).toBe(true);
  });
});

describe("rehydrate", () => {
  it.each([
    { record: { widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX }, resized: false },
    { record: { widthPx: 300 }, resized: true },
    {
      record: { widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX, resized: true },
      resized: true,
    },
  ])("reads $record as resized: $resized", async ({ record, resized }) => {
    writeRecord(record);
    await useSideTabStripStore.persist.rehydrate();
    expect(useSideTabStripStore.getState().resized).toBe(resized);
  });

  it("clamps an out-of-range persisted width", async () => {
    writeRecord({ widthPx: 1200, collapsed: true });
    await useSideTabStripStore.persist.rehydrate();
    expect(snapshot()).toEqual({
      widthPx: SIDE_STRIP_MAX_WIDTH_PX,
      collapsed: true,
    });
  });

  it.each([
    { name: "a junk record", record: { widthPx: "wide", collapsed: "yes" } },
    { name: "a non-object record", record: "junk" },
  ])("resolves $name to the defaults", async ({ record }) => {
    useSideTabStripStore.setState({ widthPx: 300, collapsed: true });
    writeRecord(record);
    await useSideTabStripStore.persist.rehydrate();
    expect(snapshot()).toEqual({
      widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
      collapsed: false,
    });
  });

  it("restores the phone sidebar's saved width, clamped, or the default for a non-number", async () => {
    useSideTabStripStore.getState().setMobileWidthPx(320);
    const saved = window.localStorage.getItem(KEY) ?? "";
    useSideTabStripStore.setState({
      mobileWidthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
    });
    window.localStorage.setItem(KEY, saved);
    await useSideTabStripStore.persist.rehydrate();
    expect(useSideTabStripStore.getState().mobileWidthPx).toBe(320);

    writeRecord({ mobileWidthPx: 1200 });
    await useSideTabStripStore.persist.rehydrate();
    expect(useSideTabStripStore.getState().mobileWidthPx).toBe(
      SIDE_STRIP_MAX_WIDTH_PX,
    );

    writeRecord({ mobileWidthPx: "wide" });
    await useSideTabStripStore.persist.rehydrate();
    expect(useSideTabStripStore.getState().mobileWidthPx).toBe(
      SIDE_STRIP_DEFAULT_WIDTH_PX,
    );
  });

  it("keeps the folded sections it saved, and ignores the folds an older build saved for its Factories and Tasks headings", async () => {
    writeRecord({
      widthPx: 280,
      collapsed: false,
      foldedSectionKeys: ["personal", "shared"],
      factoriesFolded: true,
      tasksFolded: true,
    });
    await useSideTabStripStore.persist.rehydrate();
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "personal",
      "shared",
    ]);

    writeRecord({ widthPx: 280, collapsed: false, tasksFolded: true });
    await useSideTabStripStore.persist.rehydrate();
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([]);
  });

  it("saves a section's fold under its key, once, and opens it again", () => {
    const { setSectionFolded } = useSideTabStripStore.getState();
    setSectionFolded("personal", true);
    setSectionFolded("personal", true);
    setSectionFolded("env-acme", true);
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "personal",
      "env-acme",
    ]);
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? "{}")).toMatchObject({
      state: { foldedSectionKeys: ["personal", "env-acme"] },
    });

    setSectionFolded("personal", false);
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "env-acme",
    ]);
  });

  it("persists positive finite section weights and ignores invalid entries on rehydrate", async () => {
    useSideTabStripStore.getState().setSectionWeights([
      { key: "factories", weight: 35 },
      { key: "tasks", weight: 65 },
      { key: "bad-zero", weight: 0 },
      { key: "bad-neg", weight: -10 },
      { key: "", weight: 50 },
    ]);
    expect(useSideTabStripStore.getState().sectionWeightsByKey).toEqual({
      factories: 35,
      tasks: 65,
    });
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? "{}")).toMatchObject({
      state: { sectionWeightsByKey: { factories: 35, tasks: 65 } },
    });

    writeRecord({
      widthPx: 280,
      collapsed: false,
      sectionWeightsByKey: {
        factories: 40,
        tasks: 60,
        zero: 0,
        junk: "wide",
      },
    });
    await useSideTabStripStore.persist.rehydrate();
    expect(useSideTabStripStore.getState().sectionWeightsByKey).toEqual({
      factories: 40,
      tasks: 60,
    });
  });

  it("picks up another window's write from a storage event", async () => {
    writeRecord({ widthPx: 280, collapsed: true });
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    await expect
      .poll(() => snapshot())
      .toEqual({ widthPx: 280, collapsed: true });
  });
});
