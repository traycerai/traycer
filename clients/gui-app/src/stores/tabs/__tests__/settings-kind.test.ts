// The Settings sidebar relies on consistent host path, section and route
// options. Remembered /settings/service paths must still resolve to Host.
import { describe, expect, it } from "vitest";
import {
  settingsDefaultPath,
  settingsSectionFromPath,
  settingsSectionPath,
  settingsTabDescriptor,
} from "@/stores/tabs/kinds/settings";
import { settingsTabIntent } from "@/lib/tab-navigation/intents";
import { SETTINGS_PATHS } from "@/stores/tabs/settings-paths";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";
import { migrateTabsPersistedState } from "@/stores/tabs/store";

describe("settings tab kind - host section", () => {
  it("settingsSectionFromPath maps /settings/host to the host section", () => {
    expect(settingsSectionFromPath("/settings/host")).toBe("host");
  });

  it("settingsSectionFromPath aliases the legacy /settings/service path to the Host section", () => {
    expect(settingsSectionFromPath("/settings/service")).toBe("host");
  });

  it("settingsSectionFromPath maps the /settings/agents path to the Agents section", () => {
    expect(settingsSectionFromPath("/settings/agents")).toBe("agents");
  });

  it("settingsSectionFromPath maps /settings/permissions to the permissions section", () => {
    expect(settingsSectionFromPath("/settings/permissions")).toBe(
      "permissions",
    );
  });

  it("settingsSectionFromPath maps /settings/devices to the devices section", () => {
    expect(settingsSectionFromPath("/settings/devices")).toBe("devices");
  });

  it("settingsSectionFromPath still maps /settings/usage to the Usage section", () => {
    expect(settingsSectionFromPath("/settings/usage")).toBe("usage");
  });

  it("settingsSectionPath builds /settings/host for the host section", () => {
    expect(settingsSectionPath("host")).toBe("/settings/host");
  });

  it("settingsSectionPath builds /settings/devices for the devices section", () => {
    expect(settingsSectionPath("devices")).toBe("/settings/devices");
  });

  it("routes app-wide notifications to their application settings page", () => {
    expect(settingsSectionFromPath("/settings/app-notifications")).toBe(
      "app-notifications",
    );
    expect(settingsSectionPath("app-notifications")).toBe(
      "/settings/app-notifications",
    );
    expect(
      settingsTabDescriptor.routeOptions(
        settingsTabIntent("app-notifications"),
      ),
    ).toEqual({ to: "/settings/app-notifications" });
  });

  it("settingsTabDescriptor.routeOptions for the host intent navigates to /settings/host", () => {
    const intent = settingsTabIntent("host");
    const options = settingsTabDescriptor.routeOptions(intent);
    expect(options).toEqual({ to: "/settings/host" });
  });

  it("settingsTabDescriptor.routeOptions for the providers intent navigates to /settings/providers", () => {
    const intent = settingsTabIntent("providers");
    const options = settingsTabDescriptor.routeOptions(intent);
    expect(options).toEqual({ to: "/settings/providers" });
  });

  it("settingsTabDescriptor.routeOptions for the devices intent navigates to /settings/devices", () => {
    const intent = settingsTabIntent("devices");
    const options = settingsTabDescriptor.routeOptions(intent);
    expect(options).toEqual({ to: "/settings/devices" });
  });

  it("settingsTabDescriptor.resolveIntent returns the Host intent for a remembered legacy /settings/service path", () => {
    const intent = settingsTabDescriptor.resolveIntent({
      kind: "settings",
      id: "settings",
      name: "Settings",
      lastPath: "/settings/service",
      route: "/settings/service",
      icon: null,
      canDuplicate: false,
      canOpenInNewWindow: false,
    });
    expect(intent).toEqual(settingsTabIntent("host"));
  });

  it("settings default path is unchanged", () => {
    expect(settingsDefaultPath()).toBe("/settings/general");
  });
});

// Derive expectations from SETTINGS_SECTIONS so a missed entry in the
// manual allowlist fails here instead of silently dropping a tab on restart.
// This tests migration. desktop-tabs-persistence.test.ts separately checks
// legacySystemTabs against the same allowlist.
function persistedSettingsTab(sectionId: string): unknown {
  return {
    items: [],
    systemTabs: {
      settings: {
        kind: "settings",
        name: "Settings",
        lastPath: `/settings/${sectionId}`,
      },
    },
  };
}

describe("RG6: store.ts's migrateTabsPersistedState keeps every registered settings route", () => {
  it.each(SETTINGS_SECTIONS.map((section) => section.id))(
    "a persisted settings tab at /settings/%s survives migration",
    (sectionId) => {
      const migrated = migrateTabsPersistedState(
        persistedSettingsTab(sectionId),
      );
      expect(migrated.systemTabs.settings?.lastPath).toBe(
        `/settings/${sectionId}`,
      );
    },
  );

  it("explicitly covers the three ids the audit found omitted: fallback, app-notifications, link-phone", () => {
    for (const id of ["fallback", "app-notifications", "link-phone"]) {
      const migrated = migrateTabsPersistedState(persistedSettingsTab(id));
      expect(migrated.systemTabs.settings?.lastPath).toBe(`/settings/${id}`);
    }
  });

  it("an unknown settings path falls back rather than being accepted", () => {
    const migrated = migrateTabsPersistedState(
      persistedSettingsTab("not-a-section"),
    );
    expect(migrated.systemTabs.settings).toBeNull();
  });

  it("the retired 'service' id is still ACCEPTED - a persisted old path must still hydrate", () => {
    const migrated = migrateTabsPersistedState(persistedSettingsTab("service"));
    expect(migrated.systemTabs.settings?.lastPath).toBe("/settings/service");
  });
});

// Check containment. SETTINGS_PATHS also needs the retired service id
// for saved paths that settings.service.tsx redirects.
describe("settings tab kind - route allowlist parity", () => {
  it("accepts every section the settings table declares", () => {
    const missing = SETTINGS_SECTIONS.map((section) => section.id).filter(
      (id) => !SETTINGS_PATHS.has(id),
    );
    expect(missing).toEqual([]);
  });
});
