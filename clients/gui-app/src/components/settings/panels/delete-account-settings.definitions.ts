import { neverOffered } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

// Retired into `PROFILE`, which has the entry a search finds. Every section
// keeps its one collection; no shell offers this one.
export const DELETE_ACCOUNT = defineSettingsSection("delete-account", {
  page: {
    availableWhen: neverOffered,
    label: "Delete account",
    description:
      "Permanently delete your Traycer account and all associated data.",
    keywords: ["delete", "remove", "close", "account"],
  },
});
