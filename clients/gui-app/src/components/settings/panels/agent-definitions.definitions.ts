import { neverOffered } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

// Retired with agent definitions, which are no longer carried. Every section
// keeps its one collection; no shell offers this one, so search never leads
// to it, and its route opens the Agents page.
export const AGENT_DEFINITIONS = defineSettingsSection("agent-definitions", {
  page: {
    availableWhen: neverOffered,
    label: "Agent definitions",
    description:
      "Agent definition files hosts got, for coding agents that read them.",
    keywords: ["agent definition", "subagent", "agents.md", "custom agent"],
  },
});
