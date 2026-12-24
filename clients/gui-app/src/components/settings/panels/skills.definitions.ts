import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

export const SKILLS = defineSettingsSection("skills", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Skills",
    description: "Instructions agents follow for a kind of task.",
    keywords: ["skill", "skills", "playbook", "install"],
  },
});
