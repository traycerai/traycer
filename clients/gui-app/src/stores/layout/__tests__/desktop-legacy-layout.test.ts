import { expect, it, vi } from "vitest";
import {
  DesktopStateTestBridge,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";

const layoutKey = persistKey(STORE_KEYS.layout);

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

it("preserves shipped layout picks across desktop launches and unrelated preference edits", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    saveLegacyLayoutChoices();

    vi.resetModules();
    const first = await import("@/lib/persist/preference-storage");
    await first.openDesktopPreferences(main.openWindow("first"));
    const layout = await import("@/stores/layout/layout-store");
    const settings = await import("@/stores/settings/settings-store");
    const sidebar = await import("@/stores/epics/left-panel-store");

    expect(layout.isHomeTabEnabled()).toBe(true);
    expect(layout.getLayoutSnapshot().overrides.railComments).toEqual({
      shown: "hidden",
    });
    expect(first.preferenceStorage.getItem(layoutKey)).toBeNull();

    settings.useSettingsStore.getState().setTheme("dark");
    sidebar.useLeftPanelStore.getState().setSidebarWidthPx(360);
    await main.flush();

    vi.resetModules();
    const second = await import("@/lib/persist/preference-storage");
    await second.openDesktopPreferences(main.openWindow("second"));
    const reopened = await import("@/stores/layout/layout-store");
    expect(reopened.isHomeTabEnabled()).toBe(true);
    expect(reopened.getLayoutSnapshot().overrides.railComments).toEqual({
      shown: "hidden",
    });
    expect(second.preferenceStorage.getItem(layoutKey)).toBeNull();
  } finally {
    localStorage.clear();
    await main.close();
  }
});

it("keeps every inherited layout choice after the first edit and restart", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    saveLegacyLayoutChoices();

    vi.resetModules();
    const first = await import("@/lib/persist/preference-storage");
    await first.openDesktopPreferences(main.bridge);
    const layout = await import("@/stores/layout/layout-store");
    const inherited = layout.getLayoutSnapshot();
    expect(inherited.arrangement.tabStripPlacement).toBe("top");
    expect(inherited.arrangement.sidebarSide).toBe("left");
    expect(first.preferenceStorage.getItem(layoutKey)).toBeNull();

    const arrangement = {
      ...inherited.arrangement,
      sidebarSide: "right",
    } as const;
    layout.useLayoutStore.getState().setArrangement(arrangement);
    await main.flush();

    const reopened = await main.reopen();
    const bridge = new DesktopStateTestBridge(
      reopened,
      main.admissions,
      "restarted",
      false,
    );
    vi.resetModules();
    const second = await import("@/lib/persist/preference-storage");
    await second.openDesktopPreferences(bridge);
    const restarted = await import("@/stores/layout/layout-store");
    expect(restarted.getLayoutSnapshot()).toEqual({
      ...inherited,
      arrangement,
    });
  } finally {
    localStorage.clear();
    await main.close();
  }
});

it.each(["fresh", "saved"])(
  "sends a field diff for a %s layout",
  async (profile) => {
    const main = await DesktopStateTestMain.create();
    try {
      vi.resetModules();
      const preferences = await import("@/lib/persist/preference-storage");
      await preferences.openDesktopPreferences(main.bridge);
      const layout = await import("@/stores/layout/layout-store");
      if (profile === "saved") {
        const current = layout.getLayoutSnapshot().arrangement;
        layout.useLayoutStore
          .getState()
          .setArrangement({ ...current, tabStripPlacement: "top" });
        await main.flush();
      }
      const send = vi.spyOn(main.bridge, "setItem");
      const before = layout.getLayoutSnapshot().arrangement;
      layout.useLayoutStore
        .getState()
        .setArrangement({ ...before, sidebarSide: "left" });
      await main.flush();

      expect(send.mock.calls.map(([request]) => request.edit)).toEqual([
        {
          version: 9,
          fields: [
            {
              kind: "set",
              path: ["arrangement", "sidebarSide"],
              value: "left",
            },
          ],
        },
      ]);
    } finally {
      localStorage.clear();
      await main.close();
    }
  },
);
