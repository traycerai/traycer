import {
  directoryRegistrationStore,
  hostVerificationCode,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { registration } from "@traycer-clients/shared/host-client/host-registration";
import { sameSignInSession } from "@traycer-clients/shared/auth/jwt-exp";
import type { RegistryAuthority } from "@traycer-clients/shared/host-client/host-registration";
import {
  isBlockingRefusal,
  type DirectoryResult,
} from "@traycer-clients/shared/host-client/ordered-directory";
import {
  hostRegistryUrl,
  readHostDirectory,
  type BlockedHost,
  type HostRegistryCheck,
  type HostRegistryResult,
  type RegisteredHostList,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  retryListRead,
  type ListRead,
} from "@traycer/protocol/common/list-read";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { DesktopDirectory } from "../../ipc-contracts/host-types";
import type { IpcDesktopAuthSession } from "../ipc/runner-ipc-bridge";
import { log } from "../app/logger";
import { config } from "../../config";

export type DesktopView = Extract<
  DirectoryResult,
  { kind: "partial" | "complete" }
>;
export type ListTransport = (
  url: string,
  token: string,
  label: ListRead,
  check: HostRegistryCheck | void,
  signal: AbortSignal,
  projection: "ordered",
) => Promise<HostRegistryResult>;

export interface DirectoryLogin {
  coverageLost?: (revision: number) => void;
  authority: RegistryAuthority;
  credential(): { bearer: string; signal: AbortSignal };
}

const logins = new WeakMap<
  IpcDesktopAuthSession,
  { login: DirectoryLogin; update(): void }
>();

// One population across the independent fleet, browser and document readers.
// A bearer refresh invalidates the transport alone. Losing verification or
// replacing the login permanently closes every handle, even on re-entry.
export function directoryLogin(
  session: IpcDesktopAuthSession,
): DirectoryLogin | null {
  const snapshot = session.get();
  if (!snapshot.verified || !snapshot.profile || !snapshot.token) return null;
  const prior = logins.get(session);
  // A fleet refresh can be issued by an earlier listener on this same change.
  if (prior) {
    prior.update();
    if (!prior.login.authority.signal.aborted) return prior.login;
  }
  const { userId } = snapshot.profile;
  const lifetime = new AbortController();
  let attempt = new AbortController();
  let bearer = snapshot.token;
  const login: DirectoryLogin = {
    authority: {
      userId,
      // Both combined list endpoints require authn's single directory
      // snapshot across the serving pool and supported rollback versions.
      coverage: "coherent",
      signal: lifetime.signal,
      canAccess: (_id, owner) => owner.kind === "team" || owner.id === userId,
    },
    credential: () => ({ bearer, signal: attempt.signal }),
  };
  const update = () => {
    if (lifetime.signal.aborted) return;
    const next = session.get();
    if (
      !next.verified ||
      !next.token ||
      next.profile?.userId !== userId ||
      !sameSignInSession(bearer, next.token)
    ) {
      session.off("change", update);
      logins.delete(session);
      lifetime.abort();
    } else if (next.token !== bearer) {
      const old = attempt;
      bearer = next.token;
      attempt = new AbortController();
      old.abort();
    }
  };
  logins.set(session, { login, update });
  session.on("change", update);
  return login;
}

// Only live dialogs need observations. A conflicting pair can leave the
// same "withheld" lookup, so compare the actual directory row.
const reviews = new Set<{
  login: DirectoryLogin;
  hostId: string;
  code: string;
  current: boolean;
}>();

export function watchKeyReview(
  login: DirectoryLogin,
  hostId: string,
  code: string,
) {
  const review = { login, hostId, code, current: true };
  reviews.add(review);
  return {
    current: () => review.current,
    dispose: () => {
      reviews.delete(review);
    },
  };
}

function canReviewHostKey(
  row: HostListItem,
  userId: string,
  registry: string,
): boolean {
  if (
    row.owner?.kind !== "user" ||
    row.owner.id !== userId ||
    row.registrationRevision !== undefined
  )
    return false;
  const prior = directoryRegistrationStore()?.legacy(registry, row.hostId);
  const offered = registration(row);
  return (
    !!prior &&
    !!offered &&
    prior.publicKey !== offered.publicKey &&
    (prior.pqPublicKey === null || offered.pqPublicKey !== null)
  );
}

export function readDesktopDirectory(options: {
  service: string;
  login: DirectoryLogin;
  caller: object;
  read: ListRead;
  check: HostRegistryCheck | undefined;
  transport: ListTransport;
  current(): boolean;
  changed: ((view: DesktopView) => void) | null;
  blocked: BlockedHost[];
  rawIds: Set<string>;
}): Promise<DirectoryResult> {
  const {
    login,
    caller,
    current,
    changed,
    read,
    check,
    transport,
    blocked,
    rawIds,
  } = options;
  const { authority, credential } = login;
  return readHostDirectory(
    options.service,
    credential().bearer,
    {
      authority,
      caller,
      current,
      credential,
      check,
      info: (line) => log.info(line),
      coverageLost: (revision) => login.coverageLost?.(revision),
      checkReviews(lookup) {
        for (const review of reviews) {
          if (review.login !== login || !review.current) continue;
          const row = lookup(review.hostId);
          if (row === undefined) continue;
          review.current =
            row !== null &&
            row.owner?.kind === "user" &&
            row.owner.id === authority.userId &&
            row.registrationRevision === undefined &&
            hostVerificationCode(
              row.hostId,
              row.publicKey,
              row.pqPublicKey ?? null,
            ) === review.code;
        }
      },
      listedRefusal(row) {
        blocked.push({
          hostId: row.hostId,
          displayName: row.displayName,
          staging: config.environment === "staging",
          canVerify: canReviewHostKey(
            row,
            authority.userId,
            hostRegistryUrl(options.service),
          ),
        });
      },
      live: changed
        ? {
            current,
            bearer: () => credential().bearer,
            changed(view) {
              // An overlapping window read can leave a blocked row out of
              // the live slots. Its ID must still prevent a false removal.
              changed(
                view.kind === "partial"
                  ? { ...view, ids: new Set([...view.ids, ...rawIds]) }
                  : view,
              );
            },
          }
        : undefined,
    },
    async (url, token, base, signal, correction) => {
      const answer = await transport(
        url,
        token,
        correction ? retryListRead(read) : read,
        base,
        signal,
        "ordered",
      );
      if (!signal.aborted && answer.kind === "ok") {
        blocked.length = 0;
        rawIds.clear();
        for (const row of answer.response.hosts) rawIds.add(row.hostId);
      }
      return answer;
    },
  );
}

export function registeredHostList(
  view: DesktopView,
  blocked: readonly BlockedHost[],
): {
  response: RegisteredHostList;
  directory: DesktopDirectory;
} {
  const hosts: HostListItem[] = [];
  const decisions: DesktopDirectory["decisions"][number][] = [];
  for (const id of view.ids) {
    const result = view.lookup(id);
    if (result.kind === "present") {
      hosts.push(result.row);
      decisions.push([id, { kind: "present", observedAt: result.observedAt }]);
    } else if (result.kind === "withheld") {
      decisions.push([
        id,
        { kind: result.kind, reason: result.reason, display: result.display },
      ]);
    } else decisions.push([id, result]);
  }
  const blockedHosts = blocked.filter((row) => {
    const result = view.lookup(row.hostId);
    return result.kind === "withheld" && isBlockingRefusal(result.reason);
  });
  return {
    response: { hosts, ...(blockedHosts.length ? { blockedHosts } : {}) },
    directory: {
      membership: view.membership,
      coverageRevision: view.coverageRevision,
      // The decisions carry withheld rows separately from list coverage.
      complete: view.coverageLost
        ? !view.coverageLost.aborted
        : view.kind === "complete" && !!view.enumerate(),
      decisions,
    },
  };
}

export function releasedList(response: RegisteredHostList): RegisteredHostList {
  return {
    ...response,
    hosts: response.hosts.map(
      ({ registrationRevision: _revision, ...row }) => row,
    ),
  };
}
