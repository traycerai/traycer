import type { QueryCache } from "@tanstack/react-query";
import type {
  ProviderAuthStatus,
  ProviderLocalSignInStatus,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { observeAccountFetch, type AccountLink } from "./account-fetch";
import {
  beginArrival,
  endArrival,
  accountArrival,
  deliveryChange,
  deliveryPoint,
} from "./sandbox-delivery-timing";

type Scope = "scoped" | "full";
type Evidence = {
  choice: "named" | "ambient";
  presence:
    | "no-home"
    | "admitted"
    | "absent"
    | "ambient"
    | "unspecified"
    | "placeholder-only"
    | "revoking";
  auth: ProviderAuthStatus | ProviderLocalSignInStatus;
  pending: boolean;
  disabled: boolean;
  catalogVeto: boolean;
};
type Accepted = { sequence: number; revision: number; cached: boolean };
const answers = new WeakMap<object, WeakMap<object, Accepted>>();
let nextSequence = 0;

// Attach to the exact two entries held by the pending Send. Never subscribe a
// QueryObserver, change the query key, request data or read tracked result flags.
export function watchAccountQuery(
  cache: QueryCache,
  id: string,
  { scope, hash }: { scope: Scope; hash: string },
  describe: (list: ProvidersListResponse) => Evidence,
) {
  const arrival = accountArrival(id);
  if (!arrival) return;
  const query = cache.get<ProvidersListResponse>(hash);
  if (!query) return;
  let accepted = answers.get(arrival);
  if (!accepted) {
    accepted = new WeakMap();
    answers.set(arrival, accepted);
  }
  const history = accepted;
  let current:
    | {
        sequence: number;
        start: number;
        link: AccountLink | undefined;
        joined: boolean;
        cached: boolean;
      }
    | undefined;
  function finish(outcome: "detached" | "success" | "cancelled" | "error") {
    if (!current || !query || accountArrival(id) !== arrival) return;
    const { sequence, start, link, joined, cached } = current;
    current = undefined;
    const data = outcome === "success" ? query.state.data : undefined;
    if (data)
      history.set(query, {
        sequence,
        cached,
        revision: query.state.dataUpdateCount,
      });
    deliveryPoint(id, "accountQueryEnd", {
      sequence,
      scope,
      outcome,
      cached,
      requestId: link?.wire.requestId ?? null,
      joined: joined || !!link?.joined,
      durationMs: Math.round(performance.now() - start),
      ...(data && describe(data)),
    });
  }
  function start(
    source: "read" | "cache" | "join",
    link: AccountLink | undefined,
  ) {
    if (!query || accountArrival(id) !== arrival) return;
    finish("cancelled");
    const state = query.state;
    let trigger = "initial";
    if (source !== "cache") {
      if (state.fetchFailureCount > 0 || state.status === "error")
        trigger = "retry";
      else if (state.isInvalidated) trigger = "changed";
      else if (state.dataUpdateCount > 0 && source === "read") trigger = "poll";
    }
    current = {
      sequence: ++nextSequence,
      start: performance.now(),
      link,
      joined: source === "join",
      cached: source === "cache",
    };
    deliveryPoint(id, "accountQueryStart", {
      sequence: current.sequence,
      scope,
      source,
      trigger,
    });
  }
  const dispatch = (link: AccountLink) => start("read", link);
  const observer = observeAccountFetch(query.queryKey, dispatch);
  if (
    query.state.data &&
    history.get(query)?.revision !== query.state.dataUpdateCount
  ) {
    start("cache", undefined);
    finish("success");
  }
  if (query.state.fetchStatus === "fetching") start("join", observer.link);
  const stop = cache.subscribe((event) => {
    if (event.query !== query) return;
    if (event.type === "removed") finish("cancelled");
    if (event.type !== "updated") return;
    const action = event.action;
    if (action.type === "success" && !action.manual) finish("success");
    else if (action.type === "failed" || action.type === "error")
      finish("error");
    else if (action.type === "setState" && query.state.fetchStatus === "idle")
      finish("cancelled");
  });
  return () => {
    stop();
    observer.stop();
    finish("detached");
  };
}

function waitingReason(result: string, evidence: Evidence) {
  if (result === "expiry") return "expired";
  if (result !== "waiting") return null;
  if (evidence.disabled) return "disabled";
  if (evidence.presence === "no-home") return "no-home";
  return evidence.pending ? "auth-pending" : "no-evidence";
}

export function markAccountDecision(
  cache: QueryCache,
  id: string,
  { scope, hash }: { scope: Scope; hash: string },
  {
    list,
    result,
    evidence,
  }: {
    list: ProvidersListResponse | undefined;
    result: string;
    evidence: Evidence;
  },
) {
  const arrival = accountArrival(id);
  if (!arrival) return;
  const query = cache.get<ProvidersListResponse>(hash);
  const answer =
    query && query.state.data === list
      ? answers.get(arrival)?.get(query)
      : undefined;
  const sequence =
    answer && answer.revision === query?.state.dataUpdateCount
      ? answer.sequence
      : null;
  const reason = waitingReason(result, evidence);
  const cached = sequence !== null && answer?.cached === true;
  deliveryChange(id, "accountDecision", {
    sequence,
    scope: list ? scope : null,
    ...evidence,
    cached,
    reason,
    result:
      cached && (result === "ready" || result === "account-positive")
        ? "cache-hit"
        : result,
  });
}

type ComputerSnapshot = {
  hostId: string | null;
  cache: QueryCache | undefined;
  hash: string | undefined;
  list: ProvidersListResponse | undefined;
  describe: (data: ProvidersListResponse) => Evidence;
  evidence: () => Evidence;
  result: "waiting" | "ready" | "expiry";
  bypass: "explicit" | "no-default" | "no-client" | null;
};
const snapshots = new WeakMap<object, ComputerSnapshot>();
const presses = new WeakMap<
  object,
  { id: string; hostId: string | null; stop: (() => void) | undefined }
>();
let computerAttempt = 0;

// The landing composer already observes the full list before the press.
// Remember its committed view without adding any query demand.
export function computerAccountView(
  toolbar: object,
  snapshot: ComputerSnapshot,
) {
  snapshots.set(toolbar, snapshot);
  const press = presses.get(toolbar);
  if (!press) return;
  if (press.hostId !== snapshot.hostId)
    return endComputerAccount(toolbar, "retargeted");
  recordComputerDecision(press.id, snapshot);
}

function recordComputerDecision(id: string, snapshot: ComputerSnapshot) {
  const { cache, hash, result, list, bypass } = snapshot;
  if (bypass) {
    deliveryChange(id, "accountBypass", { reason: bypass });
    return;
  }
  const evidence = snapshot.evidence();
  if (cache && hash)
    markAccountDecision(
      cache,
      id,
      { scope: "full", hash },
      { list, result, evidence },
    );
  else
    deliveryChange(id, "accountDecision", {
      scope: list ? "full" : null,
      sequence: null,
      ...evidence,
      result,
      reason: result === "waiting" ? "no-evidence" : null,
    });
}

export function beginComputerAccount(toolbar: object, held: boolean) {
  endComputerAccount(toolbar, "replaced");
  const view = snapshots.get(toolbar);
  if (!view) return;
  const id = "computer-" + String(++computerAttempt);
  beginArrival(id, "computer", null, view.hostId);
  const stop =
    !view.bypass && view.cache && view.hash
      ? watchAccountQuery(
          view.cache,
          id,
          { scope: "full", hash: view.hash },
          view.describe,
        )
      : undefined;
  presses.set(toolbar, { id, hostId: view.hostId, stop });
  recordComputerDecision(id, view);
  if (!held) endComputerAccount(toolbar, "ready");
}

export function endComputerAccount(toolbar: object, outcome: string) {
  const press = presses.get(toolbar);
  if (!press) return;
  presses.delete(toolbar);
  press.stop?.();
  endArrival(press.id, outcome);
}
