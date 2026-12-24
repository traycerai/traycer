import { expect, it, vi } from "vitest";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestBridge,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { isIndexFile } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/desktop-state-test-support";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import {
  DEFAULT_ARRANGEMENT,
  insertRailDivider,
} from "@/lib/layout/layout-arrangement";
import type { LayoutArrangement } from "@/lib/layout/layout-arrangement";
import { DEFAULT_RAIL, type RailEntry } from "@/lib/layout/rail";

const layoutKey = persistKey(STORE_KEYS.layout);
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

function saveLegacyLayoutChoices(): void {
  localStorage.setItem(
    persistKey(STORE_KEYS.settings),
    JSON.stringify({ state: { homeTabEnabled: true }, version: 1 }),
  );
  localStorage.setItem(
    persistKey(STORE_KEYS.leftPanel),
    JSON.stringify({
      state: { panelVisibilityOverrideById: { comments: false } },
      version: 2,
    }),
  );
}

function saveUntouchedVersion11Rail(): void {
  localStorage.setItem(
    layoutKey,
    JSON.stringify({
      version: 11,
      state: {
        basePreset: "default",
        overrides: {},
        arrangement: { ...DEFAULT_ARRANGEMENT, rail: OLD_VERSION_11_RAIL },
      },
    }),
  );
}

async function openLayout(bridge: DesktopStateTestBridge) {
  vi.resetModules();
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(bridge);
  const layout = await import("@/stores/layout/layout-store");
  return { preferences, layout };
}

async function reopenLayout(main: DesktopStateTestMain) {
  const service = await main.reopen();
  const snapshot = await service.open({
    requestId: "read-layout-from-disk",
    importReport: { kind: "complete", values: {} },
  });
  const window = await openLayout(
    new DesktopStateTestBridge(service, main.admissions, "reopened", false),
  );
  return { ...window, saved: snapshot.records[layoutKey]?.value };
}

it.each(["without edits", "with one edit"])(
  "keeps inherited choices after restart %s",
  async (scenario) => {
    const main = await DesktopStateTestMain.create();
    try {
      saveLegacyLayoutChoices();
      const { layout } = await openLayout(main.bridge);
      const inherited = layout.getLayoutSnapshot();
      expect(inherited.arrangement.tabStripPlacement).toBe("top");
      expect(inherited.overrides.railComments).toEqual({ shown: "hidden" });
      expect(layout.isHomeTabEnabled()).toBe(true);
      let arrangement = inherited.arrangement;
      if (scenario === "with one edit")
        arrangement = { ...inherited.arrangement, sidebarSide: "right" };
      if (scenario === "with one edit")
        layout.useLayoutStore.getState().setArrangement(arrangement);
      await main.flush();

      const fresh = await reopenLayout(main);
      expect(fresh.saved).toEqual({
        version: 11,
        state: { ...inherited, arrangement },
      });
      expect(fresh.layout.getLayoutSnapshot()).toEqual({
        ...inherited,
        arrangement,
      });
    } finally {
      localStorage.clear();
      await main.close();
    }
  },
);

it("keeps modern defaults after a fresh install changes only the theme", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    await openLayout(main.bridge);
    const settings = await import("@/stores/settings/settings-store");
    settings.useSettingsStore.getState().setTheme("dark");
    await main.flush();

    const { layout } = await openLayout(main.openWindow("after-theme"));
    const defaults = layout.DEFAULT_LAYOUT_SNAPSHOT;
    expect(layout.getLayoutSnapshot()).toEqual(defaults);
    const arrangement = {
      ...defaults.arrangement,
      sidebarStartCollapsed: !defaults.arrangement.sidebarStartCollapsed,
    };
    layout.useLayoutStore.getState().setArrangement(arrangement);
    await main.flush();

    const fresh = await reopenLayout(main);
    expect(fresh.layout.getLayoutSnapshot()).toEqual({
      ...defaults,
      arrangement,
    });
  } finally {
    localStorage.clear();
    await main.close();
  }
});

it("accepts only the first initializer while keeping both windows' edits", async () => {
  const main = await DesktopStateTestMain.create();
  const release = Promise.withResolvers<void>();
  const outcome = Promise.withResolvers<string | undefined>();
  try {
    saveLegacyLayoutChoices();
    const firstBridge = main.bridge;
    const secondBridge = main.openWindow("second");
    const write = firstBridge.setItem;
    const sendFirst = vi
      .spyOn(firstBridge, "setItem")
      .mockImplementationOnce((request) =>
        release.promise
          .then(() => write(request))
          .then((result) => {
            outcome.resolve(result.outcome);
            return result;
          }),
      );
    const sendSecond = vi.spyOn(secondBridge, "setItem");
    const first = await openLayout(firstBridge);
    const second = await openLayout(secondBridge);
    const inherited = first.layout.getLayoutSnapshot();
    expect(sendFirst.mock.calls[0]?.[0].edit?.initialize).toEqual(inherited);
    expect(sendSecond.mock.calls[0]?.[0].edit?.initialize).toEqual(inherited);

    second.layout.useLayoutStore
      .getState()
      .setArrangement({ ...inherited.arrangement, sidebarSide: "right" });
    await main.flush();

    release.resolve();
    await expect(outcome.promise).resolves.toBe("unchanged");
    const before = first.layout.getLayoutSnapshot().arrangement;
    const arrangement = {
      ...before,
      sidebarStartCollapsed: !before.sidebarStartCollapsed,
    };
    first.layout.useLayoutStore.getState().setArrangement(arrangement);
    await main.flush();

    const fresh = await reopenLayout(main);
    expect(fresh.layout.getLayoutSnapshot()).toEqual({
      ...inherited,
      arrangement: { ...arrangement, sidebarSide: "right" },
    });
  } finally {
    release.resolve();
    localStorage.clear();
    await main.close();
  }
});

it("initializes modern defaults after Clear before a theme change", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    saveLegacyLayoutChoices();
    const { layout } = await openLayout(main.bridge);
    expect(layout.getLayoutSnapshot().arrangement.tabStripPlacement).toBe(
      "top",
    );
    const settings = await import("@/stores/settings/settings-store");
    await main.service.clear({ requestId: "clear-layout" });
    expect(layout.getLayoutSnapshot()).toEqual(layout.DEFAULT_LAYOUT_SNAPSHOT);
    settings.useSettingsStore.getState().setTheme("dark");
    await main.flush();

    const fresh = await reopenLayout(main);
    expect(fresh.saved).toEqual({
      version: 11,
      state: fresh.layout.DEFAULT_LAYOUT_SNAPSHOT,
    });
    expect(fresh.layout.getLayoutSnapshot()).toEqual(
      fresh.layout.DEFAULT_LAYOUT_SNAPSHOT,
    );
  } finally {
    localStorage.clear();
    await main.close();
  }
});

it.each([1, 7, 8, 9, 10, 11])(
  "sends only the edited field for a saved v%s layout",
  async (version) => {
    const main = await DesktopStateTestMain.create();
    try {
      saveLegacyLayoutChoices();
      const state =
        version === 11
          ? {
              basePreset: "default",
              overrides: {},
              arrangement: {
                ...DEFAULT_ARRANGEMENT,
                sidebarSide: "right",
              },
            }
          : {};
      localStorage.setItem(layoutKey, JSON.stringify({ version, state }));
      const send = vi.spyOn(main.bridge, "setItem");
      const { layout } = await openLayout(main.bridge);
      const before = layout.getLayoutSnapshot();
      const sidebarSide =
        before.arrangement.sidebarSide === "left" ? "right" : "left";
      const arrangement: LayoutArrangement = {
        ...before.arrangement,
        sidebarSide,
      };
      layout.useLayoutStore.getState().setArrangement(arrangement);
      await main.flush();

      expect(send.mock.calls.map(([request]) => request.edit)).toEqual([
        {
          version: 11,
          fields: [
            {
              kind: "set",
              path: ["arrangement", "sidebarSide"],
              value: sidebarSide,
            },
          ],
        },
      ]);
      const fresh = await reopenLayout(main);
      expect(fresh.layout.getLayoutSnapshot()).toEqual({
        ...before,
        arrangement,
      });
    } finally {
      localStorage.clear();
      await main.close();
    }
  },
);

it("keeps the saved v11 rail through an unrelated desktop write", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    saveLegacyLayoutChoices();
    saveUntouchedVersion11Rail();
    const send = vi.spyOn(main.bridge, "setItem");
    const { layout } = await openLayout(main.bridge);
    const before = layout.getLayoutSnapshot();
    expect(before.arrangement.rail).toEqual(DEFAULT_RAIL);
    const layoutWrites = () =>
      send.mock.calls.filter(([request]) => request.id.key === layoutKey);
    expect(layoutWrites()).toEqual([]);

    const sidebarSide =
      before.arrangement.sidebarSide === "left" ? "right" : "left";
    const arrangement: LayoutArrangement = {
      ...before.arrangement,
      sidebarSide,
    };
    layout.useLayoutStore.getState().setArrangement(arrangement);
    await main.flush();
    const edits = layoutWrites().map(([request]) => request.edit);
    expect(edits).toEqual([
      {
        version: 11,
        fields: [
          {
            kind: "set",
            path: ["arrangement", "sidebarSide"],
            value: sidebarSide,
          },
        ],
      },
    ]);

    const fresh = await reopenLayout(main);
    expect(fresh.layout.getLayoutSnapshot().arrangement.rail).toEqual(
      DEFAULT_RAIL,
    );
    expect(fresh.saved).toMatchObject({
      version: 11,
      state: { arrangement: { rail: OLD_VERSION_11_RAIL } },
    });
    expect(fresh.saved).not.toHaveProperty("state.railDefaultRevision");
  } finally {
    localStorage.clear();
    await main.close();
  }
});

it.each(["unstack Artifacts", "add a divider"])(
  "keeps A's rail edit when B hides Sharing after reading the old rail: %s",
  async (railEdit) => {
    const main = await DesktopStateTestMain.create();
    try {
      saveLegacyLayoutChoices();
      saveUntouchedVersion11Rail();
      const bridgeA = main.bridge;
      const bridgeB = main.openWindow("second");
      const { layout: a } = await openLayout(bridgeA);
      const { layout: b } = await openLayout(bridgeB);
      const sendB = vi.spyOn(bridgeB, "setItem");
      const before = a.getLayoutSnapshot().arrangement;
      const arrangement =
        railEdit === "unstack Artifacts"
          ? {
              ...before,
              rail: before.rail.filter(
                (entry) => entry.id !== "stack:railBots+railArtifacts",
              ),
            }
          : insertRailDivider(before, before.rail.length);

      a.useLayoutStore.getState().setArrangement(arrangement);
      b.useLayoutStore
        .getState()
        .setRegionValues("railSharing", { shown: "hidden" });
      await main.flush();
      const bWrites = sendB.mock.calls.filter(
        ([request]) => request.id.key === layoutKey,
      );
      expect(bWrites).toHaveLength(1);
      const bFields = bWrites[0]?.[0].edit?.fields ?? [];
      expect(bFields).not.toContainEqual(
        expect.objectContaining({ path: ["arrangement", "rail"] }),
      );
      expect(bFields).not.toContainEqual(
        expect.objectContaining({ path: ["railDefaultRevision"] }),
      );

      const fresh = await reopenLayout(main);
      expect(fresh.layout.getLayoutSnapshot().arrangement.rail).toEqual(
        arrangement.rail,
      );
      expect(fresh.layout.getLayoutSnapshot().overrides.railSharing).toEqual({
        shown: "hidden",
      });
      expect(fresh.saved).toMatchObject({
        state: { railDefaultRevision: 1 },
      });
    } finally {
      localStorage.clear();
      await main.close();
    }
  },
);

it("keeps a deliberately recreated old stack after desktop reload", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    saveLegacyLayoutChoices();
    saveUntouchedVersion11Rail();
    const send = vi.spyOn(main.bridge, "setItem");
    const { layout } = await openLayout(main.bridge);
    send.mockClear();
    const arrangement = {
      ...layout.getLayoutSnapshot().arrangement,
      rail: OLD_VERSION_11_RAIL,
    };
    layout.useLayoutStore.getState().setArrangement(arrangement);
    await main.flush();

    const edits = send.mock.calls
      .filter(([request]) => request.id.key === layoutKey)
      .map(([request]) => request.edit);
    expect(edits).toHaveLength(1);
    expect(edits[0]?.fields).toEqual(
      expect.arrayContaining([
        {
          kind: "set",
          path: ["arrangement", "rail"],
          value: OLD_VERSION_11_RAIL,
        },
        {
          kind: "set",
          path: ["railDefaultRevision"],
          value: 1,
        },
      ]),
    );

    const fresh = await reopenLayout(main);
    expect(fresh.layout.getLayoutSnapshot().arrangement.rail).toEqual(
      OLD_VERSION_11_RAIL,
    );
    expect(fresh.saved).toMatchObject({
      state: {
        arrangement: { rail: OLD_VERSION_11_RAIL },
        railDefaultRevision: 1,
      },
    });
  } finally {
    localStorage.clear();
    await main.close();
  }
});

it("waits for the index before initializing an inherited layout", async () => {
  const main = await DesktopStateTestMain.create();
  let recovered: DesktopStateTestMain | undefined;
  let blocked = true;
  try {
    saveLegacyLayoutChoices();
    await main.bridge.open({
      requestId: "import-legacy-sources",
      importReport: {
        kind: "complete",
        values: {
          [persistKey(STORE_KEYS.settings)]:
            localStorage.getItem(persistKey(STORE_KEYS.settings)) ?? "",
          [persistKey(STORE_KEYS.leftPanel)]:
            localStorage.getItem(persistKey(STORE_KEYS.leftPanel)) ?? "",
        },
      },
    });
    await main.quit();
    localStorage.clear();
    recovered = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        async readFile(path) {
          if (blocked && isIndexFile(path))
            throw Object.assign(new Error("index unreadable"), { code: "EIO" });
          return nodeDesktopStateFs.readFile(path);
        },
      },
    );
    const send = vi.spyOn(recovered.bridge, "setItem");
    const { layout } = await openLayout(recovered.bridge);
    expect(layout.getLayoutSnapshot()).toEqual(layout.DEFAULT_LAYOUT_SNAPSHOT);
    expect(send).not.toHaveBeenCalled();

    blocked = false;
    await recovered.flush();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await recovered.flush();

    const fresh = await reopenLayout(recovered);
    expect(fresh.layout.getLayoutSnapshot().arrangement.tabStripPlacement).toBe(
      "top",
    );
    expect(fresh.layout.getLayoutSnapshot().overrides.railComments).toEqual({
      shown: "hidden",
    });
    expect(fresh.saved?.state).toEqual(fresh.layout.getLayoutSnapshot());
  } finally {
    blocked = false;
    localStorage.clear();
    if (recovered === undefined) await main.close();
    else await recovered.close();
  }
});

it("does not reinitialize a layout removed in the same window", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    saveLegacyLayoutChoices();
    const { layout, preferences } = await openLayout(main.bridge);
    await main.flush();

    const send = vi.spyOn(main.bridge, "setItem");
    preferences.preferenceStorage.removeItem(layoutKey);
    await main.flush();
    await layout.useLayoutStore.persist.rehydrate();
    expect(layout.getLayoutSnapshot()).toEqual(layout.DEFAULT_LAYOUT_SNAPSHOT);
    expect(send).not.toHaveBeenCalled();
  } finally {
    localStorage.clear();
    await main.close();
  }
});
