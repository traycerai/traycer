import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";

export const GITHUB_SELECTION_VERSION = "a".repeat(64);
export const GITHUB_LINK_ID = "3d9f1d7e-2bd3-4fe0-a2bb-baa594c0f4b3";

export const githubAccount = {
  linkId: GITHUB_LINK_ID,
  installKey: `github:${"b".repeat(64)}`,
  accountLogin: "acme",
  accountType: "Organization",
  status: "connected",
  statusReason: null,
  repositorySelection: "selected",
  repositoryCount: 3,
  manageUrl: "https://github.com/organizations/acme/settings/installations/1",
  toolsServerId: null,
  ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
  revision: 4,
} as const satisfies GithubConnectorAccount;
