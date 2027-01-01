import {
  listCheckUnsupported,
  readListCheckResponse,
  type ListCheckAttempt,
  type ListCheckCandidate,
  type ListCheckFallback,
  type ListCheckReader,
  type ListCheckScope,
} from "@traycer/protocol/common/list-check-reader";
import { listVolume } from "@traycer/protocol/common/list-volume";
import {
  LIST_READ_HEADER,
  retryListRead,
  type ListRead,
} from "@traycer/protocol/common/list-read";
import {
  hostListResponseSchema,
  type HostListItem,
  type HostListResponse,
  type HostOwnerPrincipal,
  type HostProfile,
  type HostSandboxState,
  type HostStatusDTO,
} from "@traycer/protocol/host/host-status";
import type { CloudBearerSource } from "../auth/bearer-source";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import type { AuthEra } from "../auth/request-context-provider";
import { HOST_REGISTRATION_INCLUDE } from "@traycer/protocol/framework/host-registration";
import { applyHostKeyPins, applyHostKeyPinsDeferred } from "./host-key-pin";
import {
  DirectoryIssue,
  type DirectoryRead as OrderedDirectoryRead,
  type DirectoryResult,
} from "./ordered-directory";
import { isSandboxFrozenInEffect } from "./sandbox-control";
import type { HostDirectoryEntry } from "./host-directory";
import type { HostFleetRoute } from "../host-selection/selection-authority-contract";

/** An arrival joined to older work still needs a fresh listing on a miss.
 * The callback stays in the renderer and never travels over IPC. */
export type DirectoryRead = ListRead | { readonly joined: () => void };

/**
 * Remote-host discovery for Remote Host Support S1 (Architecture §7, §9).
 *
 * `fetchRegisteredHostsViaHttp` is the raw `GET /api/v3/hosts` call — a pure
 * HTTP helper (sibling to `auth-validation.ts`) that authenticates with the
 * user bearer and returns the parsed status envelope. Like the auth helpers it
 * is transport-only, so a shell may run it wherever CORS permits: desktop runs
 * it in Electron main (renderer-origin CORS would otherwise block authn-v3,
 * whose CORS allow-list is the web dashboard origin only), browser/dev shells
 * call it directly. The renderer reaches it through
 * `IRunnerHost.listRegisteredHosts(...)`.
 *
 * The GUI's `HostDirectoryService` composes `RemoteHostFetcher` with the runner
 * host's local snapshot. `fetchRemoteHosts` is the empty default the service
 * falls back to; `createRemoteHostFetcher` builds the real fetcher (used to feed
 * remote entries into the connectable directory in S2, once a relay exists).
 */

/** Per-request budget, mirrors the auth helper's `AUTH_FETCH_TIMEOUT_MS`. */
const HOST_LIST_FETCH_TIMEOUT_MS = 10_000;

/** Desktop diagnostics contain no dialable host records. */
export interface BlockedHost {
  readonly hostId: string;
  readonly displayName: string | null;
  readonly canVerify: boolean;
  readonly staging: boolean;
}

export type RegisteredHostList = HostListResponse & {
  readonly blockedHosts?: readonly BlockedHost[];
};

/**
 * Outcome of a `GET /api/v3/hosts` call. A discriminated, structured-clone-safe
 * shape (mirrors the auth outcomes) so it crosses the Electron IPC boundary
 * unchanged:
 *  - `ok`            — the validated envelope.
 *  - `unauthorized`  — the bearer was rejected (401/403); the caller decides
 *                      whether to revalidate. Never destructive here.
 *  - `network-error` — transient transport/timeout/5xx or a malformed body; the
 *                      query layer surfaces it as retriable, not "no hosts".
 */
export type HostListFetchResult =
  | { readonly kind: "ok"; readonly response: RegisteredHostList }
  | { readonly kind: "unauthorized"; readonly status?: 401 | 403 }
  | { readonly kind: "network-error" };

/**
 * Every OSS reader of the registry opts into `include=sandboxState`: without
 * it authn returns no `kind: sandbox` rows at all, and with it every row
 * carries `sandboxState`, `sandboxFrozen` and `profile` (nullable). A released
 * client never sends it, so it keeps the row set and shape it parses.
 *
 * And into `owner`: the row's owner principal, a team named, so the host list
 * groups a team's hosts under it. An authn that does not know the token ignores
 * it (`parseHostListIncludes` reads only the tokens it knows) and the rows
 * carry no `owner`. Ordered admission requires an explicit owner.
 */
const HOSTS_INCLUDE = "sandboxState,owner,pqKey";

export function hostRegistryUrl(authnBaseUrl: string): string {
  return new URL(
    "api/v3/hosts",
    authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`,
  ).href;
}

function hostsApiUrl(authnBaseUrl: string, include: string): string {
  const url = new URL(hostRegistryUrl(authnBaseUrl));
  url.searchParams.set("include", include);
  return url.toString();
}

export async function fetchRegisteredHostsViaHttpWithSignal(
  authnBaseUrl: string,
  bearerToken: string,
  signal: AbortSignal | null,
): Promise<HostListFetchResult> {
  const result = await fetchRegisteredHostsUnpinnedWithSignal(
    authnBaseUrl,
    bearerToken,
    signal,
  );
  if (result.kind !== "ok") return result;
  const pinned = await applyHostKeyPinsDeferred(result.response.hosts);
  pinned.notify();
  listVolume.note("hosts", "accepted");
  return { kind: "ok", response: { ...result.response, hosts: pinned.hosts } };
}

const ORDERED_INCLUDE = HOSTS_INCLUDE + "," + HOST_REGISTRATION_INCLUDE;

export interface OrderedHostRead extends OrderedDirectoryRead {
  readonly budgetMs?: number;
  /** The base belongs to this caller, authority generation, credential and include set. */
  readonly check?: HostRegistryCheck;
  /** Same-login replacement aborts just the retired transport. */
  credential?(): { bearer: string; signal: AbortSignal };
}

export function fetchRegisteredHostsViaHttp(
  service: string,
  bearerToken: string,
  read: OrderedHostRead,
): Promise<DirectoryResult>;
export function fetchRegisteredHostsViaHttp(
  service: string,
  bearerToken: string,
  read: void,
): Promise<HostListFetchResult>;
export function fetchRegisteredHostsViaHttp(
  service: string,
  bearerToken: string,
  read: OrderedHostRead | void,
): Promise<HostListFetchResult | DirectoryResult> {
  return read
    ? readHostDirectory(service, bearerToken, read, orderedTransport)
    : fetchRegisteredHostsViaHttpWithSignal(service, bearerToken, null);
}

type RegistryTransport = (
  service: string,
  bearer: string,
  check: HostRegistryCheck | undefined,
  signal: AbortSignal,
  correction: boolean,
) => Promise<HostRegistryResult>;

const orderedTransport: RegistryTransport = (
  service,
  token,
  check,
  signal,
  correction,
) => {
  const label = correction
    ? retryListRead("shared-client:user-action")
    : "shared-client:user-action";
  return check
    ? readRegistry(service, token, label, check, ORDERED_INCLUDE, signal)
    : fetchRegisteredHostsWithSignal(
        service,
        token,
        signal,
        label,
        ORDERED_INCLUDE,
      );
};

/** One issue, deadline and correction policy, including shells still on the
 * released include set. The transport never applies pins. */
export function readHostDirectory(
  service: string,
  bearer: string,
  read: OrderedHostRead,
  transport: RegistryTransport,
): Promise<DirectoryResult> {
  return orderedHosts(service, bearer, read, transport, false);
}

async function orderedHosts(
  service: string,
  bearer: string,
  read: OrderedHostRead,
  transport: RegistryTransport,
  correction: boolean,
): Promise<DirectoryResult> {
  const { authority } = read;
  if (authority.signal.aborted || !read.current()) return { kind: "discarded" };
  let registry: string;
  try {
    registry = hostRegistryUrl(service);
  } catch (cause) {
    return { kind: "failed", cause };
  }
  const deadline = composeRequestAbort(
    authority.signal,
    correction
      ? HOST_LIST_FETCH_TIMEOUT_MS
      : Math.min(
          read.budgetMs ?? HOST_LIST_FETCH_TIMEOUT_MS,
          HOST_LIST_FETCH_TIMEOUT_MS,
        ),
  );
  const issue = new DirectoryIssue(registry, read, correction);
  const failure = (cause: unknown): DirectoryResult =>
    !issue.current()
      ? { kind: "discarded" }
      : { kind: "failed", cause: deadline.signal.aborted ? "timeout" : cause };
  let check = issue.corrective ? undefined : read.check;
  try {
    for (;;) {
      const credential = read.credential?.();
      const token = credential?.bearer ?? bearer;
      if (credential?.signal.aborted || !issue.current())
        return { kind: "discarded" };
      const attempt = new AbortController();
      issue.useTransport(attempt.signal);
      const stop = () => attempt.abort();
      deadline.signal.addEventListener("abort", stop, { once: true });
      credential?.signal.addEventListener("abort", stop, { once: true });
      let candidate: ListCheckCandidate<HostListResponse> | undefined;
      try {
        const answer: HostRegistryResult = await untilAborted(
          transport(service, token, check, attempt.signal, correction),
          attempt.signal,
        );
        candidate = answer.candidate;
        if (deadline.signal.aborted) return failure("timeout");
        if (credential?.signal.aborted) continue;
        if (answer.kind !== "ok") return failure(answer);
        const result = await untilAborted(
          issue.accept(answer.response.hosts),
          attempt.signal,
        );
        if (deadline.signal.aborted) return failure("timeout");
        if (credential?.signal.aborted) continue;
        if (!issue.current()) return { kind: "discarded" };
        if (
          result.kind === "complete" &&
          result.enumerate() &&
          check?.current()
        )
          candidate?.commit();
        if (result.kind === "partial" || result.kind === "complete")
          listVolume.note("hosts", "accepted");
        return issue.current() ? result : { kind: "discarded" };
      } catch (cause) {
        if (
          credential?.signal.aborted &&
          !deadline.signal.aborted &&
          issue.current()
        )
          continue;
        return failure(cause);
      } finally {
        if (credential?.signal.aborted) check = undefined;
        candidate?.discard();
        deadline.signal.removeEventListener("abort", stop);
        credential?.signal.removeEventListener("abort", stop);
      }
    }
  } finally {
    deadline.clear();
    const demand = issue.finish();
    const live = demand?.live;
    if (demand && live?.current() && !authority.signal.aborted) {
      void orderedHosts(
        service,
        live.bearer(),
        { ...demand, current: () => live.current() },
        transport,
        true,
      );
    }
  }
}

export interface HostRegistryCheck {
  reader: ListCheckReader;
  order?: number;
  authority: ListCheckScope["authority"];
  current(): boolean;
  /** A directory caller can still need its own answer after a newer fleet won. */
  deliverSuperseded?: boolean;
  /** Stop new fleet requests while preserving the outcome of in-flight reads. */
  fleetSuperseded?(): boolean;
  fallback(reason: ListCheckFallback): void;
}

export type HostRegistryResult = HostListFetchResult & {
  readonly candidate?: ListCheckCandidate<HostListResponse>;
  readonly discarded?: boolean;
};

/** The caller must apply host key pins before publishing or using these rows. */
export async function fetchRegisteredHostsUnpinned(
  authnBaseUrl: string,
  bearerToken: string,
  read: ListRead | void,
  check: HostRegistryCheck | void,
  signal: AbortSignal | void,
): Promise<HostRegistryResult> {
  if (!check)
    return fetchRegisteredHostsUnpinnedWithSignal(
      authnBaseUrl,
      bearerToken,
      signal ?? null,
      read,
    );

  return readRegistry(
    authnBaseUrl,
    bearerToken,
    read,
    check,
    HOSTS_INCLUDE,
    signal ?? null,
  );
}

async function readRegistry(
  authnBaseUrl: string,
  bearerToken: string,
  read: ListRead | void,
  check: HostRegistryCheck,
  include: string,
  signal: AbortSignal | null,
): Promise<HostRegistryResult> {
  const abort = composeRequestAbort(signal, HOST_LIST_FETCH_TIMEOUT_MS);
  const service = authnBaseUrl.endsWith("/")
    ? authnBaseUrl
    : `${authnBaseUrl}/`;
  const label = read ?? "shared-client:user-action";
  // A newer publication can win before dispatch or between attempts. Only
  // discard a superseded read when no dispatched request failed.
  let canDiscard = () => true;
  let failure: HostListFetchResult = { kind: "network-error" };
  let pendingRecovery: "invalid" | "unsupported" | null = null;
  const discardedFleet = { kind: "network-error", discarded: true } as const;
  try {
    const candidate = await check.reader.read({
      scope: {
        operation: "hosts",
        service,
        authority: check.authority,
        query: { include },
      },
      ...(check.order === undefined ? {} : { order: check.order }),
      current: () => !abort.signal.aborted && check.current(),
      decode: (body) => hostListResponseSchema.parse(body),
      fallback: check.fallback,
      send: async (attempt, dispatch) => {
        if (check.fleetSuperseded?.()) {
          failure = discardedFleet;
          throw new Error("Registry read superseded");
        }
        const retry = attempt.kind === "ordinary" && attempt.recovery;
        const attribution = retry ? retryListRead(label) : label;
        if (!dispatch()) throw new Error("Registry read superseded");
        canDiscard = () => false;
        pendingRecovery = null;
        const response = await sendRegistryRequest(
          service,
          bearerToken,
          abort.signal,
          attribution,
          attempt,
          include,
        );
        if (response.ok) {
          const answer = await readListCheckResponse(response);
          if (attempt.kind === "conditional") pendingRecovery = "invalid";
          // The reader skips decode after supersession. Validate an ordinary
          // GET here only in that case, so a bad body still counts as a failure.
          canDiscard = () =>
            attempt.kind === "conditional" ||
            (answer.kind === "response" &&
              hostListResponseSchema.safeParse(answer.body).success);
          return answer;
        }
        if (attempt.kind === "conditional") {
          const body: unknown =
            response.status === 400
              ? await response.json().catch(() => null)
              : null;
          const code =
            body &&
            typeof body === "object" &&
            "code" in body &&
            typeof body.code === "string"
              ? body.code
              : null;
          if (
            listCheckUnsupported("hosts", response.status, {
              serviceRefusal: code !== null,
              code,
              spentTeamHost: false,
              hasCodeHeader: false,
            })
          ) {
            void response.body?.cancel().catch(() => undefined);
            canDiscard = () => true;
            pendingRecovery = "unsupported";
            return { kind: "unsupported" };
          }
        }
        failure = registryFailure(response);
        throw new Error("Registry read failed");
      },
    });
    if (
      !candidate &&
      check.fleetSuperseded?.() &&
      !abort.signal.aborted &&
      check.current() &&
      canDiscard()
    )
      return discardedFleet;
    // Publication can suppress a refusal or the recovery of a completed
    // check. Only the caller gets this result. A dispatched GET already
    // spent the recovery, even if it failed.
    if (
      !candidate &&
      !abort.signal.aborted &&
      check.deliverSuperseded &&
      check.current()
    ) {
      if (!pendingRecovery) return failure;
      check.fallback(pendingRecovery);
      return await fetchRegisteredHostsWithSignal(
        service,
        bearerToken,
        abort.signal,
        retryListRead(label),
        include,
      );
    }
    return candidate
      ? { kind: "ok", response: candidate.value, candidate }
      : !abort.signal.aborted && !check.current() && canDiscard()
        ? { kind: "network-error", discarded: true }
        : { kind: "network-error" };
  } catch {
    return failure;
  } finally {
    abort.clear();
  }
}

/** Like the unpinned read, with caller cancellation. */
export async function fetchRegisteredHostsUnpinnedWithSignal(
  authnBaseUrl: string,
  bearerToken: string,
  signal: AbortSignal | null,
  read: ListRead | void,
): Promise<HostListFetchResult> {
  // Compose the deadline without relying on AbortSignal.timeout on iOS.
  const abort = composeRequestAbort(signal, HOST_LIST_FETCH_TIMEOUT_MS);
  try {
    return await fetchRegisteredHostsWithSignal(
      authnBaseUrl,
      bearerToken,
      abort.signal,
      read ?? "shared-client:user-action",
      HOSTS_INCLUDE,
    );
  } finally {
    abort.clear();
  }
}

function sendRegistryRequest(
  service: string,
  bearerToken: string,
  signal: AbortSignal,
  read: ListRead,
  attempt: ListCheckAttempt,
  include: string,
): Promise<Response> {
  const conditional = attempt.kind === "conditional";
  const url = conditional
    ? new URL(attempt.path.slice(1), service).href
    : hostsApiUrl(service, include);
  const header = listVolume.header(read, true);
  return listVolume.dispatch(header, () =>
    fetch(url, {
      method: conditional ? attempt.method : "GET",
      headers: {
        [LIST_READ_HEADER]: header,
        Authorization: `Bearer ${bearerToken}`,
        Accept: "application/json",
        ...(conditional ? { "Content-Type": "application/json" } : {}),
      },
      ...(conditional ? { body: attempt.body } : {}),
      redirect: "manual",
      signal,
    }),
  );
}

function registryFailure(response: Response): HostListFetchResult {
  void response.body?.cancel().catch(() => undefined);
  return response.status === 401 || response.status === 403
    ? { kind: "unauthorized", status: response.status }
    : { kind: "network-error" };
}

async function fetchRegisteredHostsWithSignal(
  authnBaseUrl: string,
  bearerToken: string,
  signal: AbortSignal,
  read: ListRead,
  include: string,
): Promise<HostListFetchResult> {
  let response: Response;
  try {
    response = await sendRegistryRequest(
      authnBaseUrl,
      bearerToken,
      signal,
      read,
      { kind: "ordinary", recovery: false },
      include,
    );
  } catch {
    // A thrown `fetch` — transport failure or the per-attempt timeout — is
    // transient and retriable.
    return { kind: "network-error" };
  }

  if (response.status < 200 || response.status >= 300)
    return registryFailure(response);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { kind: "network-error" };
  }

  const parsed = hostListResponseSchema.safeParse(body);
  if (!parsed.success) {
    if (include === ORDERED_INCLUDE) throw new SyntaxError("Invalid host list");
    // A 2xx that does not match the contract (proxy HTML, a server-side shape
    // drift) is treated as transient rather than mis-rendered — the mirror
    // fails closed (see `host-status.ts`).
    return { kind: "network-error" };
  }
  return { kind: "ok", response: parsed.data };
}

/**
 * A remote `HostDirectoryEntry` enriched with the live status DTO (Architecture
 * §7). Structurally a superset of `HostDirectoryEntry`, so it satisfies every
 * base-directory consumer while carrying the DTO for status-aware surfaces.
 *
 * `publicKey` is the host's registry-published static X25519 key — carried
 * through from the DTO so the S2 remote transport (T12) can run the Noise-NK
 * handshake to the right host. It is present from S1 (the DTO always carries it)
 * even though the host is not connectable until the relay lands.
 */
export type RemoteHostDirectoryEntry = HostDirectoryEntry & {
  /** Registry ownership is independent of physical/sandbox lifecycle. */
  readonly owner: HostOwnerPrincipal | null;
  readonly remoteStatus: HostStatusDTO;
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  readonly registrationRevision?: string;
  /**
   * The fuse-vs-lease RECOVERY-DIAL window (F7, narrowed by the cold review's
   * P1): `true` when the cloud says `offline` but the host was seen recently
   * enough that the relay's host-leg fuse COULD still be holding its socket.
   * Recency is NOT attachment evidence - a host that cleanly detached or
   * crashed a minute ago carries exactly the same recent `lastSeenAt` as a
   * lease lapse the fuse is riding out - so this flag never upgrades the
   * `offline` verdict itself. Its ONLY consumer is
   * {@link isConfirmedTransportRefusal}, which lets a recovery dial be
   * attempted inside the window; whether the host is actually alive is settled
   * by that dial's outcome (a ready live session), never by this flag.
   * Computed once at projection time from `remoteStatus.lastSeenAt`
   * (see {@link isWithinRelayFuseGrace}) so the render-time gates stay pure.
   * Always `false` for any connectivity other than `offline`.
   */
  readonly relayFuseGrace: boolean;
  /**
   * The registry's sandbox facts for a `kind: sandbox` host, `null` for a
   * physical computer. Alongside ownership it decides what `OPEN` presents;
   * only an actual sandbox may need waking before a tab can dial it.
   */
  readonly sandbox: RemoteHostSandboxFacts | null;
};

/** A sandbox host's lifecycle facts, as `GET /api/v3/hosts` reported them. */
export interface RemoteHostSandboxFacts {
  /** `null` before the control plane's first state post. */
  readonly state: HostSandboxState | null;
  /**
   * Frozen for lack of credits, in effect: the registry's stored flag, which
   * a destroyed row keeps, folded with `state` at fetch time
   * (`isSandboxFrozenInEffect`), so a terminal row never reads frozen.
   */
  readonly frozen: boolean;
  readonly profile: HostProfile | null;
  /**
   * The owning team's name when a team owns this sandbox, from the row's
   * `owner`; `null` for the caller's own sandbox and for a row the registry
   * sent without `owner`. A team sandbox that is not a pod asks before a wake,
   * because the wake is billed to the person who opens it.
   */
  readonly ownerTeamName: string | null;
  /**
   * The owning team's id, beside its name and on the same rule: what the
   * team-host surfaces key on (the first-tab disclosure's readers, a removed
   * member's tiles), since a team's name is not unique.
   */
  readonly ownerTeamId: string | null;
}

/**
 * Narrows a directory entry to a remote one carrying its status DTO + public
 * key. Used by the remote transport branch in `useHostClientFor` to reach the
 * Noise-NK host key without widening the base `HostDirectoryEntry` shape.
 */
export function isRemoteHostDirectoryEntry(
  entry: HostDirectoryEntry,
): entry is RemoteHostDirectoryEntry {
  return (
    entry.kind === "remote" && "remoteStatus" in entry && "publicKey" in entry
  );
}

/**
 * A registry row's {@link HostFleetRoute}. `offline` splits by the same rule
 * the dial gate applies ({@link isConfirmedTransportRefusal} with no
 * session): past the relay fuse window it is refused, inside it a recovery
 * dial.
 */
export function relayFleetRoute(
  connectivity: HostStatusDTO["connectivity"],
  withinRelayFuseGrace: boolean,
): HostFleetRoute {
  switch (connectivity) {
    case "connectable":
      return "relay";
    case "unknown":
    case "local-only":
      return "relay-unconfirmed";
    case "offline":
      return withinRelayFuseGrace ? "relay-recovery" : "relay-refused";
  }
}

/** {@link relayFleetRoute} for a directory entry; a non-registry entry is `direct`. */
export function directoryFleetRoute(entry: HostDirectoryEntry): HostFleetRoute {
  if (!isRemoteHostDirectoryEntry(entry)) return "direct";
  return relayFleetRoute(entry.remoteStatus.connectivity, entry.relayFuseGrace);
}

/** Whether a directory entry carries actual sandbox lifecycle facts. */
export function isSandboxHostDirectoryEntry(
  entry: HostDirectoryEntry,
): boolean {
  return isRemoteHostDirectoryEntry(entry) && entry.sandbox !== null;
}

/**
 * WHY a directory entry cannot be dialed — the distinction the coarse bit
 * erases.
 *
 * `HostTransportDialability` answers one question ("can this client dial it?")
 * and that is the right question for the transport. It is the wrong question
 * for the UI, because two very different situations collapse into
 * `not-dialable`:
 *
 *  - `offline`         — the host is positively not attached. Saying so is
 *                        honest, and this is the only one that may render as
 *                        "offline" or count as evidence a host is dead.
 *                        (Inside the relay-fuse window a recovery DIAL is
 *                        still attempted - see `isConfirmedTransportRefusal` -
 *                        but the verdict stays `offline`: recency cannot
 *                        distinguish a lease lapse from a clean detach or a
 *                        crash, so it never upgrades the death semantic.)
 *  - `indeterminate`   — the cloud could not read liveness. We learned NOTHING.
 *                        Rendering it as dead is the false-Offline-when-blind
 *                        bug, one layer below where that rule is usually
 *                        stated: a single degraded Redis read must not replace
 *                        a live chat with a "host is offline" banner.
 *
 * Derived in ONE place on purpose. The previous shape had each consumer read
 * the coarse boolean and reach its own conclusion, which is how the presenter
 * and the tiles ended up disagreeing about the same host. A consumer may
 * legitimately treat two of these the same — but it has to say so against the
 * named verdict, not by never learning the difference.
 */
export type HostUnavailability = "offline" | "indeterminate";

/**
 * The relay DO's hard cap on how long a host leg may stay attached without a
 * fresh re-auth: the base host-leg interval (15 min) times the emergency fuse
 * multiplier, clamped to 4h (workers/relay-do `MAX_REAUTH_INTERVAL_MS`). During
 * a credential-plane incident an operator raises that multiplier, so the relay
 * keeps holding a host's socket for up to this long while authn's 15-min
 * presence lease has already lapsed - the false-`offline` window this bound
 * reconciles. Mirrored here because the OSS client cannot import the worker's
 * config (exactly as `host-transport/remote/config.ts` already mirrors the
 * relay's re-auth cadences); it MUST track that worker constant.
 */
export const RELAY_FUSE_MAX_ATTACH_MS = 4 * 60 * 60 * 1000;

/**
 * How far AHEAD of this client's clock a `lastSeenAt` may sit and still anchor
 * the fuse window. `lastSeenAt` is stamped by the cloud, so a client clock
 * lagging the server by a little legitimately reads a just-seen host as "seen
 * in the future" - refusing those outright would deny the recovery dial to
 * exactly the freshest candidates. Past this allowance the timestamp is not
 * skew but a corrupt anchor, and a corrupt future timestamp must not hold the
 * dial window open (a negative age reads as "within grace" for as long as it
 * takes the clock to catch up to it). Five minutes is generous against real
 * NTP drift while staying tiny next to the 4h window it guards.
 */
export const RELAY_FUSE_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Whether an `offline` verdict is recent enough that the relay's host-leg fuse
 * COULD still be holding the leg (F7), i.e. whether a recovery dial is worth
 * attempting.
 *
 * authn's presence lease expires ~15 min after a host stops re-asserting, but
 * during a credential-plane incident the relay keeps an attached leg up to
 * {@link RELAY_FUSE_MAX_ATTACH_MS}. In that window the cloud reports `offline`
 * for a host the relay may still hold. Crucially, recency is NOT attachment
 * evidence: a host that cleanly detached, crashed, or lost power a minute ago
 * stops advancing `lastSeenAt` in exactly the same way, so inside the window
 * the two cases are observationally identical from this DTO. This predicate
 * therefore bounds only WHERE A RECOVERY DIAL IS WORTH ATTEMPTING
 * (`isConfirmedTransportRefusal`); it must never stand in for liveness - the
 * dial's own outcome (a ready session, or a failure) is what settles that.
 * Past the cap the fuse has certainly blown and even the dial is refused.
 * Never grace for a null/unparseable `lastSeenAt` (nothing anchors the
 * window) or a non-`offline` verdict.
 *
 * `nowMs` is passed in rather than read here so every caller stays pure; the
 * projection reads the clock once at fetch time.
 */
export function isWithinRelayFuseGrace(
  status: HostStatusDTO,
  nowMs: number,
): boolean {
  if (status.connectivity !== "offline") {
    return false;
  }
  if (status.lastSeenAt === null) {
    return false;
  }
  const lastSeenMs = Date.parse(status.lastSeenAt);
  if (Number.isNaN(lastSeenMs)) {
    return false;
  }
  const ageMs = nowMs - lastSeenMs;
  if (ageMs < -RELAY_FUSE_MAX_CLOCK_SKEW_MS) {
    // A `lastSeenAt` further ahead of this clock than plausible skew is a
    // corrupt anchor, not a recent sighting: its negative age would otherwise
    // read as "within grace" until the clock catches up to it. A small future
    // value (client clock lagging the cloud stamp) still anchors the window.
    return false;
  }
  return ageMs < RELAY_FUSE_MAX_ATTACH_MS;
}

/**
 * The reason an entry is not dialable, or `null` when it is.
 *
 * A `remote` entry carries the cloud's verdict on itself (`remoteStatus`).
 * Anything else — a local host, a mock, or the non-dialable twin the directory
 * substitutes for this machine while its process is down — has no relay
 * verdict to consult and reports `offline`, which is correct for it: locality
 * is decided by a direct read of the process, never by this.
 *
 * | liveness      | verdict           |
 * | ------------- | ----------------- |
 * | `connectable` | `null` (dialable) |
 * | `offline`     | `offline`         |
 * | `unknown`     | `indeterminate`   |
 * | `local-only`  | `indeterminate`   |
 *
 * `local-only` is a retired wire value that no server emits: it once meant
 * "the owner's plan has no remote hosts" and carried no liveness evidence at
 * all. Remote hosts are available on every plan, so it is read as the absence
 * of an answer and never as a death claim.
 */
export function hostUnavailability(
  entry: HostDirectoryEntry,
): HostUnavailability | null {
  if (entry.transportDialability === "dialable") {
    return null;
  }
  if (!isRemoteHostDirectoryEntry(entry)) {
    return "offline";
  }
  switch (entry.remoteStatus.connectivity) {
    case "offline":
      return "offline";
    case "unknown":
    case "local-only":
      return "indeterminate";
    case "connectable":
      // Unreachable in practice (`connectable` is exactly what makes an entry
      // `dialable` above). Reported as indeterminate rather than offline so a
      // future mapper change that breaks that correspondence degrades into
      // "we don't know" instead of into a false death claim.
      return "indeterminate";
  }
}

/**
 * Whether the directory is POSITIVELY refusing this route, as opposed to
 * failing to answer.
 *
 * One refusal is real and permanent-until-something-changes: the host is
 * confirmed detached (`offline`).
 *
 * `indeterminate` is not a refusal — it is the absence of an answer, and the
 * transport's response to an absent answer is to try.
 *
 * `hasReadyLiveSession` outranks ALL of it, and that is the single rule this
 * function exists to state once:
 *
 *   **a ready live session keeps the transport alive under any verdict;
 *   confirmed refusals gate NEW dials only.**
 *
 * Two authorities used to answer this and they disagreed. `useHostReachability`
 * already held that an open E2E session outranks a cloud verdict, while this
 * gate never saw session evidence and nulled the key anyway — so the registries
 * released the very handle the hook was protecting, and the committed tests
 * pinned both halves of the contradiction.
 *
 * The hook's side is the correct one, and the asymmetry is the reason: an open
 * session is firsthand, present-tense proof, while a verdict is a lease read
 * that is second-hand and possibly minutes stale. If the host really is dead
 * the session discovers it through its own death path within seconds and tears
 * down for a reason it actually observed. Killing it from a directory read
 * instead replaces a working tab with a dead one on weaker evidence — and if
 * the read was wrong, nothing brings the tab back.
 *
 * Lives here rather than beside the GUI's `hostTransportKey` because it is
 * asked by more than one gate, and the gates MUST agree. `host-client`'s rebind
 * sweep and the binding-authority registry ask it to decide whether a directory
 * re-emit changed the route enough to cancel in-flight work; `transport-key`
 * asks it to decide whether to dial. When those disagreed, the socket survived
 * a verdict flip while everything riding on it was cancelled underneath.
 */
export function isConfirmedTransportRefusal(
  entry: HostDirectoryEntry,
  hasReadyLiveSession: boolean,
): boolean {
  if (hasReadyLiveSession) {
    return false;
  }
  const unavailability = hostUnavailability(entry);
  if (unavailability === "offline" && isRelayFuseRecoveryCandidate(entry)) {
    // F7's recovery affordance, and the ONLY thing the fuse window buys: an
    // `offline` recent enough that the relay fuse could still hold the leg is
    // dialed rather than refused. The asymmetry is the same one
    // `indeterminate` rides: a dial that fails is cheap and recoverable,
    // while refusing the dial during the exact credential-plane incident the
    // fuse exists to ride out abandons a working host. The dial's OUTCOME -
    // not this window - is what feeds every death gate (a success becomes the
    // ready-session evidence above).
    return false;
  }
  return unavailability === "offline";
}

/**
 * Whether a recovery dial is worth attempting at an `offline` entry: the entry
 * is remote and its `offline` verdict is recent enough that the relay's
 * host-leg fuse could still be holding the leg (see
 * {@link isWithinRelayFuseGrace} - recency bounds the dial window, it is NOT
 * attachment or liveness evidence). Consumed by
 * {@link isConfirmedTransportRefusal} only; the death gates
 * ({@link isConfirmedHostDeath}, and every surface reading
 * {@link hostUnavailability}) deliberately never read it.
 */
export function isRelayFuseRecoveryCandidate(
  entry: HostDirectoryEntry,
): boolean {
  return isRemoteHostDirectoryEntry(entry) && entry.relayFuseGrace;
}

/**
 * Whether an entry is positive evidence that the host is DEAD — the gate for
 * anything destructive or hard to undo: dead-tile banners, "permanently
 * closed" notifications, and re-homing the app-wide selection.
 *
 * Deliberately narrower than "not dialable". `indeterminate` fails this gate
 * because a failed liveness read is not evidence about the host.
 *
 * `hasLiveSession` outranks everything: a client holding an open E2E session
 * has firsthand proof the host is up, which beats any verdict the cloud
 * reaches about it minutes later and through a different leg.
 *
 * A fuse-window `offline` (F7) does NOT fail this gate (cold review P1): a
 * recent `lastSeenAt` is equally consistent with a lease lapse the fuse is
 * riding out and with a clean detach or crash a minute ago, so recency is not
 * evidence about the host. What protects the credential-lapse case is the
 * recovery dial the fuse window keeps open (`isConfirmedTransportRefusal`):
 * when the leg really is still attached, that dial succeeds within seconds and
 * its ready session flips `hasLiveSession` here - firsthand evidence - before
 * the two-read failover streak can complete. When the dial fails, the host is
 * dead and this gate firing is exactly right.
 */
export function isConfirmedHostDeath(
  entry: HostDirectoryEntry,
  hasLiveSession: boolean,
): boolean {
  if (hasLiveSession) {
    return false;
  }
  return hostUnavailability(entry) === "offline";
}

/**
 * Projects a registry row to a directory entry. `websocketUrl` is the relay's
 * fixed WS attach endpoint (S2/T14) — every remote host shares the same
 * endpoint; the relay routes by the opaque `rendezvousId` inside the
 * CS-minted attach grant, never by this URL. `version` shows the last-reported
 * app version.
 *
 * `transportDialability` answers exactly one question — can this client dial
 * the host right now — so it is `dialable` if and only if the relay holds a
 * live attachment for it (`connectivity === "connectable"`). Every other value
 * is a DIFFERENT reason for the same dialing answer, and the directory must not
 * distinguish them here: the honest per-reason copy is the derivation layer's
 * job — {@link hostUnavailability} keeps the reason, and the "status unknown"
 * wording branches on it where there is room to say why.
 *
 * `unknown` is the one that would be tempting to admit, and must not be: a
 * blind liveness read is not evidence of reachability, and letting it through
 * would put a live-looking, selectable row in the directory on the strength of
 * a failed Redis call. The per-viewer probe this used to defer to
 * (`viewerReachability`, Architecture §7) was never built and its dead
 * machinery was deleted in P3.4 - so there is no second opinion coming, and
 * this answer has to be honest on its own.
 */
export function hostListItemToDirectoryEntry(
  item: HostListItem,
  relayBaseUrl: string,
): RemoteHostDirectoryEntry {
  const nowMs = Date.now();
  return {
    hostId: item.hostId,
    label: item.displayName === null ? item.hostId : item.displayName,
    kind: "remote",
    websocketUrl: relayBaseUrl,
    version: item.status.appVersion,
    transportDialability:
      item.status.connectivity === "connectable" ? "dialable" : "not-dialable",
    remoteStatus: item.status,
    owner: item.owner ?? null,
    publicKey: item.publicKey,
    pqPublicKey: item.pqPublicKey ?? null,
    ...(item.registrationRevision === undefined
      ? {}
      : { registrationRevision: item.registrationRevision }),
    // Reconciled once here (fetch time, not render) so the render-time
    // dialability/death gates stay pure - see isWithinRelayFuseGrace.
    relayFuseGrace: isWithinRelayFuseGrace(item.status, nowMs),
    sandbox:
      item.kind === "sandbox"
        ? {
            state: item.sandboxState ?? null,
            frozen: isSandboxFrozenInEffect(
              item.sandboxState ?? null,
              item.sandboxFrozen === true,
            ),
            profile: item.profile ?? null,
            ownerTeamName: item.owner?.kind === "team" ? item.owner.name : null,
            ownerTeamId: item.owner?.kind === "team" ? item.owner.id : null,
          }
        : null,
  };
}

/**
 * The stubbed fetcher the `HostDirectoryService` uses by default. Returns an
 * empty hosts result so the merged directory has a stable shape and holds
 * local hosts only in S1 (feeding unconnectable remote entries into the selectable
 * directory would be a premature connect affordance / auto-bind hazard).
 * Swapped for `createRemoteHostFetcher` when the relay lands (S2).
 *
 * The {@link AuthEra} names the credential era the refresh was ISSUED FOR. A
 * fetcher backed by a real credential must check it against the era of the
 * bearer it is about to send and refuse rather than send a mismatched one —
 * the whole point is that "the current bearer" and "the bearer this refresh
 * is for" are two different questions during an identity transition. A
 * fetcher that holds no credential (the stub, and test doubles) ignores it.
 */
export type RemoteHostFetcher = (
  era: AuthEra,
  read: DirectoryRead | void,
) => Promise<RemoteHostFetchOutcome>;

/**
 * Outcome contract every `RemoteHostFetcher` returns, so
 * `HostDirectoryService.refresh()` (T20 / audit P4) can tell a genuine
 * (possibly empty) hosts result apart from a legitimate sign-out clear and a
 * transient failure instead of collapsing all three into an empty list:
 *  - `hosts`      — a genuine registry result; replaces `remoteEntries`.
 *  - `hosts-in-fleet` — the same as `hosts`, for a listing the runner host acknowledged
 *                   its selection fleet already stands on
 *                   (`IRunnerHost.fleetHoldsListing`): the directory concludes
 *                   on it without asking the fleet to read the registry
 *                   again. The acknowledgement is THIS listing's; the next
 *                   listing carries its own or none.
 *  - `signed-out` — no bearer (or one the registry rejected); a legitimate
 *                   clear, same as today.
 *  - `failed`     — transport/timeout/non-ok/parse failure; the directory
 *                   must retain its last-known `remoteEntries` instead of
 *                   wiping them and unbinding an active remote selection.
 *  - `published` — the native runner delivered this list directly to the directory.
 *  - `not-asked`  — the fetcher sent nothing: the credential the refresh was
 *                   issued for may not be spent yet (its verdict is still
 *                   being projected) or is no longer the live one. Not an
 *                   answer about the hosts and not a failure to read them,
 *                   so the directory changes nothing; the edge that ends the
 *                   wait (the verdict, the newer era) refreshes on its own.
 */
export type RemoteHostFetchOutcome =
  | { readonly kind: "hosts"; readonly entries: readonly HostDirectoryEntry[] }
  | {
      readonly kind: "hosts-in-fleet";
      readonly entries: readonly HostDirectoryEntry[];
    }
  | { readonly kind: "signed-out" }
  | { readonly kind: "failed" }
  | { readonly kind: "published" }
  | { readonly kind: "not-asked" };

export const fetchRemoteHosts: RemoteHostFetcher = async () => {
  return { kind: "hosts", entries: [] };
};

export interface RemoteHostFetcherDeps {
  /**
   * Runs the `GET /api/v3/hosts` call for a bearer. Desktop passes the
   * runner-host bridge (Electron main); browser/dev pass
   * `(bearer) => fetchRegisteredHostsViaHttp(authnBaseUrl, bearer)`.
   */
  readonly listHosts: (bearerToken: string) => Promise<HostListFetchResult>;
  /**
   * The CLOUD-authorized user bearer, or `null` when there is none to spend -
   * signed out, or a session holding a token with no `/api/v3/user` verdict
   * behind it. `GET /api/v3/hosts` reads the account's registry, so it is a
   * cloud capability and not something a merely-present token buys.
   *
   * Typed as {@link CloudBearerSource} rather than `() => string | null` so a
   * shell adopting this fetcher cannot hand it a raw bearer reader by accident;
   * see that type for what the brand does and does not guarantee.
   */
  readonly bearer: CloudBearerSource;
  /** The relay's fixed WS attach endpoint (`IRunnerHost.relayBaseUrl`, S2/T14). */
  readonly relayBaseUrl: string;
}

/**
 * Builds a `RemoteHostFetcher` for the directory service (S2 wiring). No
 * bearer, or one the registry rejected (`unauthorized`), maps to
 * `signed-out` — a legitimate clear, matching
 * `AuthService.fetchRegisteredHosts()`'s choice not to force a sign-out from
 * a background list poll. A `network-error` result maps to `failed` so a
 * transient blip never drops the merged directory (T20 / audit P4).
 *
 * The browser/dev shell's fetcher: `bearer` hands back whatever is current,
 * with no era attached, so this cannot honour the era check the desktop path
 * performs. It is not on the desktop composition — the GUI wires
 * `AuthService.fetchRegisteredHosts`, which owns both the bearer and the era
 * it belongs to and refuses a mismatch. A shell that adopts this fetcher for
 * a real credential must supply an era-aware credential read.
 *
 * At the time of writing this function has NO production caller at all — every
 * shipped composition is the desktop one above — so the {@link CloudBearerSource}
 * requirement on `bearer` is a fence for whoever wires the browser/dev shell
 * next, not a gate closing a live egress. Said plainly because a reader
 * counting converted call sites would otherwise credit it with more than it
 * does.
 */
export function createRemoteHostFetcher(
  deps: RemoteHostFetcherDeps,
): RemoteHostFetcher {
  return async () => {
    const bearerToken = deps.bearer.getBearerToken();
    if (bearerToken === null) {
      return { kind: "signed-out" };
    }
    let result: HostListFetchResult;
    try {
      result = await deps.listHosts(bearerToken);
    } catch {
      // Unlike `fetchRegisteredHostsViaHttp`, the injected seam (desktop's
      // Electron IPC bridge) is not contractually throw-free: a rejected
      // bridge call must collapse into the transient `failed` outcome - the
      // retain-last-known path - rather than rejecting the directory refresh
      // it feeds (T20 / audit P4).
      return { kind: "failed" };
    }
    if (result.kind === "unauthorized") {
      return { kind: "signed-out" };
    }
    if (result.kind === "network-error") {
      return { kind: "failed" };
    }
    if (deps.bearer.getBearerToken() !== bearerToken) return { kind: "failed" };
    const hosts = await applyHostKeyPins(result.response.hosts);
    return {
      kind: "hosts",
      entries: hosts.map((item) =>
        hostListItemToDirectoryEntry(item, deps.relayBaseUrl),
      ),
    };
  };
}
