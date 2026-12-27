import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

// Everything but the page sits on its tabs, over what the store answers, so
// nothing of it is there to land on when the page opens: the words for it are
// the page's own.
export const SKILLS = defineSettingsSection("skills", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Skills",
    description: "Instructions agents follow for a kind of task.",
    keywords: [
      "skill",
      "skills",
      "playbook",
      "install",
      "agents",
      "sources",
      "new skills",
      "custom",
      "made here",
      "approval",
      "turn off skills",
      "github",
      "git",
      "repositories",
      "follow",
      "import",
      "auto-update",
      "pull request",
      "built-in skills",
      "traycer's skills",
    ],
  },
});
