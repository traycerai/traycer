import { openingHint, finishOpening } from "./awake-session-timing";
import { deliveryDirectory } from "@/lib/host/directory-timing";
import type { LandingWriteMarks } from "@traycer-clients/shared/pending-landing-return-operations";
import { appLogger } from "@/lib/logger";
import type { PendingSendFacts } from "@/lib/sandboxes/pending-sandbox-send-transition";
import type { StartTiming } from "./new-sandbox-start";
import type {
  StagedSandbox,
  StagedSandboxLineage,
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
  lineage: StagedSandboxLineage,
  timing: StartTiming,
): void {
  starts.set(lineage, timing);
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

const earlyHints = new Map<string, Map<SandboxDeliveryStep, number>>();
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
  if (step === "hint1" || step === "hint2") openingHint(pendingId, step);
  let delivery = deliveries.get(pendingId);
  if (delivery === undefined) {
    if (step === "hint1" || step === "hint2") {
      const hints =
        earlyHints.get(pendingId) ?? new Map<SandboxDeliveryStep, number>();
      if (!hints.has(step)) hints.set(step, now);
      earlyHints.set(pendingId, hints);
      return;
    }
    if (!FIRST_STEPS.has(step)) return;
    delivery = { startedAt: now, reached: new Map(), listReadMs: null };
    const hints = earlyHints.get(pendingId);
    if (hints && step === "handoff")
      for (const [hint, at] of hints)
        delivery.reached.set(hint, Math.round(at - now));
    earlyHints.delete(pendingId);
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
  lineage: StagedSandboxLineage,
): void {
  markSandboxDelivery(pendingId, "handoff");
  const delivery = deliveries.get(pendingId);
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
  finishOpening(pendingId, outcome);
  earlyHints.delete(pendingId);
  const delivery = deliveries.get(pendingId);
  if (delivery === undefined) return;
  deliveries.delete(pendingId);
  // Main wraps these fields once more. Nested arrays of records would
  // otherwise lose their entries at the file logger's depth limit.
  const { observation, directory: sampled, ...start } = delivery.start ?? {};
  const directory = sampled && deliveryDirectory(sampled);
  const { rows, ...marks } = observation ?? {};
  appLogger.info("[sandbox-delivery]", {
    pendingId,
    outcome,
    ...start,
    ...(observation && rows && { observation: marks, rows }),
    ...(directory && {
      directory: { counts: directory.counts },
      directoryReads: directory.reads,
      directoryGets: directory.gets,
    }),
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
  | "reservationWait"
  | "reservationGranted"
  | "removeIpc"
  | "removeReturned"
  | "retireIpc"
  | "retireReturned"
  | "adopted"
  | "driverObserved"
  | "joinedEarly"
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
  remove?: LandingWriteMarks;
  retire?: LandingWriteMarks;
  readonly startedAt: number;
  readonly reached: Map<SandboxCreateStep | "catalogue", number>;
}

const creates = new Map<string, SandboxCreateTiming>();

export function recordLandingWrite(
  id: string,
  step: "remove" | "retire",
  marks: LandingWriteMarks | undefined,
): void {
  const create = creates.get(id);
  if (create && marks) create[step] = marks;
}

/** Starts the clock at the person's Send, `pressedAt` on this module's clock. */
export function beginSandboxCreateTiming(
  pendingId: string,
  pressedAt: number,
): void {
  earlyHints.delete(pendingId);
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
    ...(create.remove && { remove: create.remove }),
    ...(create.retire && { retire: create.retire }),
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
