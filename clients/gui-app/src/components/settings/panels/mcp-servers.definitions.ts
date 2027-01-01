import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

export const MCP_SERVERS = defineSettingsSection("mcp-servers", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Connectors",
    description: "Connect services for agents.",
    keywords: [
      "mcp",
      "mcp servers",
      "model context protocol",
      "server",
      "tools",
      "connector",
      "github",
      "unlink",
      "add to personal",
    ],
  },
  botMessages: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Bot messages",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  funnyMessages: {
    kind: "row",
    group: "botMessages",
    search: { contributesTo: "page" },
    label: "Funny messages when a bot can’t answer",
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ["jokes"],
  },
});
