import { readFileSync } from "node:fs";
import { parseStoredCredentials } from "@traycer/protocol/config/credentials";
import {
  MutableBearerLease,
  readLeaseBearer,
  type BearerLease,
} from "@traycer-clients/shared/auth/bearer-source";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import {
  fetchEnvironmentTransport,
  type EnvironmentCloud,
  type EnvironmentTransport,
} from "@traycer-clients/shared/environment/environment-cloud";
import { config } from "../config";
import { cliError, CLI_ERROR_CODES } from "../runner/errors";
import {
  createCliCredentialsStore,
  withCommitRetry,
} from "../store/credentials-store";
import { cliCredentialsPath } from "../store/paths";
import type { HostAuth } from "./host-auth";
import { matchesTaskSignIn } from "./task-sign-in";

export type SignInSync = "valid" | "transient" | "lost";
export type OwnRefresh =
  | "refreshed"
  | "adopted"
  | "not-own"
  | "rejected"
  | "unreachable";

export interface TaskBearerRequest<T> {
  readonly signal: AbortSignal | null;
  readonly bearer: string | null;
  readonly send: (bearer: string) => Promise<T>;
  readonly isUnauthorized: (answer: T) => boolean;
  readonly recovery?: (
    run: (stillWanted: () => boolean) => Promise<OwnRefresh | "spent">,
  ) => Promise<OwnRefresh | "spent">;
  readonly stillCurrent?: () => boolean;
}

export type TaskBearerSender = <T>(request: TaskBearerRequest<T>) => Promise<T>;

export type SignInRefusal = "changed" | "rejected" | null;

/** Cloud access bound to the command's chosen sign-in policy. */
export interface CliEnvironmentCloud {
  readonly cloud: EnvironmentCloud;
  readonly ended: AbortSignal;
  /**
   * Read after the stored file: `changed` once it no longer holds this command's sign-in, else `rejected`
   * once authn refused the one refresh or the one resend after an accepted one, else null. An unreachable
   * refresh judges nothing.
   */
  readonly signInRefusal: () => SignInRefusal;
  readonly synchronize: () => Promise<SignInSync>;
  readonly sendTask: TaskBearerSender;
  readonly bindLease: (lease: BearerLease) => void;
}

/**
 * The sign-in stored now, read in one synchronous step; null when none is
 * stored or it cannot be read. Strict callers keep the sign-in with which
 * their operation began.
 */
export function storedSignIn(): {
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

/** A task follows the store within the original account and, when known, its family. */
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
  let lease: BearerLease = new MutableBearerLease(auth.token, auth.userId);
  const ended = new AbortController();
  let verifiedToken: string | null = followAccount ? null : auth.token;
  let refreshSpent = false;
  let taskRefresh: {
    readonly refused: string;
    readonly controller: AbortController;
    readonly promise: Promise<OwnRefresh>;
    readonly waiters: Set<() => boolean>;
  } | null = null;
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

  const loseSignIn = () => {
    verifiedToken = null;
    if (followAccount) ended.abort();
  };

  // Serialize adoption so an older store read cannot replace a newer one.
  const synchronize = (): Promise<SignInSync> => {
    const read = async (): Promise<SignInSync> => {
      if (ended.signal.aborted) return "lost";
      const store = createCliCredentialsStore();
      try {
        const stored = await store.read();
        // A concurrent rotation may have confirmed loss during this read.
        if (ended.signal.aborted) return "lost";
        if (
          stored === null ||
          stored.user.id !== auth.userId ||
          stored.token.length === 0 ||
          (followAccount &&
            !matchesTaskSignIn(
              auth.userId,
              originalToken,
              stored.user.id,
              stored.token,
            ))
        ) {
          loseSignIn();
          return "lost";
        }
        if (!followAccount && stored.token !== readLeaseBearer(lease))
          return "lost";
        lease.rotate(stored.token);
        verifiedToken = stored.token;
        return "valid";
      } catch {
        return ended.signal.aborted ? "lost" : "transient";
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
    stillNeeded: () => boolean,
  ): Promise<OwnRefresh> => {
    if (followAccount) {
      const state = await synchronize();
      if (state === "lost") return "not-own";
      if (state === "transient" || signal.aborted || !stillNeeded())
        return "unreachable";
      if (readLeaseBearer(lease) !== refused) return "adopted";
    } else if (readLeaseBearer(lease) !== refused) {
      return "not-own";
    }
    if (signal.aborted || !stillNeeded()) return "unreachable";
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
      ) {
        loseSignIn();
        return "not-own";
      }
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

  const verifiedBearer = async (signal: AbortSignal): Promise<string> => {
    signal.throwIfAborted();
    const state = await synchronize();
    signal.throwIfAborted();
    if (state === "transient") {
      throw cliError({
        code: CLI_ERROR_CODES.AUTH_NETWORK,
        message: "traycer: couldn't read your computers. Try again.",
        details: null,
        exitCode: 1,
      });
    }
    const token = readLeaseBearer(lease);
    if (state === "lost" || token === null || !onOriginSignIn()) {
      throw cliError({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "traycer: sign in again with `traycer login`, then retry.",
        details: null,
        exitCode: 1,
      });
    }
    return token;
  };

  // Each request keeps its own cancellation while live requests share only the
  // current recovery. The final waiter aborts a recovery nobody still needs.
  const recover = async (
    refused: string,
    signal: AbortSignal,
    stillCurrent: () => boolean,
  ): Promise<OwnRefresh> => {
    signal.throwIfAborted();
    let flight = taskRefresh;
    const joined = flight !== null && !flight.controller.signal.aborted;
    if (flight === null || flight.controller.signal.aborted) {
      const controller = new AbortController();
      const waiters = new Set<() => boolean>();
      const promise = refreshSignIn(refused, controller.signal, () =>
        Array.from(waiters).some((wanted) => wanted()),
      );
      flight = { refused, controller, promise, waiters };
      taskRefresh = flight;
      const owned = flight;
      void promise.then(
        () => {
          if (taskRefresh === owned) taskRefresh = null;
        },
        () => {
          if (taskRefresh === owned) taskRefresh = null;
        },
      );
    }
    const wanted = () => !signal.aborted && stillCurrent();
    flight.waiters.add(wanted);
    try {
      const outcome = await untilAborted(flight.promise, signal);
      return joined && (flight.refused !== refused || outcome === "refreshed")
        ? "adopted"
        : outcome;
    } finally {
      flight.waiters.delete(wanted);
      if (flight.waiters.size === 0 && taskRefresh === flight) {
        taskRefresh = null;
        flight.controller.abort();
      }
    }
  };

  // The one task-bearer path: retain the sent token for 401 attribution and
  // retry at most once after a same-account, same-family store read.
  const sendTask: TaskBearerSender = async (request) => {
    const signal = request.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const sent = request.bearer ?? (await verifiedBearer(signal));
    let answer = await request.send(sent);
    if (!request.isUnauthorized(answer) || request.stillCurrent?.() === false)
      return answer;
    let current = await verifiedBearer(signal);
    if (request.stillCurrent?.() === false) return answer;
    if (current === sent) {
      const joined = taskRefresh;
      const ownDemand = () => request.stillCurrent?.() !== false;
      const run = (stillWanted: () => boolean): Promise<OwnRefresh | "spent"> =>
        !stillWanted()
          ? Promise.resolve("spent")
          : recover(sent, signal, stillWanted);
      const outcome = await (request.recovery === undefined
        ? run(ownDemand)
        : request.recovery(run));
      if (outcome === "rejected") rejected = true;
      if (outcome === "spent" || request.stillCurrent?.() === false)
        return answer;
      current = await verifiedBearer(signal);
      if (request.stillCurrent?.() === false) return answer;
      // A flight for another refused bearer does not settle this one.
      let finalOutcome: OwnRefresh | "spent" = outcome;
      if (current === sent && joined !== null && joined.refused !== sent) {
        finalOutcome = await (request.recovery === undefined
          ? run(ownDemand)
          : request.recovery(run));
        if (finalOutcome === "spent" || request.stillCurrent?.() === false)
          return answer;
        current = await verifiedBearer(signal);
      }
      if (finalOutcome === "rejected") rejected = true;
      if (request.stillCurrent?.() === false) return answer;
      if (current === sent && finalOutcome === "unreachable") {
        throw cliError({
          code: CLI_ERROR_CODES.AUTH_NETWORK,
          message: "traycer: couldn't read your computers. Try again.",
          details: null,
          exitCode: 1,
        });
      }
    }
    if (current === sent) return answer;
    signal.throwIfAborted();
    answer = await request.send(current);
    if (request.isUnauthorized(answer)) rejected = true;
    return answer;
  };

  const transport: EnvironmentTransport = async (request) => {
    if (followAccount) {
      return sendTask({
        signal: request.signal,
        bearer: request.headers.Authorization?.startsWith("Bearer ")
          ? request.headers.Authorization.slice("Bearer ".length)
          : null,
        send: (token) =>
          fetchEnvironmentTransport({
            ...request,
            headers: { ...request.headers, Authorization: `Bearer ${token}` },
          }),
        isUnauthorized: (answer) => answer.status === 401,
      });
    }
    const answer = await fetchEnvironmentTransport(request);
    if (answer.status !== 401 || refreshSpent || !onOriginSignIn())
      return answer;
    const refused = readLeaseBearer(lease);
    if (refused === null) return answer;
    refreshSpent = true;
    const outcome = await refreshSignIn(refused, request.signal, () => true);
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
    ended: ended.signal,
    cloud: {
      authnBaseUrl: auth.authnBaseUrl,
      bearer: { kind: "cloud", getBearerToken: () => readLeaseBearer(lease) },
      transport,
      onOriginSignIn,
    },
    signInRefusal: () => {
      if (!onOriginSignIn()) return "changed";
      return rejected ? "rejected" : null;
    },
    synchronize,
    sendTask,
    bindLease,
  };
}
