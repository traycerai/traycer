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

/*
 * `fetchRegisteredHostsViaHttp` sends the user bearer to `GET /api/v3/hosts`.
 * Desktop routes `IRunnerHost.listRegisteredHosts(...)` through Electron
 * main so the request is independent of the renderer's CORS permissions.
 * Browser callers need an origin allowed by authn-v3.
 */

/** Per-request budget, mirrors the auth helper's `AUTH_FETCH_TIMEOUT_MS`. */
export const HOST_LIST_FETCH_TIMEOUT_MS = 10_000;

/** A refused computer as the Hosts page names it. Never a dialable record. */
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
    ? readHostDirectory(
        service,
        bearerToken,
        read,
        orderedTransport("shared-client:user-action"),
      )
    : fetchRegisteredHostsViaHttpWithSignal(service, bearerToken, null);
}

export type RegistryTransport = (
  service: string,
  bearer: string,
  check: HostRegistryCheck | undefined,
  signal: AbortSignal,
  correction: boolean,
) => Promise<HostRegistryResult>;

/** Asks for registration numbers. `read` names who asked. */
export function orderedTransport(read: ListRead): RegistryTransport {
  return (service, token, check, signal, correction) => {
    const label = correction ? retryListRead(read) : read;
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
}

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
  projection: "ordered" | void,
): Promise<HostRegistryResult> {
  if (!check)
    return fetchRegisteredHostsUnpinnedWithSignal(
      authnBaseUrl,
      bearerToken,
      signal ?? null,
      read,
      projection,
    );

  return readRegistry(
    authnBaseUrl,
    bearerToken,
    read,
    check,
    projection === "ordered" ? ORDERED_INCLUDE : HOSTS_INCLUDE,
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
  projection: "ordered" | void,
): Promise<HostListFetchResult> {
  // Compose the deadline without relying on AbortSignal.timeout on iOS.
  const abort = composeRequestAbort(signal, HOST_LIST_FETCH_TIMEOUT_MS);
  try {
    return await fetchRegisteredHostsWithSignal(
      authnBaseUrl,
      bearerToken,
      abort.signal,
      read ?? "shared-client:user-action",
      projection === "ordered" ? ORDERED_INCLUDE : HOSTS_INCLUDE,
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
 * The remote transport uses the host's registry-published X25519 key in
 * both the Noise NK and hybrid handshakes.
 */
export type RemoteHostDirectoryEntry = HostDirectoryEntry & {
  /** Registry ownership is independent of physical/sandbox lifecycle. */
  readonly owner: HostOwnerPrincipal | null;
  readonly remoteStatus: HostStatusDTO;
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  readonly registrationRevision?: string;
  /**
   * True for an `offline` host seen recently enough that the relay fuse may
   * still hold its socket.
   * Recency is NOT attachment evidence - a host that cleanly detached or
   * crashed a minute ago carries exactly the same recent `lastSeenAt` as a
   * lease lapse the fuse is riding out - so this flag never upgrades the
   * `offline` verdict. A recovery dial can establish a ready live session.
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
 * `not-dialable` alone cannot justify an offline banner or a death verdict.
 * Only `offline` can, even when the relay fuse allows a recovery dial.
 * `indeterminate` means the cloud could not establish liveness. A degraded
 * Redis read must never replace a live chat with an offline banner.
 * Keep the mapping shared so tiles and presenters agree.
 */
export type HostUnavailability = "offline" | "indeterminate";

/**
 * The relay DO's hard cap on how long a host leg may stay attached without a
 * fresh re-auth: the base host-leg interval (15 min) times the emergency fuse
 * multiplier, clamped to 4h (workers/relay-do `MAX_REAUTH_INTERVAL_MS`). During
 * a credential-plane incident an operator raises that multiplier, so the relay
 * keeps holding a host's socket for up to this long while authn's 15-min
 * presence lease has already lapsed - the false-`offline` window this bound
 * reconciles. OSS cannot import worker config, so track that cap here.
 */
export const RELAY_FUSE_MAX_ATTACH_MS = 4 * 60 * 60 * 1000;

/**
 * Allow five minutes for a client clock behind the cloud's lastSeenAt.
 * Otherwise the freshest hosts could lose their recovery dial. Reject dates
 * farther ahead so a corrupt timestamp cannot extend grace indefinitely.
 */
export const RELAY_FUSE_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * When the ~15-minute presence lease lapses, the relay may still hold a leg
 * up to {@link RELAY_FUSE_MAX_ATTACH_MS}. A recent crash looks identical.
 * Allow a recovery dial in that window and rely on its outcome for liveness.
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
    return false;
  }
  return ageMs < RELAY_FUSE_MAX_ATTACH_MS;
}

/**
 * The reason an entry is not dialable, or `null` when it is.
 *
 * A `remote` entry carries the cloud's verdict on itself (`remoteStatus`).
 * A withheld label carries no connectivity evidence. A local host, a mock
 * or this machine's non-dialable twin has no relay verdict and reports
 * `offline` from the local process observation.
 *
 * `local-only` is a retired wire value that no server emits: it once meant
 * "the owner's plan has no remote hosts" and carried no liveness evidence at
 * all. Remote hosts are available on every plan, so it is read as the absence
 * of an answer and never as a death claim.
 */
export function hostUnavailability(
  entry: HostDirectoryEntry,
): HostUnavailability | null {
  if (entry.withheld) return "indeterminate";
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
      // `connectable` normally maps to `dialable`. If the mapping changes,
      // avoid a false death claim.
      return "indeterminate";
  }
}

/**
 * Confirmed refusals gate new dials. Try on `indeterminate` because a failed
 * read tells us nothing. A ready live session outranks any directory verdict.
 * A lease can be minutes stale, while a session detects its own failure in
 * seconds. Dropping a working tab on weaker evidence can lose it for good.
 *
 * Lives here rather than beside the GUI's `hostTransportKey` because it is
 * asked by more than one gate, and the gates MUST agree. `host-client`'s rebind
 * sweep and the binding-authority registry ask it to decide whether a directory
 * re-emit changed the route enough to cancel in-flight work; `transport-key`
 * asks it to decide whether to dial. A disagreement can cancel work even
 * while its socket survives.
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
    // A failed dial is cheap to retry. Refusing could abandon a working host
    // during a credential incident. Only success gives ready-session evidence.
    return false;
  }
  return unavailability === "offline";
}

/**
 * Recency warrants a recovery dial but cannot prove attachment. Keep this
 * window out of {@link hostUnavailability} and {@link isConfirmedHostDeath}.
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
 * Even in fuse grace, `offline` still counts here without a live session.
 * A recent crash and a lease lapse look alike. The dial gate still allows
 * a recovery attempt to establish a live session.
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
 * Hosts share a fixed relay endpoint. The relay routes by opaque
 * `rendezvousId` in the CS-minted attach grant, never by URL. `version`
 * is the last reported app version.
 *
 * Only `connectable` indicates a live attachment. Admitting `unknown` would
 * make a host selectable on a failed Redis read, with no second probe.
 * {@link hostUnavailability} preserves the reason for display.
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
 * Use the empty `fetchRemoteHosts` stub when no remote fetcher is wired.
 * It contributes no candidates for selection or auto-binding.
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
 * `HostDirectoryService.refresh()` must distinguish an empty result from a
 * clear, a failed read or an unissued request.
 *  - `directory`  — the caller's scoped answer and whether the fleet holds it.
 *  - `hosts`      — a genuine registry result; replaces `remoteEntries`.
 *  - `hosts-in-fleet` — the same as `hosts`, for a listing the runner host acknowledged
 *                   its selection fleet already stands on
 *                   (`IRunnerHost.fleetHoldsListing`): the directory concludes
 *                   on it without asking the fleet to read the registry
 *                   again. The acknowledgement is THIS listing's; the next
 *                   listing carries its own or none.
 *  - `signed-out` — missing or rejected bearer clears remote entries.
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
  | {
      readonly kind: "directory";
      readonly view: Extract<DirectoryResult, { kind: "partial" | "complete" }>;
      readonly published: boolean;
    }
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
 * Missing or rejected bearers return `signed-out` without forcing a sign-out.
 * Network errors return `failed` so the directory can keep the current
 * account's entries.
 *
 * The browser/dev shell's fetcher: `bearer` hands back whatever is current,
 * with no era attached, so this cannot honour the era check the desktop path
 * performs. It is not on the desktop composition — the GUI wires
 * `AuthService.fetchRegisteredHosts`, which owns both the bearer and the era
 * it belongs to and refuses a mismatch. A shell that adopts this fetcher for
 * a real credential must supply an era-aware credential read.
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
      // The bridge can reject. Return a failed result so the directory can
      // retain the current account's rows and discard another account's.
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
