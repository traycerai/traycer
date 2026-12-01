import { expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";

const layoutKey = persistKey(STORE_KEYS.layout);

it("preserves shipped layout picks across desktop launches and unrelated preference edits", async () => {
  const main = await DesktopStateTestMain.create();
  try {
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
