import { connectorViewer } from "./environment-mcp-servers-test-support";

connectorViewer.id = "team-test-user";

export const SELECTED_TOOLS_SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";
export const CONNECTOR_SERVICES_PATH =
  "/api/v3/environments/env-a/connector-services";
export const GITHUB_ACTION_SNAPSHOT = {
  tools: {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: "2026-12-12T08:30:00.000Z",
  },
  install: null,
} as const;
export const EMPTY_ACTION_SNAPSHOT = { tools: null, install: null } as const;
export const serviceOnlyCases = [
  {
    catalogueId: "discord",
    provider: "discord",
    origin: "https://discord.com",
    installKey: "dd0a1111-2222-4333-8444-555566667777",
  },
  {
    catalogueId: "teams",
    provider: "teams",
    origin: "https://login.microsoftonline.com",
    installKey: "ee0a1111-2222-4333-8444-555566667777",
  },
] as const;
