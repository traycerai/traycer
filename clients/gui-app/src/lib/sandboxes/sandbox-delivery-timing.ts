import { observeDeliveryTransport } from "@traycer/protocol/host-transport/remote/delivery-marks";
import type { ReadTap } from "@traycer-clients/shared/host-client/sandbox-read-timing";
import { appLogger } from "@/lib/logger";
import type { PendingSendFacts } from "@/lib/sandboxes/pending-sandbox-send-transition";
import type { StartTiming } from "./new-sandbox-start";
import {
  stagedSandboxLineage,
  type StagedSandbox,
  type StagedSandboxLineage,
} from "@/stores/composer/staged-sandbox-store";

/**
 * What a held message reaches on its way from the sandbox's hand-off to the
 * host's recorded answer. `agents` and `providers` are the sandbox's two lists,
 * and `agent` the requested agent ready by them; `listed` is the sandbox list
 * read that lets a claimed message go. Up to `model` they can be reached in any
 * order; the rest follow one another.
 */
type SandboxDeliveryStep =
  | "handoff"
  | "settings"
  | "agents"
  | "providers"
  | "executable"
  | "accountWaitStart"
  | "hint1"
  | "hint2"
  | "agent"
  | "model"
  | "prepare"
  | "content"
  | "claimed"
  | "listed"
  | "issue"
  | "answer"
  | "receipt";

/**
 * `failed`: the create or message left and nothing says whether it arrived.
 * `withdrawn`: given back or stopped before it was delivered. `interrupted`:
 * this window stopped driving it, as when its account signs out. The kind of a
 * line's failure: the attempt stopped there for the person, `not-sent` for an
 * upload or a claim that failed.
 */
export type SandboxDeliveryOutcome =
  | "delivered"
  | "refused"
  | "failed"
  | "unrecorded"
  | "withdrawn"
  | "interrupted"
  | NonNullable<StagedSandbox["failure"]>["kind"];

// The logger retains at most 20 array elements per level. Group flat marks into
// pages so its normal sanitization preserves every field, including RPC ids.
type Fields = Record<string, string | number | boolean | null>;
type Point = { at: number; name: string; fields: Fields };
type Arrival = {
  pendingId: string;
  attempt: number;
  kind: "computer" | "create" | "wake" | "resume" | "retry";
  sandboxId: string | null;
  hostId: string | null;
  start: number;
  utcMs: number;
  points: Point[];
  last: Map<string, string>;
  eligibleRegistration?: number;
  dropped: number;
};
const arrivals = new Map<string, Arrival>();
const sessions = new WeakMap<object, number>();
let nextSession = 0;
let nextAttempt = 0;
let windowKey: string | undefined;
const limit = 160;

function push(trace: Arrival, point: Point): void {
  if (
    trace.kind === "computer" &&
    !point.name.startsWith("account") &&
    point.fields.method !== "providers.list"
  )
    return;
  // Preserve the launch and the latest evidence through a long series of polls.
  if (trace.points.length === limit) {
    trace.points.splice(32, 1);
    trace.dropped++;
  }
  trace.points.push(point);
}

export function deliveryPoint(
  id: string | null,
  name: string,
  fields: Fields,
): void {
  const trace = id === null ? undefined : arrivals.get(id);
  if (trace) push(trace, { at: performance.now(), name, fields });
}

/** Only changes of the same verdict/stamp count, even across React renders. */
export function deliveryChange(
  id: string | null,
  name: string,
  fields: Fields,
): void {
  const trace = id === null ? undefined : arrivals.get(id);
  if (!trace) return;
  const key = JSON.stringify(fields);
  if (trace.last.get(name) === key) return;
  trace.last.set(name, key);
  deliveryPoint(id, name, fields);
}

export function beginArrival(
  id: string | null,
  kind: Arrival["kind"],
  sandboxId: string | null,
  hostId: string | null,
): void {
  if (id === null) return;
  endArrival(id, "replaced");
  if (arrivals.size >= 16) {
    const oldest = arrivals.keys().next().value;
    if (oldest !== undefined) endArrival(oldest, "evicted");
  }
  if (kind !== "computer") windowKey ??= crypto.randomUUID();
  arrivals.set(id, {
    pendingId: id,
    attempt: ++nextAttempt,
    kind,
    sandboxId,
    hostId,
    start: performance.now(),
    utcMs: Date.now(),
    points: [],
    last: new Map(),
    dropped: 0,
  });
}

export function bindArrival(
  id: string | null,
  sandboxId: string,
  hostId: string,
): void {
  if (id === null) return;
  const trace = arrivals.get(id);
  if (!trace) return beginArrival(id, "resume", sandboxId, hostId);
  trace.sandboxId = sandboxId;
  trace.hostId = hostId;
}

export function endArrival(id: string | null, outcome: string): void {
  if (id === null) return;
  const trace = arrivals.get(id);
  if (!trace) return;
  arrivals.delete(id);
  if (!arrivals.size) reads.clear();
  else for (const read of reads.values()) read.waiters.delete(trace.attempt);
  const pages: Fields[][] = [];
  for (const point of trace.points.sort((a, b) => a.at - b.at)) {
    if (!pages.length || pages[pages.length - 1].length === 16) pages.push([]);
    pages[pages.length - 1].push({
      ms: Math.round((point.at - trace.start) * 1000) / 1000,
      name: point.name,
      ...point.fields,
    });
  }
  appLogger.debug("[sandbox-delivery-trace]", {
    ...(trace.kind === "computer"
      ? {}
      : {
          windowKey: windowKey ?? null,
          pendingId: id,
          sandboxId: trace.sandboxId,
          hostId: trace.hostId,
        }),
    attempt: trace.attempt,
    kind: trace.kind,

    utcMs: trace.utcMs,
    outcome,
    durationMs: Math.round(performance.now() - trace.start),
    dropped: trace.dropped,
    pages,
  });
}

function uniqueArrival(
  key: "hostId" | "sandboxId",
  value: string,
): Arrival | undefined {
  let found: Arrival | undefined;
  for (const trace of arrivals.values()) {
    if (trace[key] !== value) continue;
    if (found) return undefined;
    found = trace;
  }
  return found;
}

export function accountArrival(id: string): object | undefined {
  return arrivals.get(id);
}

export function accountChangeReceived(hostId: string, catchUp: boolean): void {
  for (const trace of arrivals.values()) {
    if (trace.hostId === hostId)
      deliveryPoint(trace.pendingId, "accountChangeReceived", { catchUp });
  }
}

export function hostChange(hostId: string, name: string, fields: Fields): void {
  const trace = uniqueArrival("hostId", hostId);
  if (trace) deliveryChange(trace.pendingId, name, fields);
}

export function watchEligible(
  hostId: string,
  registration: number,
  existing: boolean,
): void {
  const trace = uniqueArrival("hostId", hostId);
  if (!trace || trace.eligibleRegistration === registration) return;
  trace.eligibleRegistration = registration;
  deliveryPoint(trace.pendingId, "eligible", { registration, existing });
}

export function directoryResult(
  entries: readonly { hostId: string }[] | "discard" | "failed",
): void {
  for (const trace of arrivals.values()) {
    const host = trace.hostId;
    if (!host || uniqueArrival("hostId", host) !== trace) continue;
    let result: string;
    if (typeof entries === "string") result = entries;
    else
      result = entries.some((row) => row.hostId === host) ? "listed" : "miss";
    deliveryPoint(trace.pendingId, "directory", { result });
  }
}

observeDeliveryTransport((host, session, generation, mark) => {
  const trace = uniqueArrival("hostId", host);
  if (!trace) return;
  if (
    trace.kind === "computer" &&
    (!("method" in mark) || mark.method !== "providers.list")
  )
    return;
  const instance = sessions.get(session) ?? ++nextSession;
  sessions.set(session, instance);
  // Never attach a late write/answer to a different attempt on the same host.
  if (
    "requestId" in mark &&
    mark.event !== "enqueue" &&
    !trace.points.some(
      (point) =>
        point.name === "enqueue" &&
        point.fields.session === instance &&
        point.fields.requestId === mark.requestId,
    )
  )
    return;
  const { event, ...rpc } = mark;
  deliveryPoint(trace.pendingId, event, {
    session: instance,
    generation,
    ...rpc,
  });
});

// Query joins are known only once the selected answer supplies its sequence.
// Retain a small history, including reads started by a different waiter.
interface ReadTrace {
  points: Point[];
  waiters: Set<number>;
  kind: "single" | "list";
}
const reads = new Map<number, ReadTrace>();

export function readPoint(
  sequence: number,
  event: string,
  result: string,
): void {
  const read = reads.get(sequence);
  if (!read) return;
  const point = {
    at: performance.now(),
    name: event,
    fields: { sequence, source: read.kind, result },
  };
  if (read.points.length < 16) read.points.push(point);
  for (const trace of arrivals.values())
    if (read.waiters.has(trace.attempt)) push(trace, point);
}

export function startRead(sequence: number, sandboxId: string | null): void {
  if (!arrivals.size) return;
  if (reads.size >= 64) {
    const first = reads.keys().next().value;
    if (first !== undefined) reads.delete(first);
  }
  const trace =
    sandboxId === null ? undefined : uniqueArrival("sandboxId", sandboxId);
  reads.set(sequence, {
    points: [],
    waiters: new Set(trace ? [trace.attempt] : []),
    kind: sandboxId === null ? "list" : "single",
  });
  readPoint(sequence, "dispatch", "sent");
}

export function readTap(sequence: number): ReadTap | undefined {
  const read = reads.get(sequence);
  if (!read) return undefined;
  return (event, result) => {
    if (reads.get(sequence) === read) readPoint(sequence, event, result);
  };
}

export function joinRead(
  id: string | null,
  sequence: number | null,
  reason: string,
): void {
  if (id === null || sequence === null) return;
  const trace = arrivals.get(id);
  const read = reads.get(sequence);
  if (!trace || !read) return;
  if (!read.waiters.has(trace.attempt)) {
    read.waiters.add(trace.attempt);
    for (const point of read.points) push(trace, point);
  }
  deliveryChange(id, "join", { sequence, source: read.kind, reason });
}

export function rowRead(
  sandboxId: string,
  sequence: number | null,
  reason: string,
): void {
  const trace = uniqueArrival("sandboxId", sandboxId);
  if (trace) {
    if (sequence === null)
      deliveryPoint(trace.pendingId, "fallback", { reason });
    else joinRead(trace.pendingId, sequence, reason);
  }
}

const starts = new WeakMap<StagedSandboxLineage, StartTiming>();

export function recordStartTiming(
  stage: StagedSandbox | null,
  timing: StartTiming,
): void {
  if (stage?.phase === "handoff")
    starts.set(stagedSandboxLineage(stage), timing);
}

export type AgentGate =
  | "pending-executable"
  | "waiting"
  | "expiry"
  | "account-positive"
  | "other";

interface SandboxDelivery {
  previousGate?: AgentGate;
  agentRelease?:
    | "executable"
    | Exclude<AgentGate, "waiting" | "pending-executable">;
  start?: StartTiming;
  readonly startedAt: number;
  /** When each step was first reached, in ms since the start. */
  readonly reached: Map<SandboxDeliveryStep, number>;
  /** How long the read behind `listed` took. */
  listReadMs: number | null;
}

const deliveries = new Map<string, SandboxDelivery>();

let readNow: () => number = () => performance.now();

/** The steps an attempt can begin at; `issue` is a Retry of a claimed message. */
const FIRST_STEPS: ReadonlySet<SandboxDeliveryStep> = new Set([
  "handoff",
  "prepare",
  "issue",
]);

/**
 * The first step an attempt reaches starts its clock; a step reached again
 * keeps its first time. A later step with no attempt open is dropped: it
 * answers one that already wrote its line.
 */
export function markSandboxDelivery(
  pendingId: string,
  step: SandboxDeliveryStep,
): void {
  const now = readNow();
  let delivery = deliveries.get(pendingId);
  if (delivery === undefined) {
    if (!FIRST_STEPS.has(step)) return;
    delivery = { startedAt: now, reached: new Map(), listReadMs: null };
    deliveries.set(pendingId, delivery);
  }
  if (!arrivals.has(pendingId) && FIRST_STEPS.has(step))
    beginArrival(pendingId, "retry", null, null);
  if (!delivery.reached.has(step)) {
    delivery.reached.set(step, Math.round(now - delivery.startedAt));
    deliveryPoint(pendingId, step, {});
  }
}

function markAgentGate(
  pendingId: string,
  delivery: SandboxDelivery,
  gate: AgentGate,
  ready: boolean,
): void {
  const previous = delivery.previousGate;
  delivery.previousGate = gate;
  if (gate === "pending-executable") return;
  markSandboxDelivery(pendingId, "executable");
  if (gate === "waiting") {
    markSandboxDelivery(pendingId, "accountWaitStart");
    return;
  }
  // A login already visible when launch becomes possible didn't hold it up.
  if (ready)
    delivery.agentRelease =
      gate === "expiry" || previous === "waiting" ? gate : "executable";
}

export function markSandboxDeliveryReadiness(
  pendingId: string,
  facts: Pick<PendingSendFacts, "settingsReady" | "agentReady" | "modelReady">,
  answered: {
    readonly agents: boolean;
    readonly providers: boolean;
    readonly gate?: AgentGate;
  },
  stage: StagedSandbox,
): void {
  if (stage.createdSandboxId && stage.createdHostId)
    bindArrival(pendingId, stage.createdSandboxId, stage.createdHostId);
  markSandboxDelivery(pendingId, "handoff");
  deliveryChange(pendingId, "gates", {
    settings: facts.settingsReady,
    agent: facts.agentReady,
    model: facts.modelReady,
    gate: answered.gate ?? null,
  });
  const delivery = deliveries.get(pendingId);
  const lineage = stagedSandboxLineage(stage);
  const timing = starts.get(lineage);
  if (delivery && timing) {
    delivery.start = timing;
    starts.delete(lineage);
  }
  if (facts.settingsReady) markSandboxDelivery(pendingId, "settings");
  if (answered.agents) markSandboxDelivery(pendingId, "agents");
  if (answered.providers) markSandboxDelivery(pendingId, "providers");
  if (delivery && answered.gate !== undefined && !delivery.reached.has("agent"))
    markAgentGate(pendingId, delivery, answered.gate, facts.agentReady);
  if (facts.agentReady) markSandboxDelivery(pendingId, "agent");
  if (facts.modelReady) markSandboxDelivery(pendingId, "model");
}

/** The first list read that counts for a claimed message, sent at `readSentAt`. */
export function markSandboxDeliveryListed(
  pendingId: string,
  readSentAt: number,
): void {
  const delivery = deliveries.get(pendingId);
  if (delivery === undefined || delivery.reached.has("listed")) return;
  markSandboxDelivery(pendingId, "listed");
  delivery.listReadMs = Date.now() - readSentAt;
}

/**
 * One line per attempt: the ms from its first step to each step it reached.
 * Nothing for a send with no attempt open, so the first ending is the one
 * said. The pending id is its only identifier, as in `landing-send-log.ts`.
 */
export function finishSandboxDelivery(
  pendingId: string,
  outcome: SandboxDeliveryOutcome,
): void {
  const delivery = deliveries.get(pendingId);
  if (delivery === undefined) return;
  deliveries.delete(pendingId);
  endArrival(pendingId, outcome);
  appLogger.info("[sandbox-delivery]", {
    pendingId,
    outcome,
    ...delivery.start,
    ...(delivery.previousGate === undefined
      ? {}
      : {
          hintAttempts:
            Number(delivery.reached.has("hint1")) +
            Number(delivery.reached.has("hint2")),
          ...(delivery.agentRelease === undefined
            ? {}
            : { agentRelease: delivery.agentRelease }),
        }),
    totalMs: Math.round(readNow() - delivery.startedAt),
    ...Object.fromEntries(
      [...delivery.reached].map(([step, ms]) => [`${step}Ms`, ms]),
    ),
    ...(delivery.listReadMs === null
      ? {}
      : { listReadMs: delivery.listReadMs }),
  });
}

/**
 * The hand-offs already sent on once: a send after that is a person's Retry.
 * Kept by the lineage's preparation, which a failed send passes on.
 */
const resubmitted = new WeakSet<StagedSandboxLineage["preparation"]>();

/**
 * The delivery with no held message: a draft its own composer sends again on
 * the ready sandbox. `sendMs` is its uploads and its create. `waitedMs` is the
 * wait from the hand-off to that send, and null where the time between them is
 * the person's: a Retry, or a hand-off from before this page loaded.
 */
export function stagedResubmitTiming(
  stage: Pick<StagedSandbox, "stepAt">,
  lineage: StagedSandboxLineage,
  retryPressed: boolean,
): (outcome: boolean | "not-sent" | "stale") => void {
  const retry = retryPressed || resubmitted.has(lineage.preparation);
  resubmitted.add(lineage.preparation);
  const issuedAt = Date.now();
  const { stepAt } = stage;
  const waitedMs =
    retry || stepAt === null || stepAt < performance.timeOrigin
      ? null
      : issuedAt - stepAt;
  return (outcome) => {
    appLogger.info("[sandbox-delivery] resubmit", {
      retry,
      sent: outcome === true,
      waitedMs,
      sendMs: Date.now() - issuedAt,
    });
  };
}

/**
 * What a Send passes on its way to the sandbox's create request, one after
 * another. `issued` is the request leaving this window, `answered` its answer.
 */
type SandboxCreateStep =
  | "handed"
  | "draftFlushed"
  | "sourceRemoved"
  | "taskCreated"
  | "confirmed"
  | "run"
  | "environment"
  | "boundary"
  | "issued"
  | "answered";

interface SandboxCreateTiming {
  readonly startedAt: number;
  readonly reached: Map<SandboxCreateStep | "catalogue", number>;
}

const creates = new Map<string, SandboxCreateTiming>();

/** Starts the clock at the person's Send, `pressedAt` on this module's clock. */
export function beginSandboxCreateTiming(
  pendingId: string,
  pressedAt: number,
): void {
  creates.set(pendingId, { startedAt: pressedAt, reached: new Map() });
  markSandboxCreate(pendingId, "handed");
}

/** This module's clock, for the press that `beginSandboxCreateTiming` takes. */
export function sandboxTimingNow(): number {
  return readNow();
}

/**
 * A step keeps its first time. A run with no press behind it, as after a
 * reload, starts the clock itself; any other step without one is dropped.
 * `catalogue` is the catalogue's answer, which the request does not wait for.
 */
export function markSandboxCreate(
  pendingId: string | null,
  step: SandboxCreateStep | "catalogue",
): void {
  if (pendingId === null) return;
  const now = readNow();
  let create = creates.get(pendingId);
  if (create === undefined) {
    if (step !== "run") return;
    create = { startedAt: now, reached: new Map() };
    creates.set(pendingId, create);
  }
  if (!create.reached.has(step))
    create.reached.set(step, Math.round(now - create.startedAt));
}

/** One line per create request. The pending id is its only identifier. */
export function finishSandboxCreateTiming(pendingId: string | null): void {
  if (pendingId === null) return;
  const create = creates.get(pendingId);
  if (create === undefined) return;
  creates.delete(pendingId);
  // Superseded before the request left: there is no create to say anything of.
  if (!create.reached.has("issued")) return;
  appLogger.info("[sandbox-create]", {
    pendingId,
    ...Object.fromEntries(
      [...create.reached].map(([step, ms]) => [`${step}Ms`, ms]),
    ),
  });
}

/** A run that ended without a create request says nothing. */
export function dropSandboxCreateTiming(pendingId: string | null): void {
  if (pendingId !== null) creates.delete(pendingId);
}

/** Moves only this module's clock: React's scheduler reads `performance.now` too. */
export function setSandboxDeliveryClockForTests(
  clock: (() => number) | null,
): void {
  readNow = clock ?? (() => performance.now());
}
