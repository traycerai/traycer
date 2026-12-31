import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { preferenceStorage } from "@/lib/persist/preference-storage";

/**
 * Active section of the Settings *modal* overlay.
 *
 * Store the section here so modal navigation avoids re-rendering the shell.
 * The settingsOverlay URL flag opens the modal without naming a section.
 * Refresh can restore the persisted section. An explicit open can set one.
 * The Settings tab uses its own /settings/:section route.
 *
 * `null` means "no explicit section" -> the modal content falls back to General.
 */
interface SettingsSectionStoreState {
  readonly section: SettingsSectionId | null;
  readonly setSection: (section: SettingsSectionId | null) => void;
}

const SETTINGS_SECTION_PERSIST_KEY = persistKey(STORE_KEYS.settingsSection);

export const useSettingsSectionStore = create<SettingsSectionStoreState>()(
  persistRouted(
    (set, get) => ({
      section: null,
      setSection: (section) => {
        if (get().section === section) return;
        set({ section });
      },
    }),
    {
      ...basePersistOptions(SETTINGS_SECTION_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: (state) => ({ section: state.section }),
    },
  ),
);
