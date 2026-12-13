import {
  SANDBOX_ACCESS_AZURE_INDEPENDENT,
  SANDBOX_CAPABILITY_SNOWFLAKE_BROWSER_SESSION,
  SNOWFLAKE_BROWSER_SESSION_TOKEN,
  type SandboxGrantsSummary,
  type SandboxSnowflakeSession,
} from "@traycer/protocol/host/sandbox-secrets";
import { SNOWFLAKE_SESSION_FORBIDDEN } from "@traycer-clients/shared/host-client/sandbox-secrets";

/**
 * What a sandbox card shows about access approved for that sandbox alone:
 * Azure storage it reaches with the person's own key, and a separate
 * Snowflake session approved in the person's own browser. Kept free of React
 * so the words are read and tested in one place.
 */

/** The Snowflake terms, word for word as the person agreed them. */
export const SNOWFLAKE_SEPARATE_SESSION_TERMS =
  "A separate Snowflake session is approved in your own browser and charged to the Snowflake account you pick.";

/** How a connector in the sandbox signs in with an approved session. */
export const SNOWFLAKE_SEPARATE_SESSION_HINT = `In the sandbox, connect with authenticator OAUTH and token ${SNOWFLAKE_BROWSER_SESSION_TOKEN}.`;

/** One Snowflake connection of the sandbox, and its open session if any. */
export interface SnowflakeConnectionView {
  readonly route: string;
  /** The account the session is charged to. */
  readonly accountHost: string;
  readonly session: SandboxSnowflakeSession | null;
}

/**
 * The sandbox's Snowflake connections a separate session can be approved on,
 * or none when the broker does not serve the approval.
 */
export function snowflakeConnectionViews(
  summary: SandboxGrantsSummary,
): readonly SnowflakeConnectionView[] {
  if (
    !summary.capabilities.includes(SANDBOX_CAPABILITY_SNOWFLAKE_BROWSER_SESSION)
  ) {
    return [];
  }
  const views: SnowflakeConnectionView[] = [];
  const seen = new Set<string>();
  for (const grant of summary.grants) {
    if (grant.protocol !== "snowflake") continue;
    for (const route of grant.routes) {
      if (seen.has(route.route)) continue;
      seen.add(route.route);
      views.push({
        route: route.route,
        accountHost: route.destination,
        session: route.snowflakeSession,
      });
    }
  }
  return views;
}

/** "Separate session open until 14:05, signed in as ANA." */
export function snowflakeSessionLine(
  session: SandboxSnowflakeSession,
  formatTime: (epochMs: number) => string,
): string {
  const until = `Separate session open until ${formatTime(session.expiresAt)}`;
  return session.loginName === null
    ? `${until}.`
    : `${until}, signed in as ${session.loginName}.`;
}

const REFUSAL_LINE: Readonly<Record<string, string>> = {
  [SNOWFLAKE_SESSION_FORBIDDEN]:
    "Only someone who can change this sandbox can approve a separate session.",
  snowflake_route_not_found:
    "This connection changed since you started. Try again.",
  snowflake_route_unsupported:
    "This connection signs in with a client certificate, so a separate session can't use it.",
  snowflake_authorization_invalid:
    "The sign-in didn't match this connection. Nothing was approved.",
  snowflake_authorization_expired:
    "The sign-in took too long. Nothing was approved; try again.",
  snowflake_authorization_used:
    "That sign-in was already used. Nothing new was approved.",
  sign_in_mismatch:
    "The sign-in didn't match this request. Nothing was approved.",
  snowflake_sign_in_refused:
    "Snowflake didn't accept the sign-in. Nothing was approved.",
  broker_unavailable: "Traycer couldn't reach the connection. Try again.",
};

/** Why an approval did not open a session, in words. */
export function snowflakeRefusalLine(code: string): string {
  return Object.hasOwn(REFUSAL_LINE, code)
    ? REFUSAL_LINE[code]
    : "Couldn't approve the separate session.";
}

/** One Azure endpoint approved for this sandbox alone. */
export interface AzureAccessView {
  readonly id: string;
  /** "mystorage · blob". */
  readonly label: string;
}

export function azureAccessViews(
  summary: SandboxGrantsSummary,
): readonly AzureAccessView[] {
  return summary.independentAccess
    .filter((entry) => entry.access === SANDBOX_ACCESS_AZURE_INDEPENDENT)
    .map((entry) => ({
      id: entry.id,
      label: azureEndpointLabel(entry.destination),
    }));
}

/** "mystorage · blob" from `mystorage.blob.core.windows.net`. */
function azureEndpointLabel(destination: string | null): string {
  const [account = "", service = ""] = (destination ?? "").split(".");
  if (account.length === 0) return "Azure storage";
  if (service.length === 0) return account;
  return `${account} · ${service}`;
}
