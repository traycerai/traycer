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
  if (!delivery.reached.has(step))
    delivery.reached.set(step, Math.round(now - delivery.startedAt));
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
  markSandboxDelivery(pendingId, "handoff");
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

export interface SandboxReceiptWatch {
  /** The chat hand-off's registration, ahead of the receipt. */
  readonly register: (register: () => void) => void;
  /** The blocking call to main that records the receipt. */
  readonly ipc: <T>(record: () => T) => T;
  /** Writes the record on a later task, so the late tick can be read. */
  readonly end: () => void;
}

/**
 * Around an accepted create's receipt. Its ticks follow the delivery's line in
 * a record of their own: that line is written before this task yields.
 */
export function watchSandboxReceipt(pendingId: string): SandboxReceiptWatch {
  const startedAt = readNow();
  let lateMs: number | null = null;
  setTimeout(() => {
    lateMs = Math.round(readNow() - startedAt);
  }, 0);
  let registerMs: number | null = null;
  let ipcMs: number | null = null;
  let ended = false;
  const timed = <T>(run: () => T, keep: (ms: number) => void): T => {
    const from = readNow();
    try {
      return run();
    } finally {
      keep(Math.round(readNow() - from));
    }
  };
  return {
    register: (register) =>
      timed(register, (ms) => {
        registerMs = ms;
      }),
    ipc: (record) =>
      timed(record, (ms) => {
        ipcMs = ms;
      }),
    end: () => {
      if (ended) return;
      ended = true;
      setTimeout(() => {
        appLogger.info("[sandbox-delivery] receipt", {
          pendingId,
          receiptLateMs: lateMs,
          receiptRegisterMs: registerMs,
          ...(ipcMs === null ? {} : { receiptIpcMs: ipcMs }),
        });
      }, 0);
    },
  };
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
  readonly expiry: number;
  flushLateMs?: number;
  readonly startedAt: number;
  readonly reached: Map<SandboxCreateStep | "catalogue", number>;
}

const creates = new Map<string, SandboxCreateTiming>();

// A handoff can stop before the run starts, or wait forever on a write.
// Bound only the timing record, independently of the operation it measures.
function startCreate(
  pendingId: string,
  startedAt: number,
): SandboxCreateTiming {
  dropSandboxCreateTiming(pendingId);
  const expiry = window.setTimeout(
    () => creates.delete(pendingId),
    15 * 60_000,
  );
  const create: SandboxCreateTiming = { startedAt, expiry, reached: new Map() };
  creates.set(pendingId, create);
  return create;
}

/** Timer delay from the start of the draft flush, if it fires before the line. */
export function watchSandboxFlush(pendingId: string): void {
  const create = creates.get(pendingId);
  if (create === undefined) return;
  const startedAt = readNow();
  setTimeout(() => {
    create.flushLateMs = Math.round(readNow() - startedAt);
  }, 0);
}

/** Starts the clock at the person's Send, `pressedAt` on this module's clock. */
export function beginSandboxCreateTiming(
  pendingId: string,
  pressedAt: number,
): void {
  startCreate(pendingId, pressedAt);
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
    create = startCreate(pendingId, now);
  }
  if (!create.reached.has(step))
    create.reached.set(step, Math.round(now - create.startedAt));
}

/** One line per create request. The pending id is its only identifier. */
export function finishSandboxCreateTiming(pendingId: string | null): void {
  if (pendingId === null) return;
  const create = creates.get(pendingId);
  if (create === undefined) return;
  dropSandboxCreateTiming(pendingId);
  // Superseded before the request left: there is no create to say anything of.
  if (!create.reached.has("issued")) return;
  appLogger.info("[sandbox-create]", {
    pendingId,
    ...(create.flushLateMs === undefined
      ? {}
      : { flushLateMs: create.flushLateMs }),
    ...Object.fromEntries(
      [...create.reached].map(([step, ms]) => [`${step}Ms`, ms]),
    ),
  });
}

/** A run that ended without a create request says nothing. */
export function dropSandboxCreateTiming(pendingId: string | null): void {
  if (pendingId === null) return;
  const create = creates.get(pendingId);
  if (create === undefined) return;
  window.clearTimeout(create.expiry);
  creates.delete(pendingId);
}

/** Moves only this module's clock: React's scheduler reads `performance.now` too. */
export function setSandboxDeliveryClockForTests(
  clock: (() => number) | null,
): void {
  readNow = clock ?? (() => performance.now());
}
