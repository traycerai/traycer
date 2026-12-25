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
});
