import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

// Everything but the page sits on its Sources tab, over what the store
// answers, so nothing of it is there to land on when the page opens: each
// folds into the page.
export const SKILLS = defineSettingsSection("skills", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Skills",
    description: "Instructions agents follow for a kind of task.",
    keywords: ["skill", "skills", "playbook", "install"],
  },
  agents: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Agents",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["new skills", "approval", "pull request"],
  },
  skillsOn: {
    kind: "row",
    group: "agents",
    search: { contributesTo: "page" },
    label: "Agents use these skills",
    description:
      "Off: agents get only Traycer's skills, and can't add or change any.",
    availableWhen: alwaysAvailable,
    keywords: ["turn off skills"],
  },
  agentStart: {
    kind: "row",
    group: "agents",
    search: { contributesTo: "page" },
    label: "A new skill starts as",
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ["made here"],
  },
  newSkillsFolder: {
    kind: "row",
    group: "agents",
    search: { contributesTo: "page" },
    label: "Folder",
    description: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  github: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "GitHub",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["repositories", "git", "follow", "import"],
  },
  /** Each repository's row shows its own name in place of this label. */
  repository: {
    kind: "row",
    group: "github",
    search: { contributesTo: "page" },
    label: "Repository",
    description: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  followedStart: {
    kind: "row",
    group: "github",
    search: { contributesTo: "page" },
    label: "A new skill from a followed repository starts as",
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ["auto-update"],
  },
  traycer: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Traycer",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["traycer's skills"],
  },
  builtInSkills: {
    kind: "row",
    group: "traycer",
    search: { contributesTo: "page" },
    label: "Get new built-in skills",
    description: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
});
