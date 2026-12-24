import {
  GITHUB_ACCOUNT_COPY,
  GITHUB_CONNECT_COPY,
  githubAccountRefusalLine,
  type GithubRefusalLogins,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorReturnResult } from "@traycer/protocol/environment/connector-returns";

export const CONNECT_FAILED = "Couldn't connect. Try again.";

const CONNECT_SIGN_IN_REQUIRED = "Sign in to Traycer again to connect.";
const CONNECT_PERMISSION_REQUIRED =
  "You don’t have permission to connect here. Ask an environment admin for access or choose another environment.";
const CONNECT_UNAVAILABLE =
  "Connecting is temporarily unavailable. Try again in a few minutes.";
const BROWSER_SIGN_IN_UNAVAILABLE =
  "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.";
const connectRefusals = new Map([
  ["github_connect_required", GITHUB_ACCOUNT_COPY.reserved],
  ["connector_return_unavailable", CONNECT_UNAVAILABLE],
  [
    "connector_state_expired",
    "This connection attempt expired or was already used. Start again from Connectors.",
  ],
  [
    "connector_access_denied",
    "The connection wasn’t approved. Start again and approve access in the service.",
  ],
  [
    "connector_provider_refused",
    "The service refused the connection. Check your access there, then try again.",
  ],
  [
    "teams_admin_consent_required",
    "Microsoft Teams needs admin approval. Ask a Microsoft 365 admin to approve the connection, then try again.",
  ],
  [
    "teams_admin_consent_invalid",
    "Microsoft Teams approval couldn’t be confirmed. Ask a Microsoft 365 admin to start again in the correct organization.",
  ],
  [
    "jira_no_site",
    "No Jira site is available to connect. Choose another Jira account or ask a Jira admin for access.",
  ],
  [
    "jira_site_unavailable",
    "That Jira site is no longer available to connect. Start again and choose another site.",
  ],
  [
    "connector_account_taken",
    "This Linear workspace is already connected to another Traycer environment. Use that environment or choose another workspace.",
  ],
  [
    "connector_callback_forbidden",
    "This connection can’t finish in this session. Sign in to Traycer as the person who started it and try again.",
  ],
  ["unauthorized", CONNECT_SIGN_IN_REQUIRED],
  ["connector_authority_changed", CONNECT_PERMISSION_REQUIRED],
  ["environment_action_forbidden", CONNECT_PERMISSION_REQUIRED],
  ["forbidden", CONNECT_PERMISSION_REQUIRED],
  [
    "environment_not_found",
    "This environment is unavailable to you. Open an environment you can access and try again.",
  ],
  [
    "connector_install_changed",
    "This connection changed during setup. Return to Connectors and start again.",
  ],
  [
    "connector_install_exists",
    "This connector is already set up here. Open it in Connectors to use the existing connection.",
  ],
  ["mcp_server_not_found", "This connector was removed. Choose another one."],
  ["connector_not_ready", "This connector isn’t ready to connect. Try again."],
  [
    "connector_credential_conflict",
    "Remove the existing credential before connecting.",
  ],
  ["connector_unavailable", CONNECT_UNAVAILABLE],
  ["relay_unavailable", CONNECT_UNAVAILABLE],
  ["broker_unavailable", CONNECT_UNAVAILABLE],
  ["oauth_client_unconfigured", BROWSER_SIGN_IN_UNAVAILABLE],
  ["oauth_not_enabled", BROWSER_SIGN_IN_UNAVAILABLE],
  ["revision_conflict", "This connector changed. Try again."],
  [
    "name_taken",
    "A connector already uses this name. Check the existing connection.",
  ],
]);

export function connectRefusalLine(code: string): string {
  return connectRefusals.get(code) ?? CONNECT_FAILED;
}

const teamsConsentRefusals = new Map([
  [
    "delegated_grant",
    "Microsoft no longer allows this connection. Ask a Microsoft 365 admin to approve it again.",
  ],
  [
    "client_not_in_directory",
    "Traycer’s app is missing from your Microsoft organization. Ask a Microsoft 365 admin to approve it again.",
  ],
  [
    "graph_access",
    "Microsoft Teams denied access to the team. Ask a Microsoft 365 admin to review Traycer’s access, then reconnect.",
  ],
  [
    "team_tenant",
    "The team belongs to a different Microsoft organization. Sign in with an admin account for that organization and try again.",
  ],
]);

export function teamsRefusalLine(
  refusal: Extract<ConnectorReturnResult, { kind: "refused" }>,
): string {
  const line =
    refusal.code === "connector_consent_changed" && refusal.reason !== null
      ? teamsConsentRefusals.get(refusal.reason)
      : undefined;
  return line ?? connectRefusalLine(refusal.code);
}

const accessDenials = new Set([
  "connector_authority_changed",
  "environment_action_forbidden",
  "connector_callback_forbidden",
  "environment_not_found",
  "forbidden",
  "unauthorized",
]);

export function isAccessDenial(code: string): boolean {
  return accessDenials.has(code);
}

/** `pressedLogin` is the account on whose own line it was pressed. */
export function githubRefusalLine(
  code: string,
  refusal: GithubRefusalLogins,
  pressedLogin: string | null,
): string {
  const accountLogin = refusal.accountLogin ?? pressedLogin ?? undefined;
  const line = githubAccountRefusalLine(code, { ...refusal, accountLogin });
  if (line !== null) return line;
  switch (code) {
    case "connector_app_update_required":
      return GITHUB_CONNECT_COPY.update;
    case "connector_access_denied":
      return GITHUB_CONNECT_COPY.denied;
    case "connector_state_expired":
      return GITHUB_CONNECT_COPY.expired;
    case "github_identity_mismatch":
      return refusal.linkedLogin
        ? GITHUB_CONNECT_COPY.mismatch(refusal.linkedLogin)
        : GITHUB_CONNECT_COPY.failed;
    case "github_owner_required":
      return GITHUB_CONNECT_COPY.ownerRequired(accountLogin);
    case "revision_conflict":
      return GITHUB_CONNECT_COPY.changed;
    case "github_connect_required":
      return GITHUB_ACCOUNT_COPY.reserved;
  }
  if (code === "connector_return_unavailable" || isAccessDenial(code))
    return connectRefusalLine(code);
  return GITHUB_CONNECT_COPY.failed;
}
