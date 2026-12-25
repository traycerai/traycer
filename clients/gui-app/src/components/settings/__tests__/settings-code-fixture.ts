import { markdownEditor } from "@/components/markdown-editor-lazy";
import {
  addSkillDialog,
  providerMcpTab,
  providerModelProvidersTab,
  providerPluginsTab,
  providerSkillsTab,
  SETTINGS_PAGES,
  settingsModalContent,
  settingsSurface,
} from "@/components/settings/settings-lazy";

/**
 * Loads all of Settings, for a suite about what its pages do once they are
 * here: `await` it at the top of the file, and every page is drawn in the
 * render that opens it.
 */
export async function loadSettingsCode(): Promise<void> {
  await Promise.all(
    [
      settingsModalContent,
      settingsSurface,
      ...Object.values(SETTINGS_PAGES),
      providerModelProvidersTab,
      providerPluginsTab,
      providerSkillsTab,
      providerMcpTab,
      addSkillDialog,
      markdownEditor,
    ].map((view) => view.preload()),
  );
}
