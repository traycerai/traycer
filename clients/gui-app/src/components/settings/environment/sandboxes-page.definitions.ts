import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

/** The Sandboxes page's search entries: the page, and one on each tab's trigger. */
export const SANDBOXES = defineSettingsSection("sandboxes", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Sandboxes",
    description:
      "Every sandbox running on a configuration's settings and what each one costs.",
    keywords: [
      "sandbox",
      "cloud",
      "computer",
      "suspend",
      "resume",
      "destroy",
      "idle",
      "automations",
      "agent sandbox",
    ],
  },
  listTab: {
    kind: "group",
    search: { anchor: "sandboxes-tab-list" },
    label: "Your sandboxes",
    description: "Which sandboxes are awake, and what they cost.",
    breadcrumb: "Sandboxes",
    availableWhen: alwaysAvailable,
    keywords: ["awake", "asleep", "running", "cost", "credits today"],
  },
  setupTab: {
    kind: "group",
    search: { anchor: "sandboxes-tab-setup" },
    label: "Setup",
    description: "The script and repositories new sandboxes are set up with.",
    breadcrumb: "Sandboxes",
    availableWhen: alwaysAvailable,
    keywords: [
      "sandbox setup",
      "setup script",
      "script",
      "repositories",
      "image",
      "build",
      "install",
    ],
  },
  defaultsTab: {
    kind: "group",
    search: { anchor: "sandboxes-tab-defaults" },
    label: "Defaults",
    description: "The size and idle times a new sandbox starts with.",
    breadcrumb: "Sandboxes",
    availableWhen: alwaysAvailable,
    keywords: [
      "sandbox defaults",
      "default size",
      "vcpu",
      "memory",
      "suspend when idle",
      "destroy after",
    ],
  },
  networkTab: {
    kind: "group",
    search: { anchor: "sandboxes-tab-network" },
    label: "Network",
    description: "Which hosts sandboxes can connect to.",
    breadcrumb: "Sandboxes",
    availableWhen: alwaysAvailable,
    keywords: [
      "network rules",
      "allowed hosts",
      "allowlist",
      "egress",
      "firewall",
      "internet access",
      "domain",
    ],
  },
});
