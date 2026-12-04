import { readFileSync } from "node:fs";
import { parseStoredCredentials } from "@traycer/protocol/config/credentials";
import { isCredentialQuarantinedSync } from "@traycer/protocol/config/credentials-mutation";
import {
  MutableBearerLease,
  readLeaseBearer,
  type BearerLease,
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
  readonly synchronizeSignIn: () => Promise<boolean>;
  readonly synchronizeTask: () => Promise<"valid" | "transient" | "lost">;
  readonly bindLease: (lease: BearerLease) => void;
  readonly accountPresent: () => boolean;
  readonly accountStable: () => boolean;
  readonly candidateState: (token: string) => "valid" | "transient" | "lost";
  readonly bearerState: () =>
    | { readonly kind: "valid"; readonly token: string }
    | { readonly kind: "transient" | "lost" };
  readonly refreshSignIn: (
    refused: string,
    signal: AbortSignal,
    stillNeeded: () => boolean,
  ) => Promise<OwnRefresh>;
}

/** `not-own`: the sign-in no longer matches this operation's identity boundary. */
type OwnRefresh =
  | "refreshed"
  | "pending"
  | "adopted"
  | "not-own"
  | "rejected"
  | "unreachable";

/** Null when none or unreadable now: a sign-in that cannot be shown to be the same one is not. */
function storedSignIn(expectedUserId: string): {
  readonly kind: "stable" | "changing";
  readonly userId: string;
  readonly token: string;
} | null {
  try {
    const path = cliCredentialsPath(config.environment);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const stored = parseStoredCredentials(
        JSON.parse(readFileSync(path, "utf8")),
      );
      if (stored === null || stored.token.length === 0) return null;
      if (stored.user.id !== expectedUserId) return null;
      const quarantined = isCredentialQuarantinedSync(path, stored.token);
      const current = parseStoredCredentials(
        JSON.parse(readFileSync(path, "utf8")),
      );
      if (current === null || current.token.length === 0) return null;
      if (current.user.id !== expectedUserId) return null;
      if (
        current.user.id === stored.user.id &&
        current.token === stored.token
      ) {
        const finallyQuarantined = isCredentialQuarantinedSync(
          path,
          current.token,
        );
        const final = parseStoredCredentials(
          JSON.parse(readFileSync(path, "utf8")),
        );
        if (
          final === null ||
          final.token.length === 0 ||
          final.user.id !== expectedUserId
        )
          return null;
        if (final.token === current.token)
          return quarantined ||
            finallyQuarantined ||
            isCredentialQuarantinedSync(path, final.token)
            ? null
            : { kind: "stable", userId: final.user.id, token: final.token };
        if (attempt === 1)
          return {
            kind: "changing",
            userId: final.user.id,
            token: final.token,
          };
        continue;
      }
      if (attempt === 1)
        return {
          kind: "changing",
          userId: current.user.id,
          token: current.token,
        };
    }
    return null;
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
  let lease: BearerLease = new MutableBearerLease(auth.token, auth.userId);
  let refreshSpent = false;
  let rejected = false;
  let verifiedToken: string | null = followAccount ? null : auth.token;

  // Synchronous consumers may only use a token already verified by the store.
  const onOriginSignIn = (): boolean => {
    const stored = storedSignIn(auth.userId);
    if (
      verifiedToken === null ||
      stored === null ||
      stored.kind !== "stable" ||
      stored.userId !== auth.userId
    )
      return false;
    return (
      stored.token === verifiedToken && readLeaseBearer(lease) === verifiedToken
    );
  };
  const accountPresent = (): boolean => {
    const stored = storedSignIn(auth.userId);
    return (
      verifiedToken !== null && stored !== null && stored.userId === auth.userId
    );
  };
  const accountStable = (): boolean => {
    const stored = storedSignIn(auth.userId);
    return (
      verifiedToken !== null &&
      stored !== null &&
      stored.kind === "stable" &&
      stored.userId === auth.userId
    );
  };
  const candidateState = (token: string): "valid" | "transient" | "lost" => {
    const stored = storedSignIn(auth.userId);
    if (stored === null) return "lost";
    return stored.kind === "stable" && stored.token === token
      ? "valid"
      : "transient";
  };
  const bearerState = ():
    | { readonly kind: "valid"; readonly token: string }
    | { readonly kind: "transient" | "lost" } => {
    const stored = storedSignIn(auth.userId);
    if (verifiedToken === null || stored === null) return { kind: "lost" };
    if (
      stored.kind !== "stable" ||
      stored.token !== verifiedToken ||
      readLeaseBearer(lease) !== verifiedToken
    )
      return { kind: "transient" };
    return { kind: "valid", token: verifiedToken };
  };

  // A fresh store has no in-memory mutation overlay; read() also rejects a
  // quarantined pair. Serialize reads so an older completion cannot restore it.
  type SyncOutcome = "valid" | "transient" | "lost";
  let readTail: Promise<SyncOutcome> = Promise.resolve("lost");
  const synchronize = (ownToken: string | null): Promise<SyncOutcome> => {
    const read = async (): Promise<SyncOutcome> => {
      const store = createCliCredentialsStore();
      try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const stored = await store.read();
          if (stored !== null) {
            if (
              stored.user.id !== auth.userId ||
              (!followAccount &&
                stored.token !== readLeaseBearer(lease) &&
                stored.token !== ownToken)
            ) {
              verifiedToken = null;
              return "lost";
            }
            if (followAccount) {
              const snapshot = storedSignIn(auth.userId);
              if (snapshot === null) {
                verifiedToken = null;
                return "lost";
              }
              if (snapshot.kind !== "stable" || snapshot.token !== stored.token)
                continue;
            }
            lease.rotate(stored.token);
            verifiedToken = stored.token;
            return "valid";
          }
          if (!followAccount || storedSignIn(auth.userId) === null) {
            verifiedToken = null;
            return "lost";
          }
        }
        return "transient";
      } catch {
        if (followAccount && storedSignIn(auth.userId) !== null)
          return "transient";
        verifiedToken = null;
        return "lost";
      } finally {
        store.dispose();
      }
    };
    const next = readTail.then(read, read);
    readTail = next;
    return next;
  };
  const synchronizeTask = (): Promise<SyncOutcome> => synchronize(null);
  const synchronizeSignIn = async (): Promise<boolean> =>
    (await synchronizeTask()) === "valid";

  const bindLease = (next: BearerLease): void => {
    const token = readLeaseBearer(lease);
    if (token !== null) next.rotate(token);
    lease = next;
  };

  // Strict operations keep their original sign-in; account-bound task work can
  // adopt a same-account pair installed by a concurrent refresh.
  const refresh = async (
    refused: string,
    signal: AbortSignal,
    stillNeeded: () => boolean,
  ): Promise<OwnRefresh> => {
    const store = createCliCredentialsStore();
    let accepted: string | null = null;
    try {
      const result = await withCommitRetry(async () => {
        const attempt = await store.rotate({
          expectedUserId: auth.userId,
          expectedToken: refused,
          refreshTokenOverride: null,
          signal,
          stillNeeded,
        });
        if (
          (attempt.outcome === "applied" ||
            attempt.outcome === "commit-failed") &&
          attempt.credentials !== null
        )
          accepted = attempt.credentials.token;
        return attempt;
      }, signal);
      // A separate view reads the durable file, never this store's overlay,
      // and honors quarantine. A landed file may still have WAL finalization
      // pending; recovery completes that durable write under the next lock.
      const ownToken = accepted;
      if (!followAccount && result.outcome !== "applied") {
        switch (result.outcome) {
          case "superseded":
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
      }
      if (
        result.outcome === "user-mismatch" ||
        result.outcome === "deleted" ||
        result.outcome === "tombstoned"
      )
        return "not-own";
      if (result.outcome === "commit-failed") {
        const verified = await synchronize(followAccount ? null : ownToken);
        if (verified === "lost") return "not-own";
        if (verified === "transient")
          return accepted === null ? "unreachable" : "pending";
        if (accepted === null) return "unreachable";
        return readLeaseBearer(lease) === refused ? "pending" : "refreshed";
      }
      const verified = await synchronize(ownToken);
      if (verified === "lost") return "not-own";
      if (verified === "transient")
        return accepted !== null ||
          result.outcome === "refresh-rejected-credential" ||
          result.outcome === "refresh-rejected-account"
          ? "pending"
          : "unreachable";
      const current = readLeaseBearer(lease);
      if (accepted !== null)
        return current === refused ? "pending" : "refreshed";
      if (followAccount && current !== refused) {
        return result.outcome === "refresh-rejected-credential" ||
          result.outcome === "refresh-rejected-account"
          ? "refreshed"
          : "adopted";
      }
      switch (result.outcome) {
        case "applied":
          if (ownToken === null || current !== ownToken) return "not-own";
          return "refreshed";
        // A concurrent same-account rotation can be adopted when the caller
        // chose account-bound operation. An unfinished commit cannot.
        case "superseded":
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
      if (!followAccount) return "unreachable";
      if (accepted === null) return "unreachable";
      const verified = await synchronize(followAccount ? null : accepted);
      if (verified === "lost") return "not-own";
      if (verified === "transient") return "pending";
      return readLeaseBearer(lease) === refused ? "pending" : "refreshed";
    } finally {
      store.dispose();
    }
  };

  const refreshSignIn = async (
    refused: string,
    signal: AbortSignal,
    stillNeeded: () => boolean,
  ): Promise<OwnRefresh> => {
    const verified = await synchronizeTask();
    if (verified === "lost") return "not-own";
    if (verified === "transient") return "unreachable";
    if (!stillNeeded() || signal.aborted) return "unreachable";
    if (readLeaseBearer(lease) !== refused)
      return followAccount ? "adopted" : "not-own";
    const outcome = await refresh(refused, signal, stillNeeded);
    if (outcome === "rejected" && stillNeeded()) rejected = true;
    return outcome;
  };

  const transport: EnvironmentTransport = async (request) => {
    const answer = await fetchEnvironmentTransport(request);
    if (answer.status !== 401 || refreshSpent) return answer;
    refreshSpent = true;
    const authorization = Object.entries(request.headers).find(
      ([name]) => name.toLowerCase() === "authorization",
    )?.[1];
    const refused =
      authorization?.startsWith("Bearer ") === true
        ? authorization.slice(7)
        : null;
    if (refused === null) return answer;
    const outcome = await refreshSignIn(
      refused,
      request.signal,
      () => !request.signal.aborted,
    );
    if ((outcome !== "refreshed" && outcome !== "adopted") || !onOriginSignIn())
      return answer;
    const token = readLeaseBearer(lease);
    if (token === null) return answer;
    const again = await fetchEnvironmentTransport({
      ...request,
      headers: { ...request.headers, Authorization: `Bearer ${token}` },
    });
    if (
      again.status === 401 &&
      (await synchronizeSignIn()) &&
      readLeaseBearer(lease) === token
    )
      rejected = true;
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
    synchronizeSignIn,
    synchronizeTask,
    bindLease,
    accountPresent,
    accountStable,
    candidateState,
    bearerState,
    refreshSignIn,
  };
}
