import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

/** The Environments page's search entry. */
export const ENVIRONMENTS = defineSettingsSection("environments", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Environments",
    description:
      "Switch between Personal, your teams and local computers, or move a local computer into Personal.",
    keywords: [
      "environment",
      "environments",
      "personal",
      "team",
      "teams",
      "local",
      "cloud",
      "switch",
      "move to personal",
      "create team",
      "invitation",
    ],
  },
});
