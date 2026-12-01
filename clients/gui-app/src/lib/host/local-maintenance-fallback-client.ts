import type {
  HostClient,
  HostRequestDispatchOptions,
} from "@traycer-clients/shared/host-client/host-client";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import {
  hostRefusalOf,
  isAdmittingAnswer,
} from "@traycer-clients/shared/host-transport/host-door-state";
import { HostUpdateRestartError } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { isCredentialRefusal } from "@traycer/protocol/host-transport/door-refusal";
import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  IHostManagement,
  InstallVersionOk,
  MaintenanceDoctorProjection,
  MutationOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import {
  type HostDoctorResponse,
  type HostGetInstallationInfoResponse,
  type HostUpdateCheckRequestV11,
  type HostUpdateCheckResponseV11,
  type HostUpdateInstallRequest,
  type HostUpdateInstallResponseV13,
} from "@traycer/protocol/host/maintenance/index";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { appLogger } from "@/lib/logger";

/**
 * A decorator over the LOCAL host's real `HostClient` that answers the
 * v1.2.0 maintenance RPCs over the desktop IPC → bundled CLI lane when — and
 * only when — the host's handshake definitively refused them.
 *
 * Why it exists: the maintenance family (`host.update.check/install`,
 * `host.doctor`, `host.getInstallationInfo`) ships in host v1.2.0, so against
 * a released local host (≤ 1.1.11) every Overview control degrades to an
 * "update it and this comes back" notice — during exactly the window where
 * the page is the lever for performing that update. Remote hosts first ship
 * AT v1.2.0, so only a local host can be in this state, and the trigger
 * population is frozen: every fallback-lane update, desktop launch converge,
 * and menu update moves a host permanently out of it.
 *
 * ⏳ SUNSET: delete this module (and the `maintenance*` members it consumes on
 * `IHostManagement`) when the supported fleet floor reaches the
 * maintenance-RPC host version (v1.2.0).
 *
 * Both lanes are projections of the same computation — the host's own
 * maintenance resolvers shell the same `traycer host …` CLI and read the same
 * on-disk records the desktop bridge does — so this maps between two
 * projections of identical data, never inventing an answer the host could
 * not have given.
 *
 * The contract, in order of importance:
 *
 *  1. CAPABILITY HONESTY. The decorator never answers method-support
 *     questions; the negotiated-manifest registry keeps reporting the truth.
 *     A call is served here only on a definitive handshake `false` — on
 *     `true` or `null` (no handshake yet) it delegates, so the fallback never
 *     triggers on ignorance, and a call in flight while support is unknown
 *     resolves the handshake exactly as today.
 *  2. PINNED SET. Exactly the four methods below. Restart is deliberately
 *     handled outside (the Overview's explicit force offer); the service
 *     verbs and rename are deliberately degraded (no honest IPC source /
 *     identity split-brain) — see the Overview's capability wiring.
 *  3. SELF-RETIRING. A fallback-lane update bounces the host into ≥ v1.2.0;
 *     the availability-recovered invalidation refetches, the reconnect
 *     handshake flips the registry, and every call from then on delegates.
 *     Query keys are host+method and identical across lanes, so the flip
 *     needs no cache surgery.
 *
 * Scheduling note: served calls bypass `HostRequestCoordinator` — they never
 * touch the host transport. That is accepted (the lane exists precisely
 * because the host cannot answer these), so nobody should hunt here for
 * missing latest/join coalescing.
 */

/** The pinned intercepted set. Adding a method here is a deliberate act. */
export const LOCAL_MAINTENANCE_FALLBACK_METHODS = [
  "host.update.check",
  "host.update.install",
  "host.doctor",
  "host.getInstallationInfo",
] as const;

export type LocalMaintenanceFallbackMethod =
  (typeof LOCAL_MAINTENANCE_FALLBACK_METHODS)[number];

const FALLBACK_METHOD_SET: ReadonlySet<string> = new Set(
  LOCAL_MAINTENANCE_FALLBACK_METHODS,
);

function isFallbackMethod(
  method: string,
): method is LocalMaintenanceFallbackMethod {
  return FALLBACK_METHOD_SET.has(method);
}

/**
 * `host.update.install`'s outcome mapping between the two lanes' resolution
 * semantics. The RPC's `accepted` means "the detached CLI took the job";
 * IPC `installVersion` resolves its `MutationOutcome` at COMPLETION. The
 * mapping embraces that instead of hiding it:
 *
 *  - `ok` (completed) → `accepted`. The Overview's accepted-latch stays armed
 *    from dispatch through resolution — the genuine swap window — and its
 *    brief post-completion tail overlaps the host's own restart, when
 *    lifecycle controls SHOULD be locked; the latch's bounded timer and the
 *    reconnect close it.
 *  - `busy` / `deferred` → a typed mutation error carrying the lane's own
 *    message. For `retry-with-force` and `deferred` that is uncontroversial:
 *    both are pre-commit, self-clearing "retry when idle" refusals, and the
 *    error channel releases the accepted latch (nothing was dispatched).
 *
 *    The POST-commit busy (`continuation: "activate"` - packaged macOS: the
 *    bytes are installed, only activation is pending) throws TOO, and that
 *    is a priced decision, not an oversight. Both mappings are wrong in
 *    some direction, because no wire arm says "installed, restart to
 *    finish"; they differ in what the wrongness costs:
 *      - `accepted` shows a false "Updating…" success toast, DISCARDS the
 *        one actionable message ("The update was installed, but the host
 *        has work in progress; restart it to finish."), and arms the
 *        accepted latch - which on a pre-1.2.0 host nothing can release
 *        early (no `host.status.updateProgress` is ever published and no
 *        restart happens on its own), so every control the user needs for
 *        that restart is locked for the full 60s timer.
 *      - the thrown refusal renders that actionable message and leaves the
 *        page live so the user can take the restart it names (the page's
 *        own force-offer). The residual risk is a redundant re-submission
 *        of a version already on disk - bounded, and the toast is telling
 *        the user to restart, not to reinstall.
 *  - `failed` / `stage-fingerprint-mismatch` / `installed-not-converged` →
 *    `cli-failed`, the host's own taxonomy for "the CLI tried and couldn't",
 *    carrying the lane's message as the arm's open `reason`.
 *
 *    That pass-through is not cosmetic. The bundled CLI enforces the chat
 *    store-format floor itself, so on this lane a downgrade refusal arrives
 *    HERE, as a sentence - and the typed `storeFloor` the RPC lane would send
 *    with it cannot be reconstructed, because these hosts publish no
 *    `host.status.storeFormats` either. The sentence is therefore the only
 *    evidence that exists, and dropping it to the log left the page saying
 *    the CLI "couldn't complete the request" for a refusal it could explain.
 *    "Install anyway" stays unreachable on this lane by construction: that
 *    offer is built from the typed refusal, and nothing here has one.
 */
export function mapInstallVersionOutcome(
  outcome: MutationOutcome<InstallVersionOk>,
): HostUpdateInstallResponseV13 {
  switch (outcome.kind) {
    case "ok":
      // `attemptId: null`, and structurally so rather than by omission: this
      // whole fallback exists for pre-1.2.0 hosts that do not serve the
      // maintenance RPCs at all. The install runs through the desktop
      // controller's mutation lane, which predates the durable attempt and
      // writes no schema-v2 record — so there is genuinely no attempt to name
      // here. `null` is exactly that statement.
      //
      // ⚠ THIS NULL IS PERMANENT. DO NOT FLIP IT AT THE CUTOVER.
      //
      // There are two unrelated `attemptId: null`s in this codebase and they
      // are one refactor apart from being confused:
      //
      //  - the HOST RESOLVER's `accepted → null`
      //    (`host-maintenance-resolvers.ts`) is a PRE-CUTOVER placeholder. It
      //    exists because the executor cohort gate is `shadow` and the
      //    detached spawn has no adoption acknowledgement to await yet.
      //    A later change wires that acknowledgement through and that null becomes
      //    a real id.
      //  - THIS null is a permanent property of the lane. It is not waiting on
      //    anything. This decorator serves hosts that predate the maintenance
      //    RPCs, its install goes through a mutation lane that will never write
      //    an attempt record, and the moment such a host CAN write one it has
      //    been updated past v1.2.0 and stops being served here at all (see the
      //    SUNSET note above — this module is deleted when the fleet floor
      //    reaches v1.2.0).
      //
      // So a cutover sweep that "fills in the nulls" must skip this site. The
      // only correct change to it is deletion, along with the rest of the
      // module.
      return { outcome: "accepted", attemptId: null };
    case "busy":
    case "deferred":
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: outcome.message,
        requestId: "local-maintenance-fallback",
        method: "host.update.install",
        fatalDetails: null,
      });
    case "failed":
    case "stage-fingerprint-mismatch":
    case "installed-not-converged":
      appLogger.warn("[local-maintenance-fallback] install did not complete", {
        kind: outcome.kind,
        message: outcome.message,
      });
      return {
        outcome: "cli-failed",
        reason: installFailureReason(outcome.message),
        storeFloor: null,
      };
  }
}

/**
 * Longest lane message carried as a `reason`. The field is rendered into the
 * Overview's failure line, and a CLI that ends up printing a stack trace into
 * its message must not become a wall of text on a settings page.
 */
const MAX_INSTALL_REASON_CHARS = 300;

/**
 * The lane's message as the wire's `reason`: one line, bounded, or `null`.
 *
 * `null` rather than an empty string because the schema requires a non-empty
 * reason - "the CLI said nothing" is the absence of a reason, and saying so
 * structurally is what keeps a blank parenthetical off the page. Whitespace is
 * collapsed for the same reason the display side needs one line: this text is
 * a multi-line CLI diagnostic often enough to plan for it.
 */
function installFailureReason(message: string): string | null {
  const collapsed = message.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return null;
  if (collapsed.length <= MAX_INSTALL_REASON_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_INSTALL_REASON_CHARS - 1)}…`;
}

/**
 * Project the bridge's doctor report with an EMPTY trivially-green set.
 *
 * The protocol's local-WS exemption rests on the response and the evidence
 * being the same event: when the host's own resolver answers over loopback,
 * the fact that a reply arrived at all proves its listener is live, so a
 * `SERVICE_STOPPED` in that report cannot describe a stopped service.
 *
 * This lane breaks that coupling and therefore cannot borrow the conclusion.
 * The report comes from the bundled CLI over Electron IPC, which completes
 * happily with the host down — and `delegateThenServeIfAbsent` reaches here
 * precisely BECAUSE a delegated call just failed. The handshake that told us
 * the method was absent may be minutes old. So "the host is answering us" is
 * not something this projection knows; at its most common entry point it is
 * affirmatively false.
 *
 * Getting that wrong is the dangerous direction, not the annoying one: the
 * three exempted codes (`SERVICE_STOPPED`, `PORT_UNREACHABLE`,
 * `PORT_CONFLICT`) are exactly the ones that describe a host that has stopped
 * serving, so honouring the exemption hides a real outage behind a green
 * Doctor card. The cost of dropping it is that a legitimately hand-started
 * host lists a stopped SERVICE as actionable — which is true, and now
 * repairable, since `host-install` routes to a real fix action.
 */
export function localWsDoctorResponse(
  projection: MaintenanceDoctorProjection,
): HostDoctorResponse {
  if (projection.status !== "ok") {
    return { status: projection.status };
  }
  return {
    status: "ok",
    issues: [...projection.issues],
    triviallyGreenIssueCodes: [],
  };
}

/**
 * The four mappings, each fully typed against its protocol pair. Exported for
 * the mapper unit tests; the decorator below is the only production caller.
 *
 * `host.update.check` and `host.getInstallationInfo` are identities: the
 * desktop main process already resolves the protocol response shape (it owns
 * failure classification, because an Electron invoke rejection loses its
 * error shape at the context-bridge boundary). An IPC rejection — the bridge
 * handler itself threw — propagates and is normalized to a plain
 * `HostRpcError` by the query/mutation boundary, so refusal semantics fire
 * rather than the transport-failure "probable dispatch" semantics.
 */
export interface MaintenanceFallbackServeMap {
  readonly "host.update.check": (
    params: HostUpdateCheckRequestV11,
  ) => Promise<HostUpdateCheckResponseV11>;
  readonly "host.update.install": (
    params: HostUpdateInstallRequest,
  ) => Promise<HostUpdateInstallResponseV13>;
  readonly "host.doctor": () => Promise<HostDoctorResponse>;
  readonly "host.getInstallationInfo": () => Promise<HostGetInstallationInfoResponse>;
}

export function buildMaintenanceFallbackServeMap(
  management: IHostManagement,
  /**
   * The host this map was built for, sent with every call.
   *
   * The bridge acts on "this machine's host" implicitly, and the client that
   * decides whether to serve can hold a FROZEN id — an explicitly-scoped
   * requester keeps answering with the row it was created for, so a local
   * identity change leaves a window where the fence still passes. Main
   * re-reads the live local identity as the LAST await before each dispatch
   * and refuses a mismatch. That comparison still races the change — identity
   * lives in files another process rewrites, so no read can be transactional
   * with the dispatch — but the residue is a flip landing inside a
   * microtask-wide window, indistinguishable from the same request sent a
   * moment earlier. What the fence actually exists to catch is the STALE
   * SCOPE: a Settings page pinned to a host that was replaced seconds or
   * minutes ago, where the renderer's frozen id would otherwise submit
   * against the replacement indefinitely.
   */
  expectedHostId: string,
): MaintenanceFallbackServeMap {
  return {
    "host.update.check": (params) =>
      management.maintenanceUpdateCheck({
        includePreReleases: params.includePreReleases,
        expectedHostId,
      }),
    "host.update.install": async (params) => {
      // The RPC resolver refuses a second install while its own update claim
      // is live (`already-updating`), because the CLI's lock covers only the
      // brief precheck and promote phases — two runs download in parallel and
      // can swap twice. This lane needs the same refusal from a different
      // fact: the desktop controller's mutation lane is exclusive, so it does
      // not refuse a competing intent, it QUEUES it. Submitting anyway would
      // start a second install the moment the first finished, retargeting
      // (and possibly downgrading) a host nobody asked to move.
      //
      // The page's own gate cannot cover this: `updateInFlight` reads
      // `host.status.updateProgress`, exactly the field these pre-1.2.0 hosts
      // do not have, and the lane is as often occupied by the banner, the
      // tray or the background reconciler as by this page.
      //
      // The test and the submission are ONE call on purpose. Reading status
      // here and then submitting leaves a window for a competing intent to
      // take the lane in between, and the outcome of losing that race is the
      // queued double-install this refusal exists to prevent — so main does
      // both in one synchronous stretch and answers `lane-busy`.
      const dispatch = await management.maintenanceInstallVersion({
        version: params.version,
        force: params.force,
        expectedHostId,
      });
      if (dispatch.kind === "lane-busy") {
        // `already-updating` is reserved for lane work that IS an update.
        // Claiming it for a service registration or a free-port repair does
        // more than mislabel: `handleInstallOutcome` arms the accepted-update
        // latch on it and then waits up to a minute for
        // `host.status.updateProgress` — a field these hosts never publish,
        // and which an unrelated operation would not populate in any case.
        if (dispatch.updateInFlight) {
          // Same `null` as the `accepted` arm above, for the same reason and
          // with the same permanence: the lane is busy with an update this
          // client cannot name, and never will be able to. See that arm's note
          // before touching this at the cutover.
          return { outcome: "already-updating", attemptId: null };
        }
        // Transient contention, reported the same way this map already
        // reports the controller's own `busy` and `deferred`: a refusal the
        // caller renders and the person can simply retry.
        throw new HostRpcError({
          code: "RPC_ERROR",
          message: dispatch.message,
          requestId: "local-maintenance-fallback",
          method: "host.update.install",
          fatalDetails: null,
        });
      }
      return mapInstallVersionOutcome(dispatch.outcome);
    },
    "host.doctor": async () =>
      localWsDoctorResponse(
        await management.maintenanceDoctor({ expectedHostId }),
      ),
    "host.getInstallationInfo": () =>
      management.maintenanceInstallationInfo({ expectedHostId }),
  };
}

/**
 * Dispatch one served call. A runtime `switch` cannot narrow the caller's
 * generic `Method` back to its concrete request/response pair, so each arm
 * re-associates the pair the switch just proved — the same seam
 * `ws-rpc-client.ts` re-associates its parsed response at. The serve map
 * itself is fully typed per method, so a wrong pairing here fails the arm's
 * own call.
 */
function serveFallbackRequest<Method extends keyof HostRpcRegistry & string>(
  serve: MaintenanceFallbackServeMap,
  method: LocalMaintenanceFallbackMethod,
  params: RequestOfMethod<HostRpcRegistry, Method>,
): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
  const request: unknown = params;
  const answer = ((): Promise<
    | HostUpdateCheckResponseV11
    | HostUpdateInstallResponseV13
    | HostDoctorResponse
    | HostGetInstallationInfoResponse
  > => {
    switch (method) {
      case "host.update.check":
        return serve[method](request as HostUpdateCheckRequestV11);
      case "host.update.install":
        return serve[method](request as HostUpdateInstallRequest);
      case "host.doctor":
        return serve[method]();
      case "host.getInstallationInfo":
        return serve[method]();
    }
  })();
  return answer as Promise<ResponseOfMethod<HostRpcRegistry, Method>>;
}

/**
 * Wrap the resolved scope client for THIS MACHINE'S local host.
 *
 * Construction is owned by `use-host-scope.ts`, at the point where
 * `scope.client` is decided, and gated there on the two facts that make the
 * lane real: the scoped host is this machine's local host, and the shell has
 * a `hostManagement` bridge. Every Overview consumer receives the decorated
 * client through the path it already uses (`scope.client`); nothing else
 * needs to know the lane exists.
 *
 * ⚠ `createRequester` / `createRequesterForHostId` deliberately fall through
 * UNDECORATED: a requester minted off this client is a new routing view whose
 * host may not be the local one, and re-decorating it here would re-create
 * the "which host is this about" ambiguity the scope model exists to prevent.
 * Consumers that resolve their own requester (the app-wide resolution in
 * `binding-host-client.ts`) therefore bypass the fallback — which is why the
 * Overview reads `scope.client` and why the fence tests pin that read,
 * including the `following` state.
 */
export function createLocalMaintenanceFallbackClient(input: {
  readonly client: HostClient<HostRpcRegistry>;
  /** The local host this decorator was constructed for — never re-derived. */
  readonly localHostId: string;
  readonly management: IHostManagement;
}): HostClient<HostRpcRegistry> {
  const { client, localHostId, management } = input;
  const serve = buildMaintenanceFallbackServeMap(management, localHostId);

  const shouldServe = (
    method: string,
  ): method is LocalMaintenanceFallbackMethod => {
    if (!isFallbackMethod(method)) return false;
    // The wrapped client must still address the host this decorator was
    // constructed for. `use-host-scope` rebuilds the decorator when the scope
    // moves, so a mismatch here is a transient (an unresolved row reports
    // `null`) — delegating is the safe answer in every such state.
    if (client.getActiveHostId() !== localHostId) return false;
    // Live handshake answer, read per call: `null` (no handshake yet) and
    // `true` both delegate — only a definitive `false` routes to the IPC
    // lane. A host upgraded in place re-handshakes, the registry flips, and
    // this same read makes every later call delegate with no rebuild.
    const negotiated = getNegotiatedHostMethods(localHostId);
    if (negotiated === null) return false;
    return !negotiated.has(method);
  };

  /**
   * Delegate, and serve instead if THIS CALL'S OWN handshake is what first
   * revealed the method absent.
   *
   * The cold-renderer race: a fresh window's mount-time reads can be issued
   * before any handshake with this host has completed, so `shouldServe` reads
   * `null` ("not yet known") and correctly delegates — and the dial those very
   * calls trigger is the handshake that records the absence, a moment after
   * the decision was made. Nothing re-runs them on the flip: the query key and
   * `enabled` value are identical for `null` and `false`, and
   * `host.update.check` is a condition query with `retry: false`, so a first
   * paint would sit on the refusal until an error-lane poll or a manual
   * re-check. Before this lane existed that same failure was replaced by the
   * `unsupported` notice on the next render; now the card stays live, so the
   * retry has to live here.
   *
   * Narrow by construction: it re-serves only when the registry now answers a
   * definitive `false` for a pinned method on this decorator's host — the same
   * predicate the direct path uses. A method the host advertises never
   * satisfies it, so a genuine transport failure still propagates, and an
   * absent method could not have performed work before refusing.
   */
  const delegateThenServeIfAbsent = async <
    Method extends keyof HostRpcRegistry & string,
  >(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    signal: AbortSignal | undefined,
    dispatch: {
      readonly request: () => Promise<
        ResponseOfMethod<HostRpcRegistry, Method>
      >;
      readonly watchRestart?: () => boolean;
    },
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
    try {
      return await dispatch.request();
    } catch (error) {
      // A cancelled call is not a refusal — the caller stopped wanting the
      // answer, so re-issuing it over the bridge would resurrect work the
      // query layer just abandoned.
      if (signal?.aborted === true || error instanceof HostUpdateRestartError)
        throw error;
      if (!shouldServe(method)) throw error;
      if (dispatch.watchRestart?.() === true) {
        if (error instanceof HostRpcError) {
          const refusal = hostRefusalOf(error);
          if (
            error.code === "UNAUTHORIZED" ||
            isAdmittingAnswer(error) ||
            (refusal !== null && isCredentialRefusal(refusal))
          )
            throw error;
        }
        throw new HostUpdateRestartError(method, "update-restart");
      }
      return serveRespectingSignal<Method>(method, params, signal);
    }
  };

  /**
   * Serve over the IPC lane while honoring the caller's cancellation.
   *
   * The CLI subprocess itself cannot be killed from here, but that is a
   * statement about the WORK, not the WAITER: an already-aborted request must
   * not start the CLI at all, and an abort during the wait must release the
   * caller now rather than deliver an answer the query layer already walked
   * away from. Rejects with the transport's own cancellation shape
   * (`HostRequestControlFlowError("waiter-cancelled")`), so the query error
   * boundary treats a served cancellation exactly like a delegated one.
   */
  const serveRespectingSignal = <Method extends keyof HostRpcRegistry & string>(
    method: LocalMaintenanceFallbackMethod,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    signal: AbortSignal | undefined,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
    if (signal === undefined) {
      return serveFallbackRequest<Method>(serve, method, params);
    }
    if (signal.aborted) {
      return Promise.reject(
        new HostRequestControlFlowError("waiter-cancelled"),
      );
    }
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        reject(new HostRequestControlFlowError("waiter-cancelled"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      serveFallbackRequest<Method>(serve, method, params).then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          // The serve map rejects with the IPC taxonomy's `Error`s; the
          // instanceof guard is for the rejection contract, not a real arm.
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  };

  return new Proxy(client, {
    get: (target, property, receiver) => {
      if (property === "request") {
        return <Method extends keyof HostRpcRegistry & string>(
          method: Method,
          params: RequestOfMethod<HostRpcRegistry, Method>,
        ) =>
          shouldServe(method)
            ? serveFallbackRequest<Method>(serve, method, params)
            : delegateThenServeIfAbsent(method, params, undefined, {
                request: () => target.request(method, params),
              });
      }
      if (property === "requestWithOptions") {
        return async <Method extends keyof HostRpcRegistry & string>(
          method: Method,
          params: RequestOfMethod<HostRpcRegistry, Method>,
          options: HostRequestDispatchOptions,
        ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
          const dispatch = () =>
            target.requestWithOptions(method, params, options);
          const watchRestart = options.watchUpdateRestart;
          if (method !== "host.update.install" || watchRestart === undefined) {
            return dispatch();
          }
          if (!shouldServe(method)) {
            return delegateThenServeIfAbsent(method, params, options.signal, {
              request: dispatch,
              watchRestart,
            });
          }
          if (options.signal?.aborted !== true && watchRestart()) {
            throw new HostUpdateRestartError(method, "update-restart");
          }
          return serveRespectingSignal<Method>(method, params, options.signal);
        };
      }
      if (property === "requestWithSignal") {
        return <Method extends keyof HostRpcRegistry & string>(
          method: Method,
          params: RequestOfMethod<HostRpcRegistry, Method>,
          signal: AbortSignal | undefined,
        ) =>
          shouldServe(method)
            ? serveRespectingSignal<Method>(method, params, signal)
            : delegateThenServeIfAbsent(method, params, signal, {
                request: () => target.requestWithSignal(method, params, signal),
              });
      }
      if (property === "requestWithResponseTimeout") {
        // None of the intercepted four is a long-poll method today; this is
        // intercepted anyway so a future hook migration cannot silently route
        // an intercepted method back onto a transport the handshake refused.
        return <Method extends keyof HostRpcRegistry & string>(
          method: Method,
          params: RequestOfMethod<HostRpcRegistry, Method>,
          responseTimeoutMs: number,
        ) =>
          shouldServe(method)
            ? serveFallbackRequest<Method>(serve, method, params)
            : delegateThenServeIfAbsent(method, params, undefined, {
                request: () =>
                  target.requestWithResponseTimeout(
                    method,
                    params,
                    responseTimeoutMs,
                  ),
              });
      }
      // Same fall-through discipline as `createPinnedRequester`: everything
      // else binds to the wrapped client, which owns identity, context and
      // subscriptions. (`bind` on an already-bound member is a no-op, so a
      // wrapped pinned requester keeps its own interceptions intact.)
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
}
