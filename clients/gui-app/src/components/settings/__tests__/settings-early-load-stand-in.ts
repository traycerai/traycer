import { vi } from "vitest";

/**
 * For a suite that stands in for the body of Settings: a press that opens
 * Settings loads no real page. Import it before anything that reaches Settings.
 */
vi.mock("@/components/settings/settings-lazy", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/settings/settings-lazy")
  >()),
  preloadSettingsModal: () => undefined,
  preloadSettingsPage: () => undefined,
  preloadSettingsSurface: () => undefined,
}));
