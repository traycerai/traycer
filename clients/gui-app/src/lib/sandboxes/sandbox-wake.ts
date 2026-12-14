import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  sendSandboxOperation,
  SandboxUnansweredError,
} from "@/hooks/sandboxes/sandbox-operation-request";
import {
  beginSandboxRead,
  heldSandboxWake,
  observeSandboxOperations,
} from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { sandboxStartEvidence } from "./sandbox-start-evidence";
import {
  MutationObserver as QueryMutationObserver,
  type QueryClient,
  type Mutation,
} from "@tanstack/react-query";
import { toast } from "sonner";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  sandboxWakeFromFacts,
  outcomeOfWakeFailure,
  wakeVerbFor,
  isSandboxAtRest,
  SANDBOX_OUT_OF_CREDITS,
  sandboxWakeCapacityRefusalMessage,
  type SandboxWakeOutcome,
  type SandboxWakeVerb,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxVerbGesture,
  SandboxOperationEvidence,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostDirectoryService } from "@/lib/host";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { queryClient } from "@/lib/query-client";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import { formatCreditsRequired } from "@/lib/sandboxes/sandbox-pricing";
import {
  CHECK_AGAIN,
  CANNOT_CONFIRM_YET,
  sandboxOperationMessage,
  sandboxCreditShortLine,
  teamPossessive,
  type SandboxConfigurationCopy,
} from "@/lib/sandboxes/sandbox-strings";

/** How often the sandbox list is re-read while a wake is under way. */
const WAKE_POLL_INTERVAL_MS = 2_000;

export type SandboxWakeAnswer =
  | Exclude<SandboxWakeOutcome, { kind: "failed" }>
  /** `verb` is the verb this wake sent or followed; absent when none was. */
  | (Extract<SandboxWakeOutcome, { kind: "failed" }> & {
      readonly verb?: SandboxWakeVerb;
    })
  | {
      readonly kind: "unconfirmed";
      /** The pre-press operation for a local wake, or the server hold itself. */
      readonly previousAt?: number;
      /** Present for a locally dispatched wake, including a lost connection. */
      readonly source?: SandboxSummary["state"];
      readonly pressId?: string;
      readonly resent?: true;
      readonly name: string;
      readonly evidence: SandboxOperationEvidence;
    }
  | {
      readonly kind: "operation-failed";
      readonly name: string;
      readonly evidence: SandboxOperationEvidence;
      readonly failureCode: string | null;
    }
  /** The wake's operation landed at rest with no failure: nothing to retry. */
  | { readonly kind: "rested" };

/**
 * Two tabs opening on the same resting computer join a single wake.
 * Keyed by the account as well as the host: a wake started under another
 * account is fenced (see `readSandboxFacts`), so a caller signed in as someone
 * else never joins it and is never handed its outcome.
 */
interface WakeFlight {
  readonly answer: Promise<SandboxWakeAnswer>;
  readonly current: () => boolean;
  readonly controller: AbortController;
  callers: number;
  reported: boolean;
}

const wakesInFlight = new Map<string, WakeFlight>();

/** Leaving a view can stop its reads, but cannot recall a verb already sent. */
interface SendingWake {
  readonly current: () => boolean;
  readonly first: SandboxSummary;
  readonly answer: Promise<SandboxWakeAnswer | null>;
}

const sendingWakes = new Map<string, SendingWake>();

function wakeKey(startedBy: string | null, hostId: string): string {
  return JSON.stringify([startedBy, hostId]);
}

/**
 * A wake's outcome, and whether this call joined a wake another caller
 * started. The first remaining caller reports it, so a shared wake toasts once.
 */
interface SandboxWakeRun {
  readonly outcome: SandboxWakeAnswer;
  readonly joined: boolean;
}

/**
 * The account a wake started under is no longer the one signed in. The wake
 * stops there: its next read would run under the new account's bearer, and
 * that account's list does not hold this sandbox, so the read would call it
 * gone. Thrown, so it rejects the wake. The starter's observer then sees the
 * account changed and reports nothing.
 */
class SandboxWakeAccountChangedError extends Error {
  constructor() {
    super("The signed-in account changed while the sandbox was waking.");
    this.name = "SandboxWakeAccountChangedError";
  }
}

function assertStillSignedIn(current: () => boolean): void {
  if (!current()) {
    throw new SandboxWakeAccountChangedError();
  }
}

interface WakeOrigin {
  readonly client: QueryClient;
  readonly signal: AbortSignal;
  readonly userId: string | null;
  readonly current: () => boolean;
}

/**
 * One list read for the wake, fenced on both sides. The account is checked
 * before the read, so a read is never sent under another account's bearer.
 * It is checked again after, because a switch can land while the read is in
 * flight.
 */
async function readSandboxFacts(
  auth: AuthService,
  hostId: string,
  origin: WakeOrigin,
): Promise<
  | { row: SandboxSummary; moving: { previousAt: number | undefined } | null }
  | null
  | undefined
> {
  origin.signal.throwIfAborted();
  const { current, client, userId } = origin;
  const sequence = beginSandboxRead();
  assertStillSignedIn(current);
  const result = await auth.listSandboxes().catch(() => null);
  origin.signal.throwIfAborted();
  assertStillSignedIn(current);
  if (result?.kind !== "ok") return undefined;
  const row =
    result.response.sandboxes.find((s) => s.hostId === hostId) ?? null;
  if (!row) return null;
  // A first read may retire a moving hold. This caller still joined that press.
  const held = heldSandboxWake(client, userId, row.id);
  observeSandboxOperations(client, userId, [row], sequence);
  return { row, moving: held?.evidence === null ? held : null };
}

async function wakeSandboxHost(
  auth: AuthService,
  hostId: string,
  origin: WakeOrigin,
  gesture: SandboxVerbGesture | null,
): Promise<SandboxWakeAnswer> {
  // The request can settle while this caller's first read is on the wire.
  const key = wakeKey(origin.userId, hostId);
  const sending = sendingWakes.get(key);
  const read = await readSandboxFacts(auth, hostId, origin);
  origin.signal.throwIfAborted();
  if (read === undefined)
    return { kind: "failed", detail: "Could not read the sandbox" };
  if (read === null) return { kind: "not-wakeable", state: null };
  const { row: first, moving } = read;
  const joined = joinExistingWake(auth, first, origin, { moving, sending });
  if (joined) return joined;
  const initial = wakeFromRow(first);
  if (initial !== null) return initial;
  const verb = wakeVerbFor(first.state);
  if (verb === null)
    return awaitWakeReport(auth, first, origin, {
      baseline: joinedBaseline(first),
      pending: null,
    });
  assertStillSignedIn(origin.current);
  const answer = sendWake(auth, first, origin, { verb, gesture });
  const request = { current: origin.current, first, answer };
  sendingWakes.set(key, request);
  try {
    const result = await answer;
    if (result) return result;
  } finally {
    if (sendingWakes.get(key) === request) sendingWakes.delete(key);
  }
  return awaitWakeReport(auth, first, origin, {
    baseline: { at: first.operation?.at, includeSame: false },
    pending: null,
  });
}

async function sendWake(
  auth: AuthService,
  first: SandboxSummary,
  origin: WakeOrigin,
  {
    verb,
    gesture,
  }: { verb: "start" | "resume"; gesture: SandboxVerbGesture | null },
): Promise<SandboxWakeAnswer | null> {
  try {
    const result = await sendSandboxOperation(
      origin.client,
      auth,
      { sandboxId: first.id, verb, source: first },
      () =>
        auth.runSandboxVerb(
          first.id,
          verb,
          gesture,
          SANDBOX_VERB_FETCH_TIMEOUT_MS,
        ),
    );
    return result.kind === "ok"
      ? null
      : withSentVerb(outcomeOfWakeFailure(result), verb);
  } catch (error) {
    return withSentVerb(wakeError(first, verb, error), verb);
  }
}

/** A wake in progress can acquire evidence or land without changing its
 * start. An operation already settled when we join, a failure or the rest a
 * pending press starts from, cannot end that press. */
function joinedBaseline(first: SandboxSummary): WakeBaseline {
  return {
    at: first.operation?.at,
    includeSame:
      !first.operation?.evidence && wakeVerbFor(first.state) === null,
  };
}

interface WakeBaseline {
  readonly at: number | undefined;
  readonly includeSame: boolean;
}

function followSendingWake(
  auth: AuthService,
  first: SandboxSummary,
  origin: WakeOrigin,
  sending: SendingWake | undefined,
): Promise<SandboxWakeAnswer> | null {
  if (!sending?.current() || sending.first.id !== first.id) return null;
  const baseline = { at: sending.first.operation?.at, includeSame: false };
  return sending.answer.then(
    (result) =>
      result ??
      wakeReport(first, baseline, false) ??
      awaitWakeReport(auth, first, origin, { baseline, pending: null }),
  );
}

function joinExistingWake(
  auth: AuthService,
  first: SandboxSummary,
  origin: WakeOrigin,
  {
    moving,
    sending,
  }: {
    moving: { previousAt: number | undefined } | null;
    sending: SendingWake | undefined;
  },
): SandboxWakeAnswer | Promise<SandboxWakeAnswer> | null {
  const outstanding = followSendingWake(auth, first, origin, sending);
  if (outstanding) return outstanding;
  const held = heldSandboxWake(origin.client, origin.userId, first.id);
  if (held?.evidence)
    return {
      kind: "unconfirmed",
      name: first.displayName,
      evidence: held.evidence,
      previousAt: held.press?.previousAt ?? held.observedAt,
      source: held.press?.source,
      pressId: held.pressId,
      resent: held.resent,
    };
  const verb = wakeVerbFor(first.state);
  const pending = verb && wakeVerbPending(origin, first.id, verb);
  if (pending || moving || held) {
    const accepted = moving ?? held;
    const baseline = accepted
      ? { at: accepted.previousAt, includeSame: false }
      : joinedBaseline(first);
    const report = wakeReport(first, baseline, false);
    return (
      report ?? awaitWakeReport(auth, first, origin, { baseline, pending })
    );
  }
  return null;
}

/** A failed wake names the verb it sent, so its line names that verb. */
function withSentVerb(
  answer: SandboxWakeAnswer,
  verb: SandboxWakeVerb | null,
): SandboxWakeAnswer {
  return answer.kind === "failed" && verb !== null
    ? { ...answer, verb }
    : answer;
}

function wakeError(
  first: SandboxSummary,
  verb: "start" | "resume",
  error: unknown,
): SandboxWakeAnswer {
  if (error instanceof SandboxUnansweredError)
    return {
      kind: "unconfirmed",
      name: first.displayName,
      evidence: { verb, result: "unproved", cause: null },
      previousAt: first.operation?.at,
      source: first.state,
      pressId: error.pressId,
    };
  if (error instanceof SandboxOperationError)
    return outcomeOfWakeFailure(error.failure);
  throw error;
}

/** Opening a tab can race the same verb pressed on a card. */
function wakeVerbPending(
  origin: WakeOrigin,
  sandboxId: string,
  verb: "start" | "resume",
): Mutation | null {
  return (
    origin.client
      .getMutationCache()
      .findAll({
        mutationKey: sandboxMutationKeys.verb(sandboxId),
        status: "pending",
      })
      .find(({ state }) => {
        const context = state.context;
        return (
          state.variables === verb &&
          typeof context === "object" &&
          context !== null &&
          "userId" in context &&
          context.userId === origin.userId
        );
      }) ?? null
  );
}

function wakeFromRow(row: SandboxSummary): SandboxWakeOutcome | null {
  return sandboxWakeFromFacts({
    sandboxId: row.id,
    state: row.state,
    frozen: row.frozen,
  });
}

/**
 * `afterMove`: the read began after the wake's accepted reply, or after a read
 * that found the wake under way. An accepted wake moves the row before its
 * reply, so such a read that finds the row at rest with no operation to read
 * (an older server, or one this build cannot parse) saw the wake end.
 */
function wakeReport(
  row: SandboxSummary,
  { at, includeSame }: WakeBaseline,
  afterMove: boolean,
): SandboxWakeAnswer | null {
  const operation = row.operation;
  if (!operation) {
    return (
      wakeFromRow(row) ??
      (afterMove && isSandboxAtRest(row.state) ? { kind: "rested" } : null)
    );
  }
  if (
    !(
      at === undefined ||
      operation.at > at ||
      (includeSame && operation.at === at)
    )
  )
    return wakeFromRow(row);
  const evidence = sandboxStartEvidence(row);
  if (evidence?.result === "unproved")
    return {
      kind: "unconfirmed",
      name: row.displayName,
      evidence,
      previousAt: operation.at,
    };
  if (evidence)
    return {
      kind: "operation-failed",
      name: row.displayName,
      evidence,
      failureCode: row.failureCode,
    };
  if (!landedAtRest(row)) return wakeFromRow(row);
  // Ordinary operations and older servers carry no evidence: a wake rolled
  // back lands at rest with the `failure` cause.
  if (operation.outcomeCause === "failure") {
    const failed: SandboxWakeAnswer = {
      kind: "failed",
      detail: "The sandbox stopped after a failed wake",
      failureCode: row.failureCode ?? operation.outcomeDetail ?? undefined,
    };
    return withSentVerb(failed, wakeVerbFor(operation.fromState));
  }
  return { kind: "rested" };
}

function landedAtRest(row: SandboxSummary): boolean {
  return isSandboxAtRest(row.state) && row.operation?.state === row.state;
}

async function awaitWakeReport(
  auth: AuthService,
  first: SandboxSummary,
  origin: WakeOrigin,
  { baseline, pending }: { baseline: WakeBaseline; pending: Mutation | null },
): Promise<SandboxWakeAnswer> {
  for (;;) {
    await nextWakeRead(origin.signal);
    assertStillSignedIn(origin.current);
    if (pending?.state.status === "pending") continue;
    if (pending?.state.status === "error") {
      const verb = wakeVerbFor(first.state);
      if (verb)
        return withSentVerb(wakeError(first, verb, pending.state.error), verb);
    }
    const read = await readSandboxFacts(auth, first.hostId, origin);
    if (read === undefined) continue;
    if (!read || read.row.id !== first.id)
      return { kind: "not-wakeable", state: null };
    const outcome = wakeReport(read.row, baseline, true);
    if (outcome !== null) return outcome;
  }
}

function nextWakeRead(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, WAKE_POLL_INTERVAL_MS);
    function cancel(): void {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

/** Each caller can leave independently. The last one stops the shared poll. */
async function runSharedWake(
  auth: AuthService,
  hostId: string,
  gesture: SandboxVerbGesture | null,
  origin: WakeOrigin,
): Promise<SandboxWakeRun> {
  const { current, userId, signal } = origin;
  signal.throwIfAborted();
  assertStillSignedIn(current);
  const key = wakeKey(userId, hostId);
  let flight = wakesInFlight.get(key);
  if (!flight?.current() || flight.controller.signal.aborted) {
    const controller = new AbortController();
    const answer = wakeSandboxHost(
      auth,
      hostId,
      { ...origin, signal: controller.signal },
      gesture,
    ).catch((error: unknown) => {
      if (!current() || controller.signal.aborted) throw error;
      return { kind: "failed", detail: "Could not wake the sandbox" } as const;
    });
    flight = { answer, current, controller, callers: 0, reported: false };
    wakesInFlight.set(key, flight);
  }
  flight.callers++;
  const left = Promise.withResolvers<never>();
  const cancel = (): void =>
    left.reject(new DOMException("Aborted", "AbortError"));
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const outcome = await Promise.race([flight.answer, left.promise]);
    signal.throwIfAborted();
    const joined = flight.reported;
    flight.reported = true;
    return { outcome, joined };
  } finally {
    signal.removeEventListener("abort", cancel);
    if (--flight.callers === 0) {
      flight.controller.abort();
      if (wakesInFlight.get(key) === flight) wakesInFlight.delete(key);
    }
  }
}

/** `null`: nothing is said as the person's own credits. */
function toastWakeOutcome(
  outcome: SandboxWakeAnswer,
  configuration: SandboxConfigurationCopy | null,
  check: () => void,
): void {
  switch (outcome.kind) {
    case "awake":
    case "rested":
      return;
    case "unconfirmed":
      toast.warning(CANNOT_CONFIRM_YET, {
        description: sandboxOperationMessage(outcome.name, outcome.evidence),
        action: { label: CHECK_AGAIN, onClick: check },
      });
      return;
    case "operation-failed":
      toast.error(sandboxOperationMessage(outcome.name, outcome.evidence));
      return;
    case "refused":
      // A team sandbox's wake is on the team's bundle, not the viewer's
      // credits, so the personal "your credits ran out" would misdirect.
      // Whose sandbox it is not known, the title says it alone.
      if (configuration === null) {
        toast.warning(SANDBOX_OUT_OF_CREDITS);
        return;
      }
      toast.warning(SANDBOX_OUT_OF_CREDITS, {
        description:
          configuration.kind === "team"
            ? `${teamPossessive(configuration.teamName)} bundle is out.`
            : outcome.message,
      });
      return;
    case "credit-gate": {
      const description = creditGateDescription(outcome, configuration);
      if (description === null) {
        toast.warning(NOT_ENOUGH_CREDITS_TO_WAKE);
        return;
      }
      toast.warning(NOT_ENOUGH_CREDITS_TO_WAKE, { description });
      return;
    }
    case "wake-not-available":
      toast.warning("This sandbox can't be woken from here yet");
      return;
    case "not-wakeable":
      toast.warning("This sandbox can't be woken", {
        description:
          outcome.state === null
            ? "It no longer exists."
            : `It is ${outcome.state}.`,
      });
      return;
    case "failed": {
      const message = sandboxWakeCapacityRefusalMessage(outcome.failureCode);
      if (message === null) toastWakeFailed();
      else toast.error(message);
      return;
    }
  }
}

const NOT_ENOUGH_CREDITS_TO_WAKE = "Not enough credits to wake this sandbox";

/**
 * While ownership is unknown, nothing is told as the person's own. A refusal
 * that named a team pot says which, as a row does. The person's own balance,
 * or an older server's silence, keeps the add-credits line.
 */
function creditGateDescription(
  outcome: Extract<SandboxWakeOutcome, { readonly kind: "credit-gate" }>,
  configuration: SandboxConfigurationCopy | null,
): string | null {
  if (configuration === null) return null;
  const { creditSource } = outcome;
  if (
    creditSource === undefined ||
    creditSource === null ||
    creditSource === "personal"
  ) {
    return addCreditsLine(outcome.shortfallMc);
  }
  return sandboxCreditShortLine(
    configuration,
    creditSource,
    outcome.shortfallMc,
    { waking: true, context: "sentence" },
  );
}

function addCreditsLine(shortfallMc: number | null): string {
  return shortfallMc === null
    ? "Add credits, then try again."
    : `Add ${formatCreditsRequired(shortfallMc)} credits, then try again.`;
}

export function toastWakeFailed(): void {
  toast.error("Couldn't wake this sandbox", {
    description: "Try again in a moment.",
  });
}

/** What a wake reads from the host runtime binding. */
interface SandboxWakeBinding {
  readonly auth: AuthService;
  readonly directory: HostDirectoryService;
}

/**
 * Starts waking a sandbox host: the one wake behind a tab open and a pick in
 * a host picker. Runs as a mutation under `sandboxMutationKeys.wake(hostId)`,
 * so a tile on that host shows "Resuming" while it runs, joins a wake already
 * in flight for the host rather than resuming it twice, and reports the
 * outcome once, from a caller still present. On any answer the directory
 * and the host list are refreshed, so a woken host dials the moment it is
 * listed `awake`. The wake's payer is said before it, where the action that
 * wakes it is offered (the consequences block's payer clause), so it asks
 * nothing here.
 *
 * Imperative (a `MutationObserver` per call) because a picker learns the host
 * at pick time, while a hook's mutation key is fixed when it mounts. The
 * outcome resolves for a caller that waits on it (the composer's send), and
 * is `null` for a caller that left, signed out, or has no control plane.
 *
 * `gesture` is what the wake is recorded as (Open terminal, Send, Open
 * files); a wake that joins one in flight keeps the first one's.
 */
export function startSandboxWake(
  { client, signal }: { client: QueryClient; signal: AbortSignal },
  binding: SandboxWakeBinding | null,
  hostId: string,
  gesture: SandboxVerbGesture | null,
): Promise<SandboxWakeAnswer | null> {
  return startSandboxWakeWithNotice({
    client,
    binding,
    hostId,
    gesture,
    signal,
    report: (show) => show(),
    onOriginSignIn: null,
  });
}

function startSandboxWakeWithNotice(input: {
  readonly client: QueryClient;
  readonly binding: SandboxWakeBinding | null;
  readonly hostId: string;
  readonly gesture: SandboxVerbGesture | null;
  readonly signal: AbortSignal;
  readonly report: (show: () => void) => void;
  readonly onOriginSignIn: (() => boolean) | null;
}): Promise<SandboxWakeAnswer | null> {
  const { client, binding, hostId, gesture, report, onOriginSignIn } = input;
  // Signed out there is no sandbox row to wake, and nothing a retry fixes.
  if (binding === null || onOriginSignIn?.() === false)
    return Promise.resolve(null);
  const { directory } = binding;
  const entry = directory.findById(hostId);
  const remote =
    entry !== null && isRemoteHostDirectoryEntry(entry) ? entry : null;
  // A row with no owner (an authn before `owner`) or no row says nothing about whose it is.
  let configuration: SandboxConfigurationCopy | null = null;
  if (remote !== null && remote.sandbox !== null) {
    if (remote.sandbox.ownerTeamName !== null) {
      configuration = { kind: "team", teamName: remote.sandbox.ownerTeamName };
    } else if (remote.owner?.kind === "user") {
      configuration = { kind: "personal" };
    }
  }
  return runSandboxWake({
    client,
    binding,
    hostId,
    configuration,
    gesture,
    signal: input.signal,
    report,
    onOriginSignIn,
  });
}

function runSandboxWake(input: {
  readonly client: QueryClient;
  readonly binding: SandboxWakeBinding;
  readonly hostId: string;
  readonly configuration: SandboxConfigurationCopy | null;
  readonly gesture: SandboxVerbGesture | null;
  readonly signal: AbortSignal;
  readonly report: (show: () => void) => void;
  readonly onOriginSignIn: (() => boolean) | null;
}): Promise<SandboxWakeAnswer | null> {
  const { client, binding, hostId, configuration, gesture, report } = input;
  const { auth, directory } = binding;
  // The sign-in this wake runs for. A wake that ends under another sign-in
  // stops polling (see `readSandboxFacts`), and reports and refreshes nothing:
  // its outcome, a credit shortfall included, is the first sign-in's. The next
  // wake under the right sign-in starts fresh.
  const chosen = auth.chosenSignIn();
  const startedBy = chosen.userId;
  const current = (): boolean =>
    auth.signInCurrent(chosen) && input.onOriginSignIn?.() !== false;
  const observer = new QueryMutationObserver<SandboxWakeRun>(client, {
    mutationKey: sandboxMutationKeys.wake(hostId),
    mutationFn: () =>
      runSharedWake(auth, hostId, gesture, {
        client,
        signal: input.signal,
        userId: startedBy,
        current,
      }),
    onSuccess: (run) => {
      if (run.joined || input.signal.aborted || !current()) return;
      const refresh = (): void => {
        if (!current()) return;
        void directory.refresh();
        void client.invalidateQueries({
          queryKey: authQueryKeys.registeredHostsAll(),
        });
      };
      refresh();
      if (run.outcome.kind !== "awake") {
        report(() =>
          toastWakeOutcome(run.outcome, configuration, () => {
            if (!current()) return;
            refresh();
            const queryKey = sandboxQueryKeys.list(auth, startedBy);
            if (client.getQueryCache().find({ queryKey })?.isActive()) {
              void client.invalidateQueries({ queryKey });
            } else {
              // The toast outlives the view that started the wake, and so
              // does its one read.
              void readSandboxFacts(auth, hostId, {
                client,
                signal: new AbortController().signal,
                userId: startedBy,
                current,
              }).catch(() => undefined);
            }
          }),
        );
      }
    },
  });
  // Subscribed for the mutation's life, so the cache can collect it once it
  // settles; a fenced wake no longer belongs to the signed-in account.
  const unsubscribe = observer.subscribe(() => undefined);
  return observer
    .mutate()
    .then(
      (run) => run.outcome,
      () => null,
    )
    .finally(unsubscribe);
}

/**
 * What a `pin` or `bind` picker calls with the row it was given: a sleeping,
 * non-frozen sandbox is woken (the pick is the user's next action);
 * every other row is left alone. The caller still stores its pick at
 * once; its surface follows the fallback until the sandbox answers.
 *
 * Not a hook: a pick is an event, and the pickers render in places that have
 * no query provider of their own. It reads the app-wide binding and query
 * client, the same objects the providers hand the rest of the app.
 * `gesture` is what the pick is recorded as (a new terminal's host pick is
 * Open terminal); `null` for a plain pick.
 */
export function wakeSandboxOnPick(
  host: HostScopeOption,
  gesture: SandboxVerbGesture | null,
): (() => void) | undefined {
  if (!isSleepingSandboxPick(host)) return undefined;
  return pickedWake(host, gesture, (show) => show(), null);
}

/** The pool start owns the notice while it waits for the selected host. */
export function wakeSandboxOnPickWithNotice(
  host: HostScopeOption,
  report: (show: () => void) => void,
  onOriginSignIn: () => boolean,
): void {
  if (!onOriginSignIn()) return;
  if (!isSleepingSandboxPick(host)) return;
  pickedWake(host, null, report, onOriginSignIn);
}

/** A saved pick belongs to the window after its picker closes. A temporary
 * pick (a workspace subpage) can end when the subpage goes away. */
function pickedWake(
  host: HostScopeOption,
  gesture: SandboxVerbGesture | null,
  report: (show: () => void) => void,
  onOriginSignIn: (() => boolean) | null,
): () => void {
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  window.addEventListener("pagehide", cancel, { once: true });
  void startSandboxWakeWithNotice({
    client: queryClient,
    binding: getHostBindingSnapshot(),
    hostId: host.hostId,
    gesture,
    signal: controller.signal,
    report,
    onOriginSignIn,
  }).finally(() => window.removeEventListener("pagehide", cancel));
  return cancel;
}
