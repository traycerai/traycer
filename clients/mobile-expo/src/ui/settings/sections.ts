import type { Icon } from "../parts";

export const sections = [
  ["Getting started", "circle", "Guide", "setup checklist start task install"],
  ["General", "settings", "Application", "swipe composer reply archive"],
  [
    "Appearance",
    "droplet",
    "Application",
    "theme color palette neutral amoled dark light system",
  ],
  ["Browser", "globe", "Application", "search engine browser tabs sessions"],
  [
    "Opening behavior",
    "layers",
    "Application",
    "links tile placement markdown terminal github",
  ],
  ["Alerts", "message-square", "Application", "notifications push sound"],
  ["Layout", "layout", "Application", "placement toolbar"],
  ["Sessions", "shield", "Account", "signed in devices sign out"],
  ["Usage", "trending-up", "Account", "tokens spending cost"],
  ["Credits", "database", "Account", "balance billing offers"],
  ["Delete account", "user-x", "Account", "remove deletion"],
  ["Providers", "box", "Environment", "api key profiles limits models plugins"],
  ["Connectors", "link", "Environment", "mcp servers"],
  ["Skills", "star", "Environment", "installed"],
  ["Permissions", "key", "Environment", "approval automatic"],
  ["Memories", "cpu", "Environment", "common memory"],
  ["Agents", "users", "Environment", "selection guide"],
  ["Model routing", "share-2", "Environment", "fallback"],
  ["Variables & shells", "terminal", "Environment", "terminal"],
  ["Secrets", "lock", "Environment", "github access"],
  ["Sandboxes", "cloud", "Environment", "cloud setup"],
  ["Storage", "hard-drive", "Environment", "idle archive snapshots"],
  ["Members", "users", "Environment", "team"],
  ["Overview", "server", "Hosts", "host computer"],
  ["Worktrees", "git-branch", "Hosts", "branch cleanup"],
  ["Diagnostics", "activity", "Hosts", "logs log level"],
] as const satisfies readonly (readonly [string, Icon, string, string])[];

export type Section = (typeof sections)[number][0];
export const areas: Partial<Record<Section, readonly string[]>> = {
  Appearance: [
    "Themes",
    "Start page",
    "Interface",
    "Fonts and text",
    "Terminal",
    "Diff viewer",
    "Tasks",
  ],
  Layout: [
    "Presets",
    "Task tabs",
    "Sidebar",
    "Agent",
    "Composer",
    "Usage and resources",
  ],
  Permissions: ["Modes", "Judge", "Rules", "Activity", "Browser"],
  "Model routing": ["Plan", "Equivalent models", "Overrides"],
  Overview: ["Installation", "Updates", "Data", "Ports", "Mobile simulators"],
};

export function visibleSections(team: boolean, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/);
  return sections.filter(([label, , , keywords]) => {
    if (label === "Members" && !team) return false;
    const text = [label, keywords, ...(areas[label] ?? [])]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function initialArea(section: Section, query: string) {
  const choices = areas[section];
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 1 && !section.toLowerCase().includes(word));
  return (
    choices?.find((area) =>
      words.some((word) => area.toLowerCase().includes(word)),
    ) ??
    choices?.[0] ??
    ""
  );
}
