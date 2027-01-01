import type { QueryCache } from "@tanstack/react-query";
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
  accountReleasedBy?: AccountReleasedBy;
  accountQueryStartMs?: number;
}

/** Which provider list an account answer came from. */
export type AccountSource = "scoped" | "full";

/** `early`: no read of that list that started during this watch answered. */
type AccountReleasedBy = AccountSource | "early";

interface AccountRead {
  /** The read now out, by when it started. */
  startedAt: number | null;
  /** The start of the last read seen to answer. */
  answeredFrom: number | null;
}

/**
 * Each send's provider list reads of each kind. Apart from `deliveries`: a
 * first read starts before its delivery opens.
 */
const accountReads = new Map<string, Map<AccountSource, AccountRead>>();

/** The key part naming one message's own filtered read. */
export const FIRST_MESSAGE_READ = "first-message";

/**
 * Follows the send's provider list reads in the query cache, outside render: a
 * read's fetch state watched by a component would re-render it. Start it before
 * the reads do (a layout effect), and call the answer to stop.
 */
export function watchSandboxAccountReads(
  pendingId: string,
  cache: QueryCache,
  fullEntryHash: string,
): () => void {
  return cache.subscribe((event) => {
    if (event.type !== "updated") return;
    const { type } = event.action;
    if (type !== "fetch" && type !== "success" && type !== "error") return;
    const source = accountSourceOf(event.query, pendingId, fullEntryHash);
    if (source === null) return;
    const reads =
      accountReads.get(pendingId) ?? new Map<AccountSource, AccountRead>();
    accountReads.set(pendingId, reads);
    const read = reads.get(source) ?? { startedAt: null, answeredFrom: null };
    reads.set(source, read);
    if (type === "fetch") {
      read.startedAt = readNow();
      return;
    }
    if (type === "success")
      read.answeredFrom = read.startedAt ?? read.answeredFrom;
    read.startedAt = null;
  });
}

function accountSourceOf(
  query: { readonly queryHash: string; readonly queryKey: readonly unknown[] },
  pendingId: string,
  fullEntryHash: string,
): AccountSource | null {
  if (query.queryHash === fullEntryHash) return "full";
  const named = query.queryKey.indexOf(FIRST_MESSAGE_READ);
  return named >= 0 && query.queryKey[named + 1] === pendingId
    ? "scoped"
    : null;
}

function markAccountRelease(
  pendingId: string,
  delivery: SandboxDelivery,
  source: AccountSource,
): void {
  if (delivery.accountReleasedBy !== undefined) return;
  const from = accountReads.get(pendingId)?.get(source)?.answeredFrom ?? null;
  if (from === null) {
    delivery.accountReleasedBy = "early";
    return;
  }
  delivery.accountReleasedBy = source;
  delivery.accountQueryStartMs = Math.round(from - delivery.startedAt);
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
    delivery = {
      startedAt: now,
      reached: new Map(),
      listReadMs: null,
    };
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
    readonly accountSource: AccountSource;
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
  // A wait that ran out was released by no read.
  if (
    facts.agentReady &&
    delivery &&
    answered.gate !== undefined &&
    answered.gate !== "expiry"
  )
    markAccountRelease(pendingId, delivery, answered.accountSource);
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
  accountReads.delete(pendingId);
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
    ...(delivery.accountReleasedBy === undefined
      ? {}
      : { accountReleasedBy: delivery.accountReleasedBy }),
    ...(delivery.accountQueryStartMs === undefined
      ? {}
      : { accountQueryStartMs: delivery.accountQueryStartMs }),
    ...Object.fromEntries(
      [...delivery.reached].map(([step, ms]) => [`${step}Ms`, ms]),
    ),
    ...(delivery.listReadMs === null
      ? {}
      : { listReadMs: delivery.listReadMs }),
  });
}

/**
 * How late this window's event loop ran over one span: a timer set at its
 * start, and the long tasks that overlap it. Reading or stopping it stops the
 * observer.
 */
interface LoopWatch {
  readonly end: () => void;
  readonly read: () => {
    readonly lateMs: number | null;
    readonly longTaskMs: number | null;
  };
  readonly stop: () => void;
}

function watchLoop(): LoopWatch {
  const startedAt = readNow();
  let endedAt: number | null = null;
  let lateMs: number | null = null;
  setTimeout(() => {
    lateMs = Math.round(readNow() - startedAt);
  }, 0);
  const tasks: PerformanceEntry[] = [];
  const observer =
    typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes.includes("longtask")
      ? new PerformanceObserver((list) => {
          tasks.push(...list.getEntries());
        })
      : null;
  observer?.observe({ entryTypes: ["longtask"] });
  const stop = (): void => {
    if (observer === null) return;
    tasks.push(...observer.takeRecords());
    observer.disconnect();
  };
  return {
    end: () => {
      endedAt ??= readNow();
    },
    read: () => {
      if (observer === null) return { lateMs, longTaskMs: null };
      stop();
      const until = endedAt ?? readNow();
      const longTaskMs = tasks
        .filter(
          (task) =>
            task.startTime < until &&
            task.startTime + task.duration > startedAt,
        )
        .reduce((total, task) => total + task.duration, 0);
      return { lateMs, longTaskMs: Math.round(longTaskMs) };
    },
    stop,
  };
}

/** Around the Send's draft flush: call the answer once the flush settles. */
export function watchSandboxFlush(pendingId: string): () => void {
  const create = creates.get(pendingId);
  if (create === undefined) return () => undefined;
  const watch = watchLoop();
  create.flushWatch = watch;
  return () => {
    watch.end();
    // Stopped here, as no line may follow; a task later, to have this one's.
    setTimeout(watch.stop, 0);
  };
}

function flushFields(create: SandboxCreateTiming): Record<string, number> {
  if (create.flushWatch === undefined) return {};
  const { lateMs, longTaskMs } = create.flushWatch.read();
  return numbers({ flushLateMs: lateMs, flushLongTaskMs: longTaskMs });
}

function numbers(
  fields: Readonly<Record<string, number | null>>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(fields).flatMap(([key, value]) =>
      value === null ? [] : [[key, value]],
    ),
  );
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
  const watch = watchLoop();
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
      watch.end();
      setTimeout(() => {
        const { lateMs, longTaskMs } = watch.read();
        appLogger.info("[sandbox-delivery] receipt", {
          pendingId,
          ...numbers({
            receiptLateMs: lateMs,
            receiptLongTaskMs: longTaskMs,
            receiptRegisterMs: registerMs,
            receiptIpcMs: ipcMs,
          }),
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
  flushWatch?: LoopWatch;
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
  if (!create.reached.has("issued")) {
    create.flushWatch?.stop();
    return;
  }
  appLogger.info("[sandbox-create]", {
    pendingId,
    ...Object.fromEntries(
      [...create.reached].map(([step, ms]) => [`${step}Ms`, ms]),
    ),
    ...flushFields(create),
  });
}

/** A run that ended without a create request says nothing. */
export function dropSandboxCreateTiming(pendingId: string | null): void {
  if (pendingId === null) return;
  creates.get(pendingId)?.flushWatch?.stop();
  creates.delete(pendingId);
}

/** Moves only this module's clock: React's scheduler reads `performance.now` too. */
export function setSandboxDeliveryClockForTests(
  clock: (() => number) | null,
): void {
  readNow = clock ?? (() => performance.now());
}
