import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  retireConnectorServicesRead,
  retireUnreplacedConnectorRead,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";

/**
 * What a service still owes once the part an attempt wrote reads connected.
 * A further direct provider is a variant beside this one, and every consumer
 * is exhaustive over the union, so adding it is a type-checked change.
 */
export type ConnectorOwedStep = { readonly kind: "github-team" };

/** The one connect in flight for one service. */
export interface ConnectorAttemptScope {
  readonly environmentId: string;
  readonly catalogueId: string;
}

/**
 * An attempt that opened a browser page, and so has a return to read: the
 * part its write was for, and the step the service still owes after it. A
 * press has no write facts until it chooses a step, and the hand-off that
 * opens the page starts the attempt that carries them.
 */
export interface ConnectorAttemptSubject extends ConnectorAttemptScope {
  /** The part this attempt's write is for. */
  readonly part: "tools" | "events";
  /** The tools server that write connects, when the part is tools. */
  readonly serverId: string | null;
  /** The step the service still owes once that part reads connected. */
  readonly owed: ConnectorOwedStep | null;
  /**
   * The sign-in and view the page was opened on, and for a chat card the
   * proposal it was pressed on. A return whose lifetime ended acts on nothing,
   * whether or not its attempt is still the service's current one. A press has
   * no lifetime here: its own path holds it, and the owner reads it only to
   * decide what a return may do.
   */
  readonly lifetime: () => boolean;
}

/**
 * One attempt's identity. A token is compared, never read for its parts: an
 * effect holds the token it was issued under and asks the owner, at the
 * moment it would act, whether that token is still the service's current one.
 */
export interface ConnectorAttemptToken {
  readonly service: string;
  readonly minted: number;
}

interface AttemptRecord {
  readonly scope: ConnectorAttemptScope;
  /** The write facts, once a hand-off has opened a page for this attempt. */
  readonly subject: ConnectorAttemptSubject | null;
  /**
   * The rendered answer this attempt's write was fenced to. The owner holds
   * it for the attempt's whole life, including after a later press supersedes
   * it, so the write that spent it can still have it retired by its own
   * settle. Nothing else holds a reference to retire.
   */
  armed: ConnectorServicesFencedRead | null;
  /** Retires the attempt's return watch. Replaced when it registers one. */
  stopWatch: (() => void) | null;
}

/** Live attempts by token, current or superseded, until each one ends. */
const attempts = new Map<number, AttemptRecord>();
/** The current attempt's token for each service. */
const current = new Map<string, number>();
let lastMinted = 0;

function serviceKey(scope: ConnectorAttemptScope): string {
  return [scope.environmentId, scope.catalogueId].join("\u0000");
}

function mintAttempt(
  scope: ConnectorAttemptScope,
  subject: ConnectorAttemptSubject | null,
  armed: ConnectorServicesFencedRead | null,
): ConnectorAttemptToken {
  const service = serviceKey(scope);
  const held = current.get(service);
  if (held !== undefined) {
    attempts.get(held)?.stopWatch?.();
  }
  lastMinted += 1;
  const minted = lastMinted;
  attempts.set(minted, { scope, subject, armed, stopWatch: null });
  current.set(service, minted);
  return { service, minted };
}

/**
 * Starts a press's attempt on one service and answers its token, before it
 * reads or writes anything. A press on a service that already has one
 * supersedes it in this same step: the earlier attempt stops being current, so
 * every effect it issued - a focus tick, a combined read already in flight, an
 * owed step - does nothing when it resolves, and its return watch is retired.
 * The superseded attempt keeps its own armed answer, which only its own
 * write's settle may retire.
 *
 * `armed` is the rendered answer the press's stamp was taken from, or null for
 * a send fenced to a row the attempt read itself.
 */
export function startConnectorAttempt(
  scope: ConnectorAttemptScope,
  armed: ConnectorServicesFencedRead | null,
): ConnectorAttemptToken {
  return mintAttempt(scope, null, armed);
}

/**
 * Starts the attempt that owns a browser return, at the hand-off that opens
 * the page. It supersedes the press that opened it - the press's own work is
 * finished at the hand-off - so one service never has two attempts reading a
 * return, and nothing is armed on it: a return sends nothing, and the answer
 * the press was fenced to is its own press attempt's to retire.
 */
export function startConnectorReturnAttempt(
  subject: ConnectorAttemptSubject,
): ConnectorAttemptToken {
  return mintAttempt(subject, subject, null);
}

/**
 * Whether no later press has taken this token's row: true while the attempt
 * is its service's current one, and still true after that attempt has ended,
 * until another press mints. This is the question a result asks before it
 * publishes itself, because a mutation's per-call callbacks all run after the
 * hook's own settle has ended the attempt - TanStack awaits the hook's
 * `onSettled` and dispatches success only after it - so a live press would
 * otherwise lose its own line.
 *
 * Every async completion asks at the point it would have an effect, not when
 * it was issued, so no result depends on which of them arrives first.
 */
export function attemptCurrent(token: ConnectorAttemptToken): boolean {
  return current.get(token.service) === token.minted;
}

/**
 * Whether this attempt may still act: it has not ended and no later press has
 * taken its row. Anything an attempt does other than publish its own
 * finished result - send, open a page, read a return, keep a wait on screen -
 * asks this, so a stop, an expiry and a lifetime that ended each halt it.
 */
export function attemptRunning(token: ConnectorAttemptToken): boolean {
  return attempts.has(token.minted) && attemptCurrent(token);
}

/**
 * The write facts of an attempt that opened a page, while that attempt is
 * current and its lifetime holds: what a return may act on. A press that has
 * not reached its hand-off has none, and a superseded or expired attempt
 * answers nothing, which is how a late return writes nothing at all.
 */
export function liveAttemptSubject(
  token: ConnectorAttemptToken,
): ConnectorAttemptSubject | null {
  if (!attemptRunning(token)) return null;
  const record = attempts.get(token.minted);
  const subject = record?.subject ?? null;
  if (subject === null || !subject.lifetime()) return null;
  return subject;
}

/**
 * Registers the attempt's return watch, so a later press retires it in the
 * step that supersedes this attempt. A watch registered by an attempt that is
 * no longer current is retired at once rather than kept.
 */
export function attemptWatch(
  token: ConnectorAttemptToken,
  stop: () => void,
): void {
  if (!attemptRunning(token)) {
    stop();
    return;
  }
  const record = attempts.get(token.minted);
  if (record === undefined) return;
  record.stopWatch?.();
  record.stopWatch = stop;
}

/** Why an attempt ended, which decides what happens to the answer it spent. */
export type AttemptEnd =
  /** Its write left and did not take: the answer it carried is spent. */
  | "refused"
  /**
   * The list is no longer readable on this sign-in, so no reload of that
   * answer can replace it: the read is retired outright.
   */
  | "unreadable"
  /** Nothing was spent: the press stopped before its request left, or it took. */
  | "released";

/**
 * Ends an attempt and disarms it in the same step. A refusal retires the
 * answer the attempt was fenced to, so a row whose reload left that answer in
 * place goes back to a read rather than staying pressable with a stamp the
 * server has refused; the retirement is guarded by cache identity, so an
 * answer that has since been replaced is left alone. An attempt that is no
 * longer current still ends its own record: what it spent is a fact about the
 * server, not about which press is current.
 */
export async function endConnectorAttempt(
  token: ConnectorAttemptToken,
  end: AttemptEnd,
): Promise<void> {
  const record = attempts.get(token.minted);
  if (record === undefined) return;
  const armed = record.armed;
  record.armed = null;
  record.stopWatch?.();
  record.stopWatch = null;
  attempts.delete(token.minted);
  // The service's current token keeps pointing at this attempt: a press is
  // its row's last until another press takes it, which is what a result that
  // arrives after its own attempt ended must be able to ask.
  if (end === "released" || armed === null) return;
  // Stopping the answer's read is awaited, so a press made during it takes
  // the row. The retirement reads this claim again immediately before it
  // publishes, and its refusal becomes a no-op rather than landing on that
  // press's row.
  const holdsRow = (): boolean => attemptCurrent(token);
  if (end === "unreadable") {
    await retireConnectorServicesRead({ ...armed, owned: holdsRow });
    return;
  }
  await retireUnreplacedConnectorRead(armed, holdsRow);
}

/** The row an attempt's own return read, for a step the service still owes. */
export interface ConnectorAttemptReturn {
  readonly token: ConnectorAttemptToken;
  readonly subject: ConnectorAttemptSubject;
  readonly row: EnvironmentConnectorSummary;
}
