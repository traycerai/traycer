import { readFileSync } from "node:fs";
import { parseStoredCredentials } from "@traycer/protocol/config/credentials";
import {
  MutableBearerLease,
  readLeaseBearer,
} from "@traycer-clients/shared/auth/bearer-source";
import {
  fetchEnvironmentTransport,
  type EnvironmentCloud,
  type EnvironmentTransport,
} from "@traycer-clients/shared/environment/environment-cloud";
import { config } from "../config";
import {
  createCliCredentialsStore,
  withCommitRetry,
} from "../store/credentials-store";
import { cliCredentialsPath } from "../store/paths";
import type { HostAuth } from "./host-auth";

/** Cloud access bound to the command's chosen sign-in policy. */
export interface CliEnvironmentCloud {
  readonly cloud: EnvironmentCloud;
  /** It refused the one refresh, or the one resend after an accepted one; an unreachable refresh judges nothing. */
  readonly signInRejected: () => boolean;
  readonly refreshSignIn: () => Promise<OwnRefresh>;
}

/** `not-own`: the sign-in no longer matches this operation's identity boundary. */
type OwnRefresh = "refreshed" | "not-own" | "rejected" | "unreachable";

/** Null when none or unreadable now: a sign-in that cannot be shown to be the same one is not. */
function storedSignIn(): {
  readonly userId: string;
  readonly token: string;
} | null {
  try {
    const stored = parseStoredCredentials(
      JSON.parse(readFileSync(cliCredentialsPath(config.environment), "utf8")),
    );
    return stored !== null && stored.token.length > 0
      ? { userId: stored.user.id, token: stored.token }
      : null;
  } catch {
    return null;
  }
}

/**
 * Never follows a redirect. On a 401 it refreshes once under the credentials lock
 * and resends once: a 401 answers nothing authn took, so the resend repeats no write.
 */
export function createCliEnvironmentCloud(
  auth: HostAuth,
  followAccount: boolean,
): CliEnvironmentCloud {
  const lease = new MutableBearerLease(auth.token, auth.userId);
  let refreshSpent = false;
  let rejected = false;

  // Account-bound task creation follows a token another process saved for the
  // same account. Operations requiring the original sign-in keep the exact token.
  const onOriginSignIn = (): boolean => {
    const stored = storedSignIn();
    if (stored === null || stored.userId !== auth.userId) return false;
    if (followAccount && stored.token !== readLeaseBearer(lease))
      lease.rotate(stored.token);
    return stored.token === readLeaseBearer(lease);
  };

  // Strict operations keep their original sign-in; account-bound task work can
  // adopt a same-account pair installed by a concurrent refresh.
  const refresh = async (signal: AbortSignal): Promise<OwnRefresh> => {
    const held = readLeaseBearer(lease);
    if (held === null) return "not-own";
    const store = createCliCredentialsStore();
    try {
      const result = await withCommitRetry(
        () =>
          store.rotate({
            expectedUserId: auth.userId,
            expectedToken: held,
            refreshTokenOverride: null,
            signal,
          }),
        signal,
      );
      switch (result.outcome) {
        case "applied":
          if (result.credentials === null) return "not-own";
          lease.rotate(result.credentials.token);
          return "refreshed";
        // A concurrent same-account rotation can be adopted when the caller
        // chose account-bound operation. An unfinished commit cannot.
        case "superseded":
          return followAccount && onOriginSignIn() ? "refreshed" : "not-own";
        case "commit-failed":
        case "user-mismatch":
        case "deleted":
        case "tombstoned":
          return "not-own";
        case "refresh-rejected-credential":
        case "refresh-rejected-account":
          return "rejected";
        case "refresh-network":
        case "lock-busy":
        case "spend-pending":
        case "disk-full":
          return "unreachable";
      }
    } catch {
      return "unreachable";
    } finally {
      store.dispose();
    }
  };

  const refreshSignIn = async (): Promise<OwnRefresh> => {
    if (!onOriginSignIn()) return "not-own";
    const outcome = await refresh(new AbortController().signal);
    if (outcome === "rejected") rejected = true;
    return outcome;
  };

  const transport: EnvironmentTransport = async (request) => {
    const answer = await fetchEnvironmentTransport(request);
    if (answer.status !== 401 || refreshSpent) return answer;
    refreshSpent = true;
    if (!onOriginSignIn()) return answer;
    const outcome = await refresh(request.signal);
    if (outcome === "rejected") rejected = true;
    if (outcome !== "refreshed" || !onOriginSignIn()) return answer;
    const token = readLeaseBearer(lease);
    if (token === null) return answer;
    const again = await fetchEnvironmentTransport({
      ...request,
      headers: { ...request.headers, Authorization: `Bearer ${token}` },
    });
    if (again.status === 401) rejected = true;
    return again;
  };

  return {
    cloud: {
      authnBaseUrl: auth.authnBaseUrl,
      bearer: { kind: "cloud", getBearerToken: () => readLeaseBearer(lease) },
      transport,
      onOriginSignIn,
    },
    signInRejected: () => rejected,
    refreshSignIn,
  };
}
