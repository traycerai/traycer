export const CONNECT_FAILED = "Couldn't connect. Try again.";

const CONNECT_SIGN_IN_REQUIRED = "Sign in to Traycer again to connect.";
const CONNECT_PERMISSION_REQUIRED =
  "You don’t have permission to connect here. Ask an environment admin for access or choose another environment.";
const CONNECT_UNAVAILABLE =
  "Connecting is temporarily unavailable. Try again in a few minutes.";
const BROWSER_SIGN_IN_UNAVAILABLE =
  "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.";
const connectRefusals = new Map([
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
  [
    "mcp_server_not_found",
    "This connector was removed. Refresh Connectors and choose a connector.",
  ],
  [
    "connector_not_ready",
    "This connector isn’t ready to connect. Refresh Connectors and try again.",
  ],
  [
    "connector_credential_conflict",
    "Remove the existing credential before connecting.",
  ],
  ["connector_unavailable", CONNECT_UNAVAILABLE],
  ["relay_unavailable", CONNECT_UNAVAILABLE],
  ["broker_unavailable", CONNECT_UNAVAILABLE],
  ["oauth_client_unconfigured", BROWSER_SIGN_IN_UNAVAILABLE],
  ["oauth_not_enabled", BROWSER_SIGN_IN_UNAVAILABLE],
  [
    "revision_conflict",
    "This connector changed. Refresh Connectors and try again.",
  ],
  [
    "name_taken",
    "A connector already uses this name. Refresh Connectors and check the existing connection.",
  ],
]);

export function connectRefusalLine(code: string): string {
  return connectRefusals.get(code) ?? CONNECT_FAILED;
}
