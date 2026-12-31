import { createFileRoute } from "@tanstack/react-router";
import { McpServersSettingsPanel } from "@/components/settings/environment/environment-mcp-servers";

export const Route = createFileRoute("/settings/mcp-servers")({
  component: McpServersSettingsPanel,
});
