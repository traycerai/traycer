import {
  MutationObserver as QueryMutationObserver,
  type QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import {
  releaseSandboxAction,
  sameSandboxRest,
  type SandboxAction,
} from "@traycer-clients/shared/host-client/sandbox-action";
import {
  ensureSandboxAwake,
  sandboxCapacityWait,
  isSandboxAsleep,
  isSandboxFrozenInEffect,
  SANDBOX_OUT_OF_CREDITS,
  SANDBOX_WAKE_TIMEOUT_DETAIL,
  sandboxWakeCapacityRefusalMessage,
  type SandboxLifecycleVerbFetchResult,
  type SandboxWakeBudget,
  type SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import type {
  SandboxSummary,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { hostChoiceWakeTermsKey } from "@/components/settings/host-scope/host-choice-consequence";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import {
  sandboxStateOf,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import type { HostDirectoryService } from "@/lib/host";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys, sandboxMutationKeys } from "@/lib/query-keys";
import {
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  sandboxListReadSequence,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { requestSandboxWake } from "@/lib/sandboxes/sandbox-wake-request";
import { useAuthStore } from "@/stores/auth/auth-store";
import { formatCreditsRequired } from "@/lib/sandboxes/sandbox-pricing";
import {
  sandboxCreditShortLine,
  teamPossessive,
  type SandboxConfigurationCopy,
} from "@/lib/sandboxes/sandbox-strings";

/** How often the sandbox list is re-read while a wake is under way. */
const WAKE_POLL_INTERVAL_MS = 2_000;
/**
 * The minimum wait, also used for a server that predates row wake budgets.
 */
export const WAKE_TIMEOUT_MS = 120_000;

type WakeIdentityListener = (
  operationId: string | null,
  legacy: true | void,
) => boolean;

/**
 * One wake per host at a time, across every caller: two tabs opened together
 * on one suspended sandbox, or a pick followed by the tab it opens, must not
 * resume it twice. A host leaves the map when its wake's lifecycle request has
 * settled, not when the wake answered: a wake that timed out has its request
 * aborted, and until that abort lands a retry joins the timed-out wake rather
 * than sending a second verb into the first one's transition.
 *
 * Keyed by the account as well as the host: a wake started under another
 * account is fenced (see `readSandboxFacts`), so a caller signed in as someone
 * else never joins it and is never handed its outcome.
 */
const wakesInFlight = new Map<string, WakeFlight>();

interface WakeFlight {
  readonly answer: Promise<SandboxWakeOutcome>;
  readonly forHuman: (
    answer: SandboxWakeOutcome,
    origin: WakeOrigin,
  ) => SandboxWakeOutcome;
  readonly listen: (origin: WakeOrigin) => (() => boolean) | null;
  readonly observeFinite: (
    current: () => boolean,
  ) => Promise<SandboxWakeOutcome>;
  readonly current: () => boolean;
}

interface WakeProgress {
  initial: SandboxSummary | undefined;
  row: SandboxSummary | null | undefined;
  deadline: number;
}

function wakeKey(startedBy: string | null, hostId: string): string {
  return JSON.stringify([startedBy, hostId]);
}

/**
 * Keep a wake joinable while its request is pending, except after
 * cancellation or sign-out, when a new press gets a fresh observation.
 */
interface SandboxWakeAttempt {
  readonly outcome: Promise<SandboxWakeOutcome>;
  readonly settled: Promise<void>;
}

/**
 * A wake's outcome, and whether this call joined a wake another caller
 * started. Only the starter reports it, so a shared wake toasts once.
 */
interface SandboxWakeRun {
  readonly outcome: SandboxWakeOutcome;
  readonly joined: boolean;
}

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
  const result = await auth.listSandboxes();
  assertStillSignedIn(current);
  if (result.kind !== "ok") return { kind: "unread" };
  const row = result.response.sandboxes.find((s) => s.hostId === hostId);
  return {
    kind: "listed",
    wakeBudgetMs: Math.max(WAKE_TIMEOUT_MS, row?.wakeBudgetMs ?? 0),
    facts: row ?? null,
  };
}

function startWakeAttempt(
  auth: AuthService,
  hostId: string,
  origin: WakeOrigin & { readonly progress: WakeProgress },
  gesture: SandboxVerbGesture | null,
): SandboxWakeAttempt {
  let verbRequest: Promise<unknown> = Promise.resolve();
  const outcome = wakeSandboxHost(auth, hostId, {
    ...origin,
    gesture,
    onRequest: (request) => {
      verbRequest = request;
    },
  });
  const settled = outcome
    .then((answer) => (answer.kind === "stopped" ? undefined : verbRequest))
    .then(
      () => undefined,
      () => undefined,
    );
  return { outcome, settled };
}

async function wakeSandboxHost(
  auth: AuthService,
  hostId: string,
  origin: WakeOrigin & {
    readonly progress: WakeProgress;
    readonly gesture: SandboxVerbGesture | null;
    readonly onRequest: (
      request: Promise<SandboxLifecycleVerbFetchResult>,
    ) => void;
  },
): Promise<SandboxWakeOutcome> {
  // A repeated create or a direct terminal action can supply the exact
  // offered row. A later LIST may already belong to another operation.
  const first: SandboxFactsRead =
    origin.offered === undefined
      ? await readSandboxFacts(auth, hostId, origin.current)
      : {
          kind: "listed",
          facts: origin.offered,
          wakeBudgetMs: Math.max(
            WAKE_TIMEOUT_MS,
            origin.offered.wakeBudgetMs ?? 0,
          ),
        };
  // The directory already said this host is a sandbox, so a failed first
  // read is a failure to retry, never "it no longer exists".
  if (first.kind === "unread") {
    return { kind: "failed", detail: "the sandbox list could not be read" };
  }
  if (first.facts === null) {
    return { kind: "not-wakeable", state: null };
  }
  if (
    first.facts.hostId !== hostId ||
    !matchesTarget(origin.target, first.facts) ||
    (origin.target !== undefined &&
      !sameSandboxRest(origin.target, first.facts)) ||
    origin.acceptsPick?.(first.facts) === false
  ) {
    return {
      kind: "failed",
      detail: "the selected sandbox's wake terms changed",
    };
  }
  const initial = first.facts;
  const { progress } = origin;
  progress.initial = initial;
  progress.row = initial;
  origin.onInitial?.(initial);
  const supportsCapacityWait =
    origin.automatic !== true &&
    initial.capacityWaitSupported === true &&
    auth.supportsCapacityWait();
  const list = supportsCapacityWait
    ? sandboxListQueryOptions(auth, origin.userId, true)
    : null;
  const controller = new AbortController();
  const unsubscribe = useAuthStore.subscribe(() => {
    if (!origin.current()) controller.abort();
  });
  return ensureSandboxAwake({
    supportsCapacityWait,
    onWakeIdentity: origin.onWakeIdentity,
    onCapacityWait: (sandboxId, operationId) => {
      if (list === null || !origin.current()) return;
      // The initial offer check reads directly. A joined queue needs to
      // reach the UI even before the next poll.
      if (
        sandboxCapacityWait(initial)?.operationId === operationId &&
        initial.id === sandboxId
      ) {
        void origin.client.invalidateQueries({
          queryKey: list.queryKey,
          exact: true,
        });
      }
    },
    initial,
    wake: (_sandboxId, verb, timeoutMs, waitForCapacity) => {
      assertStillSignedIn(origin.current);
      const request = requestSandboxWake({
        auth,
        row: initial,
        verb,
        gesture: origin.gesture,
        timeoutMs,
        waitForCapacity,
      });
      origin.onRequest(request);
      return request;
    },
    readFacts: async (signal) => {
      if (list === null) {
        const read = await readSandboxFacts(auth, hostId, origin.current);
        if (signal.aborted || read.kind === "unread") return undefined;
        progress.row = read.facts;
        return read.facts;
      }
      assertStillSignedIn(origin.current);
      const boundary = sandboxListReadBoundary();
      const answer = await origin.client
        .fetchQuery({ ...list, staleTime: 0, retry: false })
        .catch(() => undefined);
      assertStillSignedIn(origin.current);
      if (
        signal.aborted ||
        answer === undefined ||
        answer === null ||
        (sandboxListReadSequence(answer) ?? 0) <= boundary
      )
        return undefined;
      progress.row =
        answer.sandboxes.find((row) => row.hostId === hostId) ?? null;
      return progress.row;
    },
    sleep,
    pollIntervalMs: WAKE_POLL_INTERVAL_MS,
    limit: {
      kind: "budget",
      signal: controller.signal,
      timeoutMs: first.wakeBudgetMs,
      now: () => Date.now(),
      startBudget: (ms) => {
        progress.deadline = Date.now() + ms;
        return startBudget(ms);
      },
    },
  }).finally(unsubscribe);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  readonly onInitial?: (row: SandboxSummary) => void;
  readonly automatic?: boolean;
  readonly offered?: SandboxSummary;
  readonly target?: SandboxSummary;
  readonly onWakeIdentity?: WakeIdentityListener;
  readonly client: QueryClient;
  readonly userId: string | null;
  readonly current: () => boolean;
  readonly acceptsPick: ((summary: SandboxSummary) => boolean) | null;
}

function matchesTarget(
  target: SandboxSummary | undefined,
  initial: SandboxSummary,
): boolean {
  return (
    target === undefined ||
    (target.id === initial.id &&
      target.hostId === initial.hostId &&
      target.environmentId === initial.environmentId &&
      (carriesWake(target) || sameSandboxRest(target, initial)))
  );
}

/** A resting row's last wake does not identify the new press. */
function carriesWake(row: SandboxSummary): boolean {
  return (
    row.state === "starting" ||
    row.state === "resuming" ||
    row.state === "awake"
  );
}

/** Every staged send sharing the flight must retain the same proof on reload. */
function wakeIdentityListeners(hostId: string, starter: WakeOrigin) {
  const automatic = starter.automatic === true;
  const progress: WakeProgress = {
    initial: undefined,
    row: undefined,
    deadline: Infinity,
  };
  const listeners = new Set<WakeIdentityListener>();
  // A person joining an automatic attempt has no proof yet. Persist that
  // distinction even when its first list read is still in flight.
  let identity: string | null | undefined = automatic ? null : undefined;
  let legacy = false;
  function record(operationId: string | null): boolean {
    identity = operationId;
    for (const listener of listeners) {
      if (!listener(operationId)) listeners.delete(listener);
    }
    return listeners.size > 0;
  }
  return {
    progress,
    record,
    initial: (row: SandboxSummary): void => {
      if (!automatic) return;
      legacy =
        row.capacityWaitSupported !== true && row.wakeOperationId === undefined;
      if (carriesWake(row) && row.wakeOperationId !== undefined)
        record(row.wakeOperationId);
    },
    forHuman: (
      answer: SandboxWakeOutcome,
      origin: WakeOrigin,
    ): SandboxWakeOutcome => {
      if (answer.kind !== "awake") return answer;
      const { initial, row } = progress;
      const target = origin.target ?? initial;
      const unconfirmed: SandboxWakeOutcome = {
        kind: "failed",
        detail: "the sandbox wake could not be confirmed",
      };
      // A finite observer can see an unrelated Awake after a conflict.
      // Only an original active offer or the attributed reply can bind a send.
      let action: SandboxAction | null = null;
      if (initial && target && (identity !== null || legacy)) {
        action = {
          sandboxId: target.id,
          hostId,
          environmentId: target.environmentId,
          operationId: carriesWake(target)
            ? target.wakeOperationId
            : (identity ?? undefined),
          current: () =>
            starter.current() &&
            origin.current() &&
            matchesTarget(target, initial),
          expired: () => Date.now() >= progress.deadline,
        };
      }
      if (!releaseSandboxAction(action, row)) return unconfirmed;
      if (
        legacy &&
        identity === null &&
        origin.onWakeIdentity?.(null, true) === false
      )
        return unconfirmed;
      return answer;
    },
    listen: (origin: WakeOrigin): (() => boolean) | null => {
      // Each caller may withdraw independently, even if its persistence
      // refused the operation after the others had accepted the press.
      const accept = (id: string | null): boolean => {
        const { target } = origin;
        if (!origin.current()) return false;
        if (progress.initial && !matchesTarget(target, progress.initial))
          return false;
        if (
          target &&
          carriesWake(target) &&
          id !== null &&
          target.wakeOperationId !== id
        )
          return false;
        return origin.onWakeIdentity?.(id) !== false;
      };
      if (identity !== undefined && !accept(identity)) return null;
      listeners.add(accept);
      return () => listeners.delete(accept);
    },
  };
}

async function forListener(
  detach: (() => boolean) | null,
  flight: WakeFlight,
  origin: WakeOrigin,
  joined: boolean,
): Promise<SandboxWakeRun> {
  if (detach === null) return { outcome: { kind: "stopped" }, joined };
  let attached: boolean;
  let outcome: SandboxWakeOutcome;
  try {
    outcome = await flight.answer;
  } finally {
    attached = detach();
  }
  if (!attached) return { outcome: { kind: "stopped" }, joined };
  return {
    outcome: origin.automatic ? outcome : flight.forHuman(outcome, origin),
    joined,
  };
}

/** A tile may stop watching without taking a person's renewable wait with it.
 * Detach expired observers even when the shared promise stays pending.
 */
function finiteObservers(
  answer: Promise<SandboxWakeOutcome>,
  progress: WakeProgress,
) {
  const observers = new Set<(outcome: SandboxWakeOutcome) => void>();
  let settled: SandboxWakeOutcome | undefined;
  function finish(outcome: SandboxWakeOutcome): void {
    settled = outcome;
    for (const observe of observers) observe(outcome);
  }
  void answer.then(finish, () => finish({ kind: "stopped" }));
  return (current: () => boolean): Promise<SandboxWakeOutcome> => {
    if (settled !== undefined) return Promise.resolve(settled);
    const ms = Math.max(WAKE_TIMEOUT_MS, progress.initial?.wakeBudgetMs ?? 0);
    const deadline = Date.now() + ms;
    return new Promise((resolve) => {
      const timeout: SandboxWakeOutcome = {
        kind: "failed",
        detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
      };
      const observe = (outcome: SandboxWakeOutcome): void => {
        observers.delete(observe);
        clearTimeout(timer);
        unsubscribe();
        resolve(Date.now() >= deadline ? timeout : outcome);
      };
      const timer = setTimeout(() => observe(timeout), ms);
      const unsubscribe = useAuthStore.subscribe(() => {
        if (!current()) observe({ kind: "stopped" });
      });
      observers.add(observe);
    });
  };
}

async function runSharedWake(
  auth: AuthService,
  hostId: string,
  gesture: SandboxVerbGesture | null,
  origin: WakeOrigin,
): Promise<SandboxWakeRun> {
  const { current, userId } = origin;
  assertStillSignedIn(current);
  const key = wakeKey(userId, hostId);
  const running = wakesInFlight.get(key);
  if (running?.current()) {
    if (origin.automatic)
      return { outcome: await running.observeFinite(current), joined: true };
    return forListener(running.listen(origin), running, origin, true);
  }
  const identity = wakeIdentityListeners(hostId, origin);
  const detach = identity.listen(origin);
  const attempt = startWakeAttempt(
    auth,
    hostId,
    {
      ...origin,
      progress: identity.progress,
      onInitial: identity.initial,
      onWakeIdentity: identity.record,
    },
    gesture,
  );
  const flight = {
    answer: attempt.outcome,
    current,
    listen: identity.listen,
    forHuman: identity.forHuman,
    observeFinite: finiteObservers(attempt.outcome, identity.progress),
  };
  wakesInFlight.set(key, flight);
  void attempt.settled.then(() => {
    if (wakesInFlight.get(key) === flight) {
      wakesInFlight.delete(key);
    }
  });
  return forListener(detach, flight, origin, false);
}

/** `null`: nothing is said as the person's own credits. */
function toastWakeOutcome(
  outcome: SandboxWakeOutcome,
  configuration: SandboxConfigurationCopy | null,
): void {
  switch (outcome.kind) {
    case "awake":
    case "stopped":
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
  readonly actionCurrent?: () => boolean;
  readonly automatic?: boolean;
  readonly onWakeIdentity?: WakeIdentityListener;
  readonly offered?: SandboxSummary;
  readonly target?: SandboxSummary;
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
    if (row.id !== sandboxId) return false;
    // These outcomes send no verb. Preserve the frozen refusal and an already-awake success.
    if (row.frozen || !isSandboxAsleep(row.state)) return true;
    const registry = client.getQueryData<HostListResponse | null>(
      authQueryKeys.registeredHosts(binding.auth, userId),
    );
    const item =
      registry?.hosts.find((host) => host.hostId === pick.hostId) ?? null;
    const entry = binding.directory.findById(pick.hostId);
    const directorySandbox =
      entry !== null && isRemoteHostDirectoryEntry(entry)
        ? entry.sandbox
        : null;
    const currentTerms = hostChoiceWakeTermsKey({
      ...pick,
      item,
      entry,
      sandbox: {
        state: row.state,
        frozen: item?.sandboxFrozen ?? directorySandbox?.frozen ?? false,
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
 * and the host list are refreshed, so a woken host dials the moment it is
 * listed `awake`. The wake's payer is said before it, where the action that
 * wakes it is offered (the consequences block's payer clause), so it asks
 * nothing here.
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

/** Automatic opens retain the bounded legacy wake, even on a capable peer. */
export function startFiniteSandboxWake(
  client: QueryClient,
  binding: SandboxWakeBinding | null,
  hostId: string,
  gesture: SandboxVerbGesture | null,
): Promise<SandboxWakeOutcome | null> {
  return startSandboxWake(
    client,
    binding === null
      ? null
      : {
          auth: binding.auth,
          directory: binding.directory,
          automatic: true,
        },
    hostId,
    gesture,
  );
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
    pickedHost: input.pickedHost,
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
  readonly pickedHost: HostScopeOption | null;
  readonly report: (show: () => void) => void;
  readonly onOriginSignIn: (() => boolean) | null;
}): Promise<SandboxWakeOutcome | null> {
  const { client, binding, hostId, configuration, gesture, report } = input;
  const { auth, directory } = binding;
  // The sign-in this wake runs for. A wake that ends under another sign-in
  // stops polling (see `readSandboxFacts`), and reports and refreshes nothing:
  // its outcome, a credit shortfall included, is the first sign-in's. The next
  // wake under the right sign-in starts fresh.
  const chosen = auth.chosenSignIn();
  const startedBy = chosen.userId;
  const current = (): boolean =>
    auth.signInCurrent(chosen) &&
    binding.actionCurrent?.() !== false &&
    input.onOriginSignIn?.() !== false;
  const origin: WakeOrigin = {
    client,
    onWakeIdentity: binding.onWakeIdentity,
    offered: binding.offered,
    target:
      binding.offered ??
      binding.target ??
      input.pickedHost?.sandbox?.summary ??
      undefined,
    automatic: binding.automatic,
    userId: startedBy,
    current,
    acceptsPick:
      input.pickedHost === null
        ? null
        : pickerWakeCheck(input.pickedHost, binding, client, startedBy),
  };
  const observer = new QueryMutationObserver<SandboxWakeRun>(client, {
    mutationKey: sandboxMutationKeys.wake(hostId),
    mutationFn: () => runSharedWake(auth, hostId, gesture, origin),
    onSuccess: (run) => {
      if (run.joined || !current()) return;
      void directory.refresh();
      void client.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      if (run.outcome.kind !== "awake") {
        report(() => toastWakeOutcome(run.outcome, configuration));
      }
    },
    onError: () => {
      if (!current()) return;
      report(toastWakeFailed);
    },
  });
  // Subscribed for the mutation's life, so the cache can collect it once it
  // settles; a rejection is already reported by `onError`.
  const unsubscribe = observer.subscribe(() => undefined);
  return observer
    .mutate()
    .then(
      (run) => (current() ? run.outcome : null),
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

/** Wait before accepting a durable terminal job. Old transports keep the tile wake. */
export function wakeSandboxForTerminal(
  sandbox: SandboxSummary,
): Promise<SandboxWakeOutcome | null> | undefined {
  const binding = getHostBindingSnapshot();
  if (binding === null) return Promise.resolve(null);
  if (!binding.auth.supportsCapacityWait()) return undefined;
  return startSandboxWakeWithNotice({
    client: queryClient,
    binding: {
      auth: binding.auth,
      directory: binding.directory,
      offered: sandbox,
    },
    hostId: sandbox.hostId,
    gesture: "open-terminal",
    pickedHost: null,
    report: (show) => show(),
    onOriginSignIn: null,
  });
}

/** A retained sandbox can outlive the directory row and lease of its last run. */
export function poolWakeObservation(
  sandbox: SandboxSummary,
): "join" | "check" | null {
  switch (sandbox.state) {
    case "starting":
    case "resuming":
      return "join";
    case "released":
    case "stopped":
    case "suspended":
      return sandbox.capacityWaitSupported === true ? "check" : null;
    default:
      return null;
  }
}

/** The pool start owns the notice while its readiness deadline is running. */
export function wakeSandboxOnPickWithNotice(
  entry: HostDirectoryEntry | null,
  sandbox: SandboxSummary,
  report: (show: () => void) => void,
  onOriginSignIn: () => boolean,
): Promise<SandboxWakeOutcome | null> | null {
  if (!onOriginSignIn()) return null;
  const observation = poolWakeObservation(sandbox);
  if (entry === null) {
    if (observation === null) return null;
  } else {
    if (!isRemoteHostDirectoryEntry(entry) || sandbox.hostId !== entry.hostId)
      return null;
    const state = sandboxStateOf(entry.sandbox?.state ?? null, sandbox);
    if (
      (observation === null && !isSandboxAsleep(state)) ||
      isSandboxFrozenInEffect(state, entry.sandbox?.frozen ?? sandbox.frozen)
    )
      return null;
  }
  const binding = getHostBindingSnapshot();
  return startSandboxWakeWithNotice({
    client: queryClient,
    binding:
      binding === null
        ? null
        : {
            auth: binding.auth,
            directory: binding.directory,
            target: sandbox,
            offered: observation === "join" ? sandbox : undefined,
          },
    hostId: sandbox.hostId,
    gesture: null,
    pickedHost: null,
    report,
    onOriginSignIn,
  });
}
