import type { CloudBearerSource } from "../../auth/bearer-source";
import {
  fetchEnvironmentTransport,
  type EnvironmentCloud,
} from "../environment-cloud";

/** authn's answer for one http MCP server row. */
export const MCP_SERVER_BODY = {
  server: {
    id: "server-1",
    name: "docs",
    transport: "http",
    url: "https://docs.example.test/mcp",
    command: null,
    args: [],
    env: [],
    toolToggles: { claude: { search: true } },
    credentials: {
      pat: { present: false, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: false },
    },
  },
};

const MANAGED_GITHUB = {
  linkId: "3d9f1d7e-2bd3-4fe0-a2bb-baa594c0f4b3",
  ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
  revision: 4,
  nativeKey: "github-account-a",
  accountLogin: "traycerai",
} as const;

export const MANAGED_GITHUB_SERVER = {
  ...MCP_SERVER_BODY.server,
  managedGithub: MANAGED_GITHUB,
};

export function createEnvironmentCloud(token: string | null): EnvironmentCloud {
  const bearer: CloudBearerSource = {
    kind: "cloud",
    getBearerToken: () => token,
  };
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer,
    transport: fetchEnvironmentTransport,
    onOriginSignIn: () => true,
  };
}
