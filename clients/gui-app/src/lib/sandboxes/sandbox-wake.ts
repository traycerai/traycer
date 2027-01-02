import { invalidateListAfterMutation, noteListJoin } from "@/lib/list-reads";
import {
  matchQuery,
  MutationObserver as QueryMutationObserver,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ensureSandboxAwake,
  sandboxCapacityWait,
  isSandboxAsleep,
  isSandboxFrozenInEffect,
  SANDBOX_LIST_READ_LIMIT_MS,
  SANDBOX_OUT_OF_CREDITS,
  sandboxWakeRefusalMessage,
  type SandboxWakeBudget,
  type SandboxWakeLimit,
  type SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  HostListResponse,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type {
  SandboxListResponse,
  SandboxSummary,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { hostChoiceWakeTermsKey } from "@/components/settings/host-scope/host-choice-consequence";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import {
  knownSandboxFacts,
  sandboxStateOfSnapshotAgainstEntry,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import type { HostDirectoryService } from "@/lib/host";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { queryClient } from "@/lib/query-client";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import {
  DIRECTORY_REFRESH_PACE_MS,
  refreshDirectoryPaced,
} from "@/lib/host/paced-directory-refresh";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import {
  recordSandboxRowAnswer,
  fetchSandboxListObservation,
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  sandboxListReadSequence,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  creditsOfAccount,
  sandboxPayerAccount,
  sandboxPayerLost,
} from "@/lib/sandboxes/sandbox-payer";
import { requestSandboxWake } from "@/lib/sandboxes/sandbox-wake-request";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ADD_CREDIT_ON_WEBSITE,
  currentBuyingOffer,
  shownShortfallMc,
  type BuyingOffer,
} from "@/lib/buying/buying-offer";
import { formatCreditsRequired } from "@/lib/sandboxes/sandbox-pricing";
import {
  TEAM_NO_LONGER_PAYS,
  sandboxCreditShortLine,
  teamPossessive,
  type SandboxConfigurationCopy,
  COULDNT_CHECK_CREDITS,
  teamPaysForIt,
} from "@/lib/sandboxes/sandbox-strings";

/** How often the sandbox list is re-read while a wake is under way. */
const WAKE_POLL_INTERVAL_MS = 2_000;
/**
 * The minimum wait, also used for a server that predates row wake budgets.
 */
export const WAKE_TIMEOUT_MS = 120_000;

/**
 * authn's copy of a sandbox's state follows the server's own row by about a
 * second, and after a wake nothing else reads the host lists again for up to
 * a minute. They are read again after each of these pauses, and then at the
 * directory's shared pace, until the directory has the sandbox awake and
 * reachable: its computer can connect well after the sandbox is awake.
 */
const HOST_LIST_CATCH_UP_PAUSES_MS = [500, 1_000, 2_000, 4_000];

/** The newest catch-up per account and host; it ends the one before it. */
const hostListCatchUps = new Map<string, object>();

/**
 * One wake per host at a time, across every caller: two tabs opened together
 * on one suspended sandbox, or a pick followed by the tab it opens, must not
 * resume it twice. A host leaves the map once its wake has answered, so a
 * retry reads the list afresh instead of being handed an earlier failure;
 * `requestSandboxWake` still keeps it from sending a second verb into a
 * request that is pending. A person's wake never joins an automatic tile
 * open's, which did not ask to wait for capacity.
 *
 * A flight runs under its starter's guards: the sign-in, the press's own
 * lifetime, a picker's offered terms. When one of those ends the flight, it
 * ends only the starter's wake: a joiner whose own guard holds wakes for
 * itself.
 *
 * Keyed by the account as well as the host: a wake started under another
 * account is fenced (see `readSandboxFacts`), so a caller signed in as someone
 * else never joins it and is never handed its outcome.
 */
const wakesInFlight = new Map<
  string,
  {
    readonly answer: Promise<SandboxWakeOutcome>;
    readonly current: () => boolean;
    readonly automaticTileOpen: boolean;
  }
>();

function wakeKey(startedBy: string | null, hostId: string): string {
  return JSON.stringify([startedBy, hostId]);
}

/**
 * A wake's outcome for one caller, and whether that caller reports it. A wake
 * is reported once: by its starter, never by a caller that joined it, and not
 * by an automatic wake a person's wake took the place of. `null`: a replaced
 * wake that ended in an error.
 */
type SandboxWakeRun =
  | {
      readonly reports: true;
      readonly outcome: SandboxWakeOutcome;
      /** The row it read before its verb; `null` when it read none. */
      readonly row: SandboxSummary | null;
    }
  | { readonly reports: false; readonly outcome: SandboxWakeOutcome | null };

/**
 * One read of the sandbox list: `unread` when the read failed, which says
 * nothing about the sandbox, else the host's row (`null` when the list
 * answered without it, which means it is gone).
 */
type SandboxFactsRead =
  | { readonly kind: "unread" }
  | {
      readonly kind: "listed";
      readonly facts: SandboxSummary | null;
      readonly wakeBudgetMs: number;
    };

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

/**
 * One list read for the wake, fenced on both sides. The account is checked
 * before the read, so a read is never sent under another account's bearer.
 * It is checked again after, because a switch can land while the read is in
 * flight.
 */
async function readSandboxFacts(
  auth: AuthService,
  hostId: string,
  current: () => boolean,
): Promise<SandboxFactsRead> {
  assertStillSignedIn(current);
  const result = await auth.listSandboxes("sandbox-wake:mutation");
  assertStillSignedIn(current);
  if (result.kind !== "ok") return { kind: "unread" };
  const row = result.response.sandboxes.find((s) => s.hostId === hostId);
  return {
    kind: "listed",
    wakeBudgetMs: wakeBudgetMs(row),
    facts: row ?? null,
  };
}

/**
 * The same read through the list's query, so every view of the sandbox gets
 * the row too. `undefined`: the read failed.
 */
export async function readListedRow(
  auth: Pick<AuthService, "listSandboxes">,
  hostId: string,
  origin: Pick<WakeOrigin, "client" | "userId" | "current">,
): Promise<SandboxSummary | null | undefined> {
  assertStillSignedIn(origin.current);
  const options = sandboxListQueryOptions(
    auth,
    origin.userId,
    true,
    "sandbox-wake:mutation",
  );
  noteListJoin(origin.client, options.queryKey, "sandbox-wake:mutation");
  const answer = await fetchSandboxListObservation(origin.client, {
    ...options,
    retry: false,
  }).catch(() => undefined);
  assertStillSignedIn(origin.current);
  if (answer === undefined || answer === null) return undefined;
  return answer.sandboxes.find((item) => item.hostId === hostId) ?? null;
}

/** A picker's own refusal: the row no longer matches the offer it showed. */
const WAKE_TERMS_CHANGED: SandboxWakeOutcome = {
  kind: "failed",
  detail: "the selected sandbox's wake terms changed",
};

/** What a wake's list reads showed, for its report at its end. */
interface WakeListObservation {
  /** The first read's row: who pays for the sandbox the verb was sent for. */
  row: SandboxSummary | null;
  /**
   * Resolves to whether the latest list read answered with a capacity wait;
   * a failed or rejected read resolves to `false`.
   */
  lastRead: Promise<boolean>;
}

function rowListsCapacityWait(row: SandboxSummary | null | undefined): boolean {
  return row !== undefined && row !== null && sandboxCapacityWait(row) !== null;
}

async function wakeSandboxHost(
  auth: AuthService,
  hostId: string,
  origin: WakeOrigin & { readonly gesture: SandboxVerbGesture | null },
  observed: WakeListObservation,
): Promise<SandboxWakeOutcome> {
  const first = await readSandboxFacts(auth, hostId, origin.current);
  // The directory already said this host is a sandbox, so a failed first
  // read is a failure to retry, never "it no longer exists".
  if (first.kind === "unread") {
    return { kind: "failed", detail: "the sandbox list could not be read" };
  }
  if (first.facts === null) {
    return { kind: "not-wakeable", state: null };
  }
  observed.row = first.facts;
  observed.lastRead = Promise.resolve(rowListsCapacityWait(first.facts));
  if (origin.acceptsPick?.(first.facts) === false) return WAKE_TERMS_CHANGED;
  const initial = first.facts;
  const supportsCapacityWait =
    !origin.automaticTileOpen &&
    initial.capacityWaitSupported === true &&
    auth.supportsCapacityWait();
  const readListRow = async (): Promise<SandboxSummary | null | undefined> => {
    if (supportsCapacityWait) return readListedRow(auth, hostId, origin);
    const read = await readSandboxFacts(auth, hostId, origin.current);
    return read.kind === "unread" ? undefined : read.facts;
  };
  const controller = new AbortController();
  const unsubscribe = useAuthStore.subscribe(() => {
    if (!origin.current()) controller.abort();
  });
  return ensureSandboxAwake({
    supportsCapacityWait,
    onCapacityWait: (sandboxId, operationId) => {
      if (!origin.current()) return;
      // The initial offer check reads directly. A joined queue needs to
      // reach the UI even before the next poll.
      if (
        sandboxCapacityWait(initial)?.operationId === operationId &&
        initial.id === sandboxId
      ) {
        void invalidateListAfterMutation(origin.client, {
          queryKey: sandboxQueryKeys.list(auth, origin.userId),
          exact: true,
        });
      }
    },
    initial,
    onAnsweredAwake: async (row) => {
      assertStillSignedIn(origin.current);
      await recordSandboxRowAnswer(
        origin.client,
        sandboxQueryKeys.list(auth, origin.userId),
        row,
        origin.current,
      );
      assertStillSignedIn(origin.current);
    },
    wake: (_sandboxId, verb, timeoutMs, waitForCapacity) => {
      assertStillSignedIn(origin.current);
      return requestSandboxWake({
        auth,
        row: initial,
        verb,
        gesture: origin.gesture,
        timeoutMs,
        waitForCapacity,
        answerOnceRecorded: false,
      });
    },
    readFacts: () => {
      const read = readListRow();
      observed.lastRead = read.then(rowListsCapacityWait, () => false);
      return read;
    },
    sleep,
    pollIntervalMs: WAKE_POLL_INTERVAL_MS,
    limit: wakeLimit(controller.signal, first.wakeBudgetMs),
  }).finally(unsubscribe);
}

/** How long a wake of this sandbox may take before it counts as failed. */
export function wakeBudgetMs(row: SandboxSummary | undefined): number {
  return Math.max(WAKE_TIMEOUT_MS, row?.wakeBudgetMs ?? 0);
}

function wakeLimit(signal: AbortSignal, timeoutMs: number): SandboxWakeLimit {
  return {
    kind: "budget",
    signal,
    timeoutMs,
    now: () => Date.now(),
    startBudget,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Subscribed for the mutation's life, so the cache can collect it after. */
function mutateObserved<T>(observer: QueryMutationObserver<T>): Promise<T> {
  const unsubscribe = observer.subscribe(() => undefined);
  return observer.mutate().finally(unsubscribe);
}

function startBudget(ms: number): SandboxWakeBudget {
  let stop = (): void => undefined;
  const elapsed = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    stop = () => clearTimeout(timer);
  });
  return { elapsed, cancel: () => stop() };
}

interface WakeOrigin {
  readonly automaticTileOpen: boolean;
  readonly client: QueryClient;
  readonly userId: string | null;
  readonly current: () => boolean;
  readonly acceptsPick: ((summary: SandboxSummary) => boolean) | null;
}

/** One caller's wake of a host, joined or started. */
interface SharedWakeCall {
  readonly auth: AuthService;
  readonly hostId: string;
  readonly gesture: SandboxVerbGesture | null;
  readonly origin: WakeOrigin;
  /**
   * This run follows a joined pick's terms refusal, which was already
   * reported, so the same refusal here is not reported again.
   */
  readonly afterTermsRefusal: boolean;
}

async function runSharedWake(call: SharedWakeCall): Promise<SandboxWakeRun> {
  const { auth, hostId, gesture, origin, afterTermsRefusal } = call;
  const { current, userId } = origin;
  assertStillSignedIn(current);
  const key = wakeKey(userId, hostId);
  const running = wakesInFlight.get(key);
  if (
    running?.current() &&
    (origin.automaticTileOpen || !running.automaticTileOpen)
  ) {
    const joined = await joinWake(running, current);
    if (joined.kind === "joined") return joined.run;
    return runSharedWake({
      ...call,
      afterTermsRefusal: call.afterTermsRefusal || joined.afterTermsRefusal,
    });
  }
  const observed: WakeListObservation = {
    row: null,
    lastRead: Promise.resolve(false),
  };
  const answer = wakeSandboxHost(
    auth,
    hostId,
    { ...origin, gesture },
    observed,
  );
  const flight = {
    answer,
    current,
    automaticTileOpen: origin.automaticTileOpen,
  };
  wakesInFlight.set(key, flight);
  // Only a person's wake takes an automatic wake's place; it reports for the
  // sandbox, and the wake it replaced stays silent.
  const place = { replaced: false };
  const leave = (): void => {
    if (wakesInFlight.get(key) === flight) wakesInFlight.delete(key);
    else place.replaced = true;
  };
  void answer.then(leave, leave);
  let outcome: SandboxWakeOutcome;
  try {
    outcome = await answer;
  } catch (error) {
    if (place.replaced) return { outcome: null, reports: false };
    throw error;
  }
  // An automatic wake that ended beside a listed capacity wait says nothing:
  // the wait's own line says where the sandbox stands.
  const silent =
    place.replaced ||
    (afterTermsRefusal && outcome === WAKE_TERMS_CHANGED) ||
    (origin.automaticTileOpen &&
      outcome.kind !== "awake" &&
      (await waitListedAtEnd(observed)));
  return silent
    ? { outcome, reports: false }
    : { outcome, reports: true, row: observed.row };
}

/**
 * Whether the list showed a capacity wait when the wake ended. A read still
 * out then decides by its answer; one that rejects or has not answered within
 * {@link SANDBOX_LIST_READ_LIMIT_MS} counts as failed.
 */
function waitListedAtEnd(observed: WakeListObservation): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, SANDBOX_LIST_READ_LIMIT_MS);
    void observed.lastRead.then((listed) => {
      clearTimeout(timer);
      resolve(listed);
    });
  });
}

/**
 * A joiner reports nothing: the starter reports the wake's result, or the
 * error it ended in, once. A joiner whose own guard holds wakes for itself
 * when the flight ended for the starter's own reason: the starter's guard
 * ended, or a pick's terms refused it.
 */
async function joinWake(
  running: {
    readonly answer: Promise<SandboxWakeOutcome>;
    readonly current: () => boolean;
  },
  current: () => boolean,
): Promise<
  | { readonly kind: "joined"; readonly run: SandboxWakeRun }
  | { readonly kind: "rerun"; readonly afterTermsRefusal: boolean }
> {
  let outcome: SandboxWakeOutcome;
  try {
    outcome = await running.answer;
  } catch {
    if (current() && !running.current())
      return { kind: "rerun", afterTermsRefusal: false };
    return { kind: "joined", run: { outcome: null, reports: false } };
  }
  if (current() && !running.current())
    return { kind: "rerun", afterTermsRefusal: false };
  if (current() && outcome === WAKE_TERMS_CHANGED)
    return { kind: "rerun", afterTermsRefusal: true };
  return { kind: "joined", run: { outcome, reports: false } };
}

function toastWarning(title: string, description: string | null): void {
  if (description === null) toast.warning(title);
  else toast.warning(title, { description });
}

/**
 * What a frozen sandbox's toast says under its title. A team sandbox's wake is
 * on the team's bundle, not the viewer's credits, so the personal "your
 * credits ran out" would misdirect. Whose sandbox it is not known, the title
 * says it alone.
 */
function frozenDescription(
  message: string,
  configuration: SandboxConfigurationCopy | null,
  offer: BuyingOffer,
): string | null {
  if (configuration === null) return null;
  return configuration.kind === "team"
    ? teamFrozenCause(configuration)
    : toastRemedy(message, offer);
}

/** `null`: nothing is said as the person's own credits. */
function toastWakeOutcome(
  outcome: SandboxWakeOutcome,
  configuration: SandboxConfigurationCopy | null,
): void {
  const offer = currentBuyingOffer();
  switch (outcome.kind) {
    case "awake":
    case "stopped":
      return;
    case "refused":
      toastWarning(
        SANDBOX_OUT_OF_CREDITS,
        frozenDescription(outcome.message, configuration, offer),
      );
      return;
    case "credit-gate": {
      if (outcome.message !== undefined) {
        toast.warning("This sandbox can't be woken", {
          description: outcome.message,
        });
        return;
      }
      if (outcome.unverified === true) {
        toast.warning("This sandbox can't be woken", {
          description: COULDNT_CHECK_CREDITS,
        });
        return;
      }
      toastWarning(
        NOT_ENOUGH_CREDITS_TO_WAKE,
        creditGateDescription(outcome, configuration, offer),
      );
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
      const message = sandboxWakeRefusalMessage(
        outcome.failureCode,
        outcome.filesStillSaving === true,
      );
      if (message === null) toastWakeFailed();
      else toast.error(message);
      return;
    }
  }
}

function teamFrozenCause(
  credits: Extract<SandboxConfigurationCopy, { readonly kind: "team" }>,
): string {
  return credits.paysForOwn
    ? `${teamPaysForIt(credits.teamName)}.`
    : `${teamPossessive(credits.teamName)} bundle is out.`;
}

/** The wake was refused over what pays for it. */
function wakeNeedsPayer(outcome: SandboxWakeOutcome): boolean {
  return outcome.kind === "refused" || outcome.kind === "credit-gate";
}

const NOT_ENOUGH_CREDITS_TO_WAKE = "Not enough credits to wake this sandbox";

/**
 * While ownership is unknown, nothing is told as the person's own. A refusal
 * that named a team pot says which, as a row does. The person's own balance,
 * or an older server's silence, keeps the add-credits line, except where a team
 * pays for the person's own sandbox: topping up their own credits wakes nothing.
 */
function creditGateDescription(
  outcome: Extract<SandboxWakeOutcome, { readonly kind: "credit-gate" }>,
  configuration: SandboxConfigurationCopy | null,
  offer: BuyingOffer,
): string | null {
  if (configuration === null) return null;
  const creditSource = outcome.creditSource ?? null;
  if (
    creditSource === null &&
    configuration.kind === "team" &&
    configuration.paysForOwn
  )
    return null;
  if (creditSource === null || creditSource === "personal") {
    return toastRemedy(addCreditsLine(outcome.shortfallMc), offer);
  }
  return sandboxCreditShortLine(
    configuration,
    creditSource,
    shownShortfallMc(outcome.shortfallMc, offer),
    { waking: true, context: "sentence" },
  );
}

/**
 * Under a toast's title, which gives the cause: `remedy`, which tells the
 * person to buy, as far as `offer` lets this app say it.
 */
function toastRemedy(remedy: string, offer: BuyingOffer): string | null {
  if (offer === "link") return remedy;
  return offer === "words" ? ADD_CREDIT_ON_WEBSITE : null;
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

function invalidateRegisteredHosts(client: QueryClient): void {
  void invalidateListAfterMutation(client, {
    queryKey: authQueryKeys.registeredHostsAll(),
  });
}

/** Both lists a tile and a host picker read a sandbox host's state from. */
async function refreshHostLists(
  client: QueryClient,
  directory: HostDirectoryService,
): Promise<void> {
  const read = directory.refresh();
  invalidateRegisteredHosts(client);
  await read;
}

/**
 * Judged by the entry: a refresh can join a read sent before the wake landed.
 * A computer first made by this wake is missing until a later read has it.
 */
function hostListsCaughtUp(
  directory: HostDirectoryService,
  hostId: string,
): boolean {
  const entry = directory.findById(hostId);
  if (entry === null) return false;
  if (!isRemoteHostDirectoryEntry(entry) || entry.sandbox === null) return true;
  return (
    entry.sandbox.state === "awake" && dialableHostEndpoint(entry) !== null
  );
}

/**
 * Reads the host lists until they show the sandbox that just woke, under a
 * mutation key of its own: while it is pending the sandbox's own row is newer
 * than authn's copy, and a tile goes by it.
 */
function catchUpHostLists(input: {
  readonly client: QueryClient;
  readonly binding: SandboxWakeBinding;
  readonly hostId: string;
  readonly userId: string | null;
  readonly current: () => boolean;
}): void {
  const { client, hostId, userId, current } = input;
  const { auth, directory } = input.binding;
  const key = wakeKey(userId, hostId);
  const owner = {};
  hostListCatchUps.set(key, owner);
  const until = Date.now() + WAKE_TIMEOUT_MS;
  let seenAwake = false;
  const ended = (): boolean => {
    if (hostListCatchUps.get(key) !== owner || !current()) return true;
    const row = client
      .getQueryData<SandboxListResponse | null>(
        sandboxQueryKeys.list(auth, userId),
      )
      ?.sandboxes.find((item) => item.hostId === hostId);
    seenAwake ||= row?.state === "awake";
    return seenAwake && row?.state !== "awake";
  };
  const observer = new QueryMutationObserver<void>(client, {
    mutationKey: sandboxMutationKeys.wakeCatchUp(hostId),
    mutationFn: async () => {
      for (const pauseMs of HOST_LIST_CATCH_UP_PAUSES_MS) {
        void refreshHostLists(client, directory);
        await sleep(pauseMs);
        if (ended() || hostListsCaughtUp(directory, hostId)) return;
      }
      let seenListedUp = false;
      while (Date.now() < until && !ended()) {
        if (hostListsCaughtUp(directory, hostId)) break;
        // Nothing here reads its row, so only the directory says it rests. A
        // listing from before the wake says so too, while its reads fail.
        const listed = listedHostState(directory, hostId);
        if (seenListedUp && isSandboxAsleep(listed)) break;
        seenListedUp ||= listed !== null && !isSandboxAsleep(listed);
        refreshDirectoryPaced(directory, Date.now());
        await sleep(DIRECTORY_REFRESH_PACE_MS);
      }
      // Once, not with each read: it also cancels a sandbox list read under
      // way, which a start of another sandbox waits for.
      invalidateRegisteredHosts(client);
    },
    onSettled: () => {
      if (hostListCatchUps.get(key) === owner) hostListCatchUps.delete(key);
    },
  });
  void mutateObserved(observer).catch(() => undefined);
}

/** The pressed wake being followed, per account and host. */
const followedPresses = new Map<
  string,
  {
    readonly operationId: string | undefined;
    readonly lastTransitionAt: number;
    readonly stop: () => void;
  }
>();

/**
 * Follows the wake a press started, from the row that answered it: a Resume
 * or Start button, or an open of Automations. Nothing else reads the lists
 * again for up to a minute. A row still on its way is followed until it
 * lands; an `awake` one has landed, so only the host lists have to catch up.
 *
 * It only reads: from a row on its way a wake sends no request, and a sandbox
 * back at rest ends it. It says nothing, whatever the outcome. A tab opened or
 * a message sent meanwhile runs a wake of its own, which reports as ever. A
 * later press, a wake of another operation, takes its place.
 *
 * Returns whether it is reading the host lists already.
 */
export function followPressedWake(input: {
  readonly client: QueryClient;
  readonly binding: SandboxWakeBinding;
  readonly row: SandboxSummary;
}): boolean {
  const { client, binding, row } = input;
  const { auth, directory } = binding;
  const { hostId, state, wakeOperationId: operationId } = row;
  const onItsWay =
    state === "resuming" || state === "starting" || state === "creating";
  if (row.frozen || (!onItsWay && state !== "awake")) return false;
  const chosen = auth.chosenSignIn();
  const { userId } = chosen;
  const current = (): boolean => auth.signInCurrent(chosen);
  const key = wakeKey(userId, hostId);
  const running = followedPresses.get(key);
  // An answer held back can be older than the wake followed since.
  if (running !== undefined && row.lastTransitionAt < running.lastTransitionAt)
    return false;
  if (state === "awake") {
    running?.stop();
    followedPresses.delete(key);
    catchUpHostLists({ client, binding, hostId, userId, current });
    return true;
  }
  if (running !== undefined && running.operationId === operationId)
    return false;
  running?.stop();
  const controller = new AbortController();
  const press = {
    operationId,
    lastTransitionAt: row.lastTransitionAt,
    stop: () => controller.abort(),
  };
  followedPresses.set(key, press);
  const unsubscribeAccount = useAuthStore.subscribe(() => {
    if (!current()) controller.abort();
  });
  const observer = new QueryMutationObserver<SandboxWakeOutcome>(client, {
    mutationKey: sandboxMutationKeys.wake(hostId),
    mutationFn: () =>
      ensureSandboxAwake({
        initial: row,
        supportsCapacityWait: auth.supportsCapacityWait(),
        wake: () =>
          Promise.reject(new Error("A followed wake sends no request.")),
        readFacts: () =>
          readListedRow(auth, hostId, { client, userId, current }),
        sleep,
        pollIntervalMs: WAKE_POLL_INTERVAL_MS,
        limit: wakeLimit(controller.signal, wakeBudgetMs(row)),
      }),
    onSuccess: (outcome) => {
      if (controller.signal.aborted || !current()) return;
      if (outcome.kind === "awake")
        catchUpHostLists({ client, binding, hostId, userId, current });
      else void refreshHostLists(client, directory);
    },
    onSettled: () => {
      unsubscribeAccount();
      if (followedPresses.get(key) === press) followedPresses.delete(key);
    },
  });
  void mutateObserved(observer).catch(() => undefined);
  return false;
}

/** What a wake reads from the host runtime binding. */
interface SandboxWakeBinding {
  readonly automaticTileOpen?: true;
  readonly auth: AuthService;
  readonly directory: HostDirectoryService;
}

/** Capture the offer before the mutation starts. Its normal list read supplies the fresh price. */
function pickerWakeCheck(
  pick: HostScopeOption,
  binding: SandboxWakeBinding,
  client: QueryClient,
  userId: string | null,
): (row: SandboxSummary) => boolean {
  const offeredTerms = hostChoiceWakeTermsKey(pick);
  const sandboxId = pick.sandbox?.summary?.id;
  return (row) => {
    // A pick made before the sandbox list answered names no sandbox to compare.
    if (sandboxId !== undefined && row.id !== sandboxId) return false;
    // These outcomes send no verb. Preserve the frozen refusal and an already-awake success.
    if (row.frozen || !isSandboxAsleep(row.state)) return true;
    const registry = client.getQueryData<HostListResponse | null>(
      authQueryKeys.registeredHosts(binding.auth, userId),
    );
    const item =
      registry?.hosts.find((host) => host.hostId === pick.hostId) ?? null;
    const entry = binding.directory.findById(pick.hostId);
    const currentTerms = hostChoiceWakeTermsKey({
      ...pick,
      item,
      entry,
      sandbox: {
        state: row.state,
        registryState: knownSandboxFacts(entry, item)?.state ?? null,
        frozen: row.frozen,
        summary: row,
        // The summary identifies a team's creator but carries no owner principal.
        teamOwned: row.createdBy !== null,
        ownerKind: row.createdBy === null ? "unknown" : "team",
      },
    });
    return offeredTerms !== null && currentTerms === offeredTerms;
  };
}

/**
 * Starts a sandbox wake for a tab open or Send. Picker wakes share this
 * mutation path after capturing their offer. Runs under `sandboxMutationKeys.wake(hostId)`,
 * so a tile on that host shows "Resuming" while it runs, joins a wake already
 * in flight for the host rather than resuming it twice, and reports the
 * outcome once, from the call that started it. On any answer the directory
 * and the host list are refreshed, after a wake until they show it, so a
 * woken host dials the moment it is listed `awake`. The wake's payer is said
 * in the picker.
 *
 * Imperative (a `MutationObserver` per call) because a picker learns the host
 * at pick time, while a hook's mutation key is fixed when it mounts. The
 * outcome resolves for a caller that waits on it (the composer's send), and
 * is `null` when no wake was sent (signed out, or a build without the control
 * plane).
 *
 * `gesture` is what the wake is recorded as (Open terminal, Send, Open
 * files); a wake that joins one in flight keeps the first one's.
 */
export function startSandboxWake(
  client: QueryClient,
  binding: SandboxWakeBinding | null,
  hostId: string,
  gesture: SandboxVerbGesture | null,
): Promise<SandboxWakeOutcome | null> {
  return startSandboxWakeWithNotice({
    client,
    binding,
    hostId,
    gesture,
    pickedHost: null,
    report: (show) => show(),
    onOriginSignIn: null,
  });
}

function startSandboxWakeWithNotice(input: {
  readonly client: QueryClient;
  readonly binding: SandboxWakeBinding | null;
  readonly hostId: string;
  readonly gesture: SandboxVerbGesture | null;
  readonly pickedHost: HostScopeOption | null;
  readonly report: (show: () => void) => void;
  readonly onOriginSignIn: (() => boolean) | null;
}): Promise<SandboxWakeOutcome | null> {
  const { client, binding, hostId, gesture, report, onOriginSignIn } = input;
  // Signed out there is no sandbox row to wake, and nothing a retry fixes.
  if (binding === null || onOriginSignIn?.() === false)
    return Promise.resolve(null);
  const { directory } = binding;
  const entry = directory.findById(hostId);
  const remote =
    entry !== null && isRemoteHostDirectoryEntry(entry) ? entry : null;
  // A row with no owner (an authn before `owner`) or no row says nothing about whose it is.
  let payerOf: (row: SandboxSummary | null) => SandboxWakePayer = () =>
    NO_KNOWN_PAYER;
  if (remote !== null && remote.sandbox !== null) {
    const { ownerTeamName } = remote.sandbox;
    if (ownerTeamName !== null) {
      payerOf = () => ({
        credits: { kind: "team", teamName: ownerTeamName },
        lost: false,
      });
    } else if (remote.owner?.kind === "user") {
      payerOf = personalSandboxPayer;
    }
  }
  return runSandboxWake({
    client,
    binding,
    hostId,
    payerOf,
    gesture,
    pickedHost: input.pickedHost,
    report,
    onOriginSignIn,
  });
}

/** Whose credits a wake draws on, and whether the team that paid no longer does. */
interface SandboxWakePayer {
  readonly credits: SandboxConfigurationCopy | null;
  readonly lost: boolean;
}

const NO_KNOWN_PAYER: SandboxWakePayer = { credits: null, lost: false };

/** For a person's own sandbox only its row says, so no row names nobody. */
function personalSandboxPayer(row: SandboxSummary | null): SandboxWakePayer {
  if (row === null) return NO_KNOWN_PAYER;
  const { shareableTeams, status } = useAuthStore.getState();
  return {
    credits: creditsOfAccount(sandboxPayerAccount(row), shareableTeams),
    lost: sandboxPayerLost(row, status, shareableTeams),
  };
}

function runSandboxWake(input: {
  readonly client: QueryClient;
  readonly binding: SandboxWakeBinding;
  readonly hostId: string;
  readonly payerOf: (row: SandboxSummary | null) => SandboxWakePayer;
  readonly gesture: SandboxVerbGesture | null;
  readonly pickedHost: HostScopeOption | null;
  readonly report: (show: () => void) => void;
  readonly onOriginSignIn: (() => boolean) | null;
}): Promise<SandboxWakeOutcome | null> {
  const { client, binding, hostId, gesture, report } = input;
  const { auth, directory } = binding;
  // The sign-in this wake runs for. A wake that ends under another sign-in
  // stops polling (see `readSandboxFacts`), and reports and refreshes nothing:
  // its outcome, a credit shortfall included, is the first sign-in's. The next
  // wake under the right sign-in starts fresh.
  const chosen = auth.chosenSignIn();
  const startedBy = chosen.userId;
  const current = (): boolean =>
    auth.signInCurrent(chosen) && input.onOriginSignIn?.() !== false;
  const origin: WakeOrigin = {
    automaticTileOpen: binding.automaticTileOpen === true,
    client,
    userId: startedBy,
    current,
    acceptsPick:
      input.pickedHost === null
        ? null
        : pickerWakeCheck(input.pickedHost, binding, client, startedBy),
  };
  const observer = new QueryMutationObserver<SandboxWakeRun>(client, {
    mutationKey: sandboxMutationKeys.wake(hostId),
    mutationFn: () =>
      runSharedWake({
        auth,
        hostId,
        gesture,
        origin,
        afterTermsRefusal: false,
      }),
    onSuccess: (run) => {
      if (!run.reports || !current()) return;
      if (run.outcome.kind === "awake") {
        catchUpHostLists({
          client,
          binding,
          hostId,
          userId: startedBy,
          current,
        });
        return;
      }
      void refreshHostLists(client, directory);
      const payer = input.payerOf(run.row);
      report(() => {
        if (payer.lost && wakeNeedsPayer(run.outcome))
          toast.warning(TEAM_NO_LONGER_PAYS);
        else toastWakeOutcome(run.outcome, payer.credits);
      });
    },
    onError: () => {
      if (!current()) return;
      report(toastWakeFailed);
    },
  });
  // A rejection is already reported by `onError`.
  return mutateObserved(observer).then(
    (run) => (current() ? run.outcome : null),
    () => null,
  );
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
): void {
  void wakeSandboxOnPickWithOutcome(host, gesture);
}

/** For pickers that must wait for the named sandbox before reading its workspaces. */
export function wakeSandboxOnPickWithOutcome(
  host: HostScopeOption,
  gesture: SandboxVerbGesture | null,
): Promise<SandboxWakeOutcome | null> {
  if (!isSleepingSandboxPick(host)) return Promise.resolve(null);
  return startSandboxWakeWithNotice({
    client: queryClient,
    binding: getHostBindingSnapshot(),
    hostId: host.hostId,
    gesture,
    pickedHost: host,
    report: (show) => show(),
    onOriginSignIn: null,
  });
}

/**
 * For a picker whose next step runs on the host itself: wakes it, or joins the
 * wake under way, and waits until this app can dial it, for as long as a wake
 * may take. `false` when it did not wake or cannot be dialled, which has been
 * said, or when `signal` ended the wait.
 */
export async function wakeSandboxOnPickAndReach(
  host: HostScopeOption,
  signal: AbortSignal,
): Promise<boolean> {
  const { hostId } = host;
  const binding = getHostBindingSnapshot();
  if (binding === null) {
    toastWakeFailed();
    return false;
  }
  const listKey = sandboxQueryKeys.list(
    binding.auth,
    binding.auth.chosenSignIn().userId,
  );
  const stateBefore = listedHostState(binding.directory, hostId);
  const listBoundary = sandboxListReadBoundary();
  // Either list may say the sandbox failed or is gone, so it gets no route. A
  // list that said so before the wake may not have caught up with it.
  const ended = (): boolean => {
    const state = listedHostState(binding.directory, hostId);
    return (
      (hasEnded(state) && state !== stateBefore) ||
      hasEnded(rowStateReadSince(listKey, hostId, listBoundary))
    );
  };
  // A host that fell asleep again is not woken at a price nobody was shown.
  const outcome = await startSandboxWakeWithNotice({
    client: queryClient,
    binding,
    hostId,
    gesture: null,
    pickedHost: host,
    report: (show) => show(),
    onOriginSignIn: null,
  });
  if (outcome?.kind !== "awake" || signal.aborted) return false;
  return new Promise((resolve) => {
    const finish = (reached: boolean): void => {
      clearTimeout(limit);
      stopRows();
      stopList();
      signal.removeEventListener("abort", cancel);
      resolve(reached);
    };
    const cancel = (): void => finish(false);
    const fail = (): void => {
      finish(false);
      toastWakeFailed();
    };
    const check = (): void => {
      if (ended()) fail();
      else if (hostListsCaughtUp(binding.directory, hostId)) finish(true);
    };
    const limit = setTimeout(
      fail,
      wakeBudgetMs(host.sandbox?.summary ?? undefined),
    );
    const stopRows = subscribeAnyHostRowChanged(check);
    const stopList = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        matchQuery({ queryKey: listKey }, event.query)
      )
        check();
    });
    signal.addEventListener("abort", cancel);
    check();
  });
}

function listedHostState(
  directory: HostDirectoryService,
  hostId: string,
): HostSandboxState | null {
  const entry = directory.findById(hostId);
  return entry !== null && isRemoteHostDirectoryEntry(entry)
    ? (entry.sandbox?.state ?? null)
    : null;
}

/** The sandbox list's state for this host, from a read sent after `boundary`. */
function rowStateReadSince(
  listKey: QueryKey,
  hostId: string,
  boundary: number,
): HostSandboxState | null {
  const list = queryClient.getQueryData<SandboxListResponse | null>(listKey);
  if (!list || (sandboxListReadSequence(list) ?? 0) <= boundary) return null;
  return list.sandboxes.find((row) => row.hostId === hostId)?.state ?? null;
}

function hasEnded(state: HostSandboxState | null): boolean {
  return state === "failed" || state === "destroying" || state === "destroyed";
}

/** The pool start owns the notice while its readiness deadline is running. */
export function wakeSandboxOnPickWithNotice(
  entry: HostDirectoryEntry,
  sandbox: SandboxSummary,
  report: (show: () => void) => void,
  onOriginSignIn: () => boolean,
): Promise<SandboxWakeOutcome | null> | null {
  if (!onOriginSignIn() || !isRemoteHostDirectoryEntry(entry)) return null;
  const state = sandboxStateOfSnapshotAgainstEntry(
    entry.sandbox?.state ?? null,
    sandbox,
  );
  if (
    !isSandboxAsleep(state) ||
    isSandboxFrozenInEffect(state, entry.sandbox?.frozen ?? sandbox.frozen)
  )
    return null;
  return startSandboxWakeWithNotice({
    client: queryClient,
    binding: getHostBindingSnapshot(),
    hostId: entry.hostId,
    gesture: null,
    pickedHost: null,
    report,
    onOriginSignIn,
  });
}
