import { readFileSync } from "node:fs";
import { parseStoredCredentials } from "@traycer/protocol/config/credentials";
import {
  MutableBearerLease,
  readLeaseBearer,
  type BearerLease,
} from "@traycer-clients/shared/auth/bearer-source";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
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

export type SignInSync = "valid" | "transient" | "lost";
type OwnRefresh =
  | "refreshed"
  | "adopted"
  | "not-own"
  | "rejected"
  | "unreachable";

/** Cloud access bound to the command's chosen sign-in policy. */
export interface CliEnvironmentCloud {
  readonly cloud: EnvironmentCloud;
  readonly signInRejected: () => boolean;
  readonly synchronize: () => Promise<SignInSync>;
  readonly bindLease: (lease: BearerLease) => void;
  readonly refreshSignIn: (
    refused: string,
    signal: AbortSignal,
  ) => Promise<OwnRefresh>;
}

/** Strict callers keep the sign-in with which their operation began. */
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

/** A task may follow the credential store to a new token for the same account. */
export function createCliEnvironmentCloud(
  auth: HostAuth,
  followAccount: boolean,
): CliEnvironmentCloud {
  return createEnvironmentCloud(auth, followAccount, auth.token);
}

export function createTaskEnvironmentCloud(
  auth: HostAuth,
  originalToken: string,
): CliEnvironmentCloud {
  return createEnvironmentCloud(auth, true, originalToken);
}

function createEnvironmentCloud(
  auth: HostAuth,
  followAccount: boolean,
  originalToken: string,
): CliEnvironmentCloud {
  const originalFamily = readAccessTokenFamilyId(originalToken);
  let lease: BearerLease = new MutableBearerLease(auth.token, auth.userId);
  let verifiedToken: string | null = followAccount ? null : auth.token;
  let refreshSpent = false;
  let taskRefresh: Promise<OwnRefresh> | null = null;
  let rejected = false;
  let readTail: Promise<SignInSync> = Promise.resolve("lost");

  const onOriginSignIn = (): boolean => {
    const held = readLeaseBearer(lease);
    if (followAccount) return verifiedToken !== null && held === verifiedToken;
    const stored = storedSignIn();
    return (
      stored !== null && stored.userId === auth.userId && stored.token === held
    );
  };

  // Serialize adoption so an older store read cannot replace a newer one.
  const synchronize = (): Promise<SignInSync> => {
    const read = async (): Promise<SignInSync> => {
      const store = createCliCredentialsStore();
      try {
        const stored = await store.read();
        if (
          stored === null ||
          stored.user.id !== auth.userId ||
          stored.token.length === 0 ||
          (followAccount &&
            originalFamily !== null &&
            readAccessTokenFamilyId(stored.token) !== originalFamily)
        ) {
          verifiedToken = null;
          return "lost";
        }
        if (!followAccount && stored.token !== readLeaseBearer(lease))
          return "lost";
        lease.rotate(stored.token);
        verifiedToken = stored.token;
        return "valid";
      } catch {
        return "transient";
      } finally {
        store.dispose();
      }
    };
    const next = readTail.then(read, read);
    readTail = next;
    return next;
  };

  const bindLease = (next: BearerLease): void => {
    lease = next;
    verifiedToken = null;
  };

  const refreshSignIn = async (
    refused: string,
    signal: AbortSignal,
  ): Promise<OwnRefresh> => {
    if (followAccount) {
      const state = await synchronize();
      if (state === "lost") return "not-own";
      if (state === "transient" || signal.aborted) return "unreachable";
      if (readLeaseBearer(lease) !== refused) return "adopted";
    } else if (readLeaseBearer(lease) !== refused) {
      return "not-own";
    }
    const store = createCliCredentialsStore();
    try {
      const result = await withCommitRetry(
        () =>
          store.rotate({
            expectedUserId: auth.userId,
            expectedToken: refused,
            refreshTokenOverride: null,
            signal,
          }),
        signal,
      );
      if (
        result.outcome === "deleted" ||
        result.outcome === "tombstoned" ||
        result.outcome === "user-mismatch"
      )
        return "not-own";
      if (!followAccount) {
        if (result.outcome === "applied" && result.credentials !== null) {
          lease.rotate(result.credentials.token);
          verifiedToken = result.credentials.token;
          return "refreshed";
        }
        if (
          result.outcome === "refresh-rejected-account" ||
          result.outcome === "refresh-rejected-credential"
        )
          return "rejected";
        if (
          result.outcome === "superseded" ||
          result.outcome === "commit-failed"
        )
          return "not-own";
        return "unreachable";
      }
      const current = await synchronize();
      if (current === "lost") return "not-own";
      if (current === "transient") return "unreachable";
      if (readLeaseBearer(lease) !== refused)
        return result.outcome === "applied" ? "refreshed" : "adopted";
      if (
        result.outcome === "refresh-rejected-account" ||
        result.outcome === "refresh-rejected-credential"
      )
        return "rejected";
      return "unreachable";
    } catch {
      return "unreachable";
    } finally {
      store.dispose();
    }
  };

  const transport: EnvironmentTransport = async (request) => {
    const answer = await fetchEnvironmentTransport(request);
    if (answer.status !== 401) return answer;
    let refresh = followAccount ? taskRefresh : null;
    if (refresh === null) {
      if (refreshSpent || !onOriginSignIn()) return answer;
      const refused = readLeaseBearer(lease);
      if (refused === null) return answer;
      refreshSpent = true;
      refresh = refreshSignIn(refused, request.signal);
      if (followAccount) taskRefresh = refresh;
    }
    const outcome = await refresh;
    if (outcome === "rejected") rejected = true;
    if ((outcome !== "refreshed" && outcome !== "adopted") || !onOriginSignIn())
      return answer;
    const token = readLeaseBearer(lease);
    if (
      token === null ||
      (followAccount && request.headers.Authorization === `Bearer ${token}`)
    )
      return answer;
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
    synchronize,
    bindLease,
    refreshSignIn,
  };
}
