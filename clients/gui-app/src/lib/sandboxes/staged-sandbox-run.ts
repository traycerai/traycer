import { invalidateListAfterMutation, noteListJoin } from "@/lib/list-reads";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  applyAccountWrite,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import { stageProviderForShape } from "@/lib/sandboxes/sandbox-stage-model";
import {
  sandboxReadinessContext,
  sandboxSettingsReadiness,
} from "@/lib/sandboxes/sandbox-readiness";
import {
  matchQuery,
  MutationObserver as QueryMutationObserver,
  type QueryClient,
} from "@tanstack/react-query";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  createAnswerNeedsFreshKey,
  sandboxWakeRenewal,
  sandboxWakeRefusalMessage,
  type SandboxControlFailure,
  type SandboxLifecycleVerbFetchResult,
  type SandboxWakeOutcome,
  type SandboxCreateFetchResult,
  WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED,
  type SandboxCreateRequest,
  type SandboxSummary,
  type SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
// A marked send's record is written through main; legacy sends reach the store as before.
import {
  pendingSandboxStageRunAllowed,
  holdPendingSandboxStageObservation,
  pendingSandboxStageObservation,
  recordPendingSandboxStageCreated,
  markPendingSandboxStageRowSeen,
} from "@/lib/sandboxes/pending-stage-authority";
import {
  holdTerminalRequestLive,
  readTerminalRequest,
  releaseTerminalRequestLive,
} from "@/lib/sandboxes/pending-stage-storage";
import {
  dropSandboxCreateTiming,
  finishSandboxCreateTiming,
  recordStartTiming,
  markSandboxCreate,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { couldntStartLine } from "@/lib/sandboxes/sandbox-strings";
import { sandboxCreateFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { SandboxCreateError } from "@/hooks/sandboxes/use-sandbox-create-mutation";
import {
  fetchSandboxListObservation,
  sandboxListFailureSequence,
  probeSandboxRow,
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  followSandboxDispatch,
  sandboxListReadSequence,
  sandboxListReadSentAt,
  sandboxRowQueryOptions,
  type SandboxSingleRowAnswer,
  selectNewestSandboxRowAnswer,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { teamEnvironmentQueryOptions } from "@/hooks/sandboxes/use-team-environment-query";
import { sandboxCatalogueQueryOptions } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import type { AuthService } from "@/lib/auth/auth-service";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { ringHoldsFor } from "@/hooks/host/use-cloud-recovery-ring";
import { isDocumentVisible } from "@/lib/dom/document-visibility";
import type { HostDirectoryService } from "@/lib/host";
import {
  NewSandboxStart,
  type RecordSettingsCheck,
  type RowTrigger,
} from "./new-sandbox-start";
import { refreshDirectoryPaced } from "@/lib/host/paced-directory-refresh";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { rereadMountedQueries } from "@/lib/host/reread-mounted-queries";
import {
  authQueryKeys,
  hostQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  landingDraftIdOfOwnSurfaceKey,
  isTaskTerminalSurface,
  newBotTaskOfStage,
  stagedSandboxPinSurfaceKey,
  isWindowComposerSurfaceKey,
  surfaceHostKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  isNewConversationDraftBegun,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  landingDraftOpen,
  watchLandingDraftOpen,
} from "@/stores/home/landing-draft-owner-watch";
import {
  admitTerminalPress,
  forgetTerminalRequestAnchor,
  handoffOwnerLive,
  holdHandoffOwner,
  onHandoffOwnerGone,
  markStagedSandboxInUse,
  preparingDraft,
  rememberTerminalRequestAnchor,
  retireTerminalRequest,
  saveTerminalRequest,
  stagedCreateNeedsFreshKey,
  stagedSurfaceVersion,
  terminalRequestAnchor,
  terminalRequestRetireAnchor,
  trackStagedCreate,
  type TerminalPress,
  stagedSandboxLineage,
  stagedSandboxMoveInFlight,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxFailure,
  type StagedSandboxStep,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

/**
 * The create's budget: the server's create forward is 300 s, so the wait
 * outlasts it. A wake's own budget is the wake's (`sandbox-wake.ts`); this one
 * then covers the settle that follows it.
 */
export const STAGED_CREATE_BUDGET_MS = 360_000;
const STAGED_CREATE_FALLBACK_MS = {
  linux: STAGED_CREATE_BUDGET_MS,
  windows: WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
};
/** Past this the line reads "taking longer than usual". */
export const STAGED_TAKING_LONGER_MS = 90_000;
const POLL_INTERVAL_MS = 2_000;
const PROOF_POLL = { interval: 400, window: 10_000 };
/**
 * An awake sandbox usually reports its setup within a few seconds, so the wait
 * looks again sooner at first. Each round can read the list and ask the host,
 * so the rounds are capped too: under 20 of each in the window, however fast
 * the answers come.
 */
const AWAKE_POLL_INTERVAL_MS = 250;
const AWAKE_POLL_WINDOW_MS = 10_000;
const AWAKE_POLL_ROUNDS = 16;
/**
 * Settings can take most of a minute to apply. While they are all that is
 * missing, a visible window looks again after half a second, for as long as
 * they usually take; past that it is back at the ordinary pace.
 */
const SETTINGS_POLL_INTERVAL_MS = 500;
const SETTINGS_POLL_WINDOW_MS = 45_000;

/** While a held send waits for its agent, use the same short pauses as setup. */
export function pendingProbePauseMs(elapsedMs: number): number | null {
  if (elapsedMs < 0 || elapsedMs >= SETTINGS_POLL_WINDOW_MS) return null;
  return elapsedMs < AWAKE_POLL_WINDOW_MS
    ? AWAKE_POLL_INTERVAL_MS
    : SETTINGS_POLL_INTERVAL_MS;
}

export interface StagedSandboxRunDeps {
  readonly readSettings: (
    hostId: string,
  ) => Promise<EnvironmentStatusResponseV11 | "unsupported" | null>;
  readonly auth: Pick<
    AuthService,
    | "createSandbox"
    | "getSandboxCatalogue"
    | "getAccountGeneration"
    | "getTeamEnvironment"
    | "listSandboxes"
    | "runSandboxVerb"
  > &
    Partial<
      Pick<
        AuthService,
        "getSandbox" | "getStagedCreateCleanupOwner" | "supportsCapacityWait"
      >
    >;
  readonly directory: HostDirectoryService;
  /** Tells the shell this account's host fleet changed (`requestFleetRefresh`). */
  readonly refreshFleet: () => void;
  /**
   * The run's requests go through it: the list and the team's environment as
   * the queries every surface reads, the create as a keyed mutation, so the
   * cache sees each answer and the lists refresh when the create settles.
   */
  readonly queryClient: QueryClient;
  /** The account signed in, which the list and environment keys carry. */
  readonly userId: string | null;
  /**
   * Wakes a resting sandbox, joining a wake already in flight
   * (`startSandboxWake`); resolves `true` once it is awake.
   */
  readonly wake: (
    hostId: string,
    gesture: SandboxVerbGesture,
  ) => Promise<boolean | SandboxWakeOutcome | null>;
  /**
   * This window's composer surface key, read at the handoff: a setup draft's
   * own stage pins it (`stagedSandboxPinSurfaceKey`).
   */
  readonly windowSurfaceKey: () => string;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

/**
 * Each surface's live run in this window, by the `clientRequestId` it
 * drives: a repeat of that send joins it, and a new send replaces it (the
 * old run sees it is no longer current and stops).
 */
const running = new Map<string, string>();
const activeBudgets = new Map<
  string,
  { readonly clientRequestId: string; readonly budget: RunBudget }
>();

/**
 * The sentence for an attempt's own refused wake, while its sandbox
 * still rests with that refusal's code. A code the row kept from an earlier
 * attempt does not speak for this one.
 */
export function wakeRefusalMessage(
  attemptFailureCode: string | undefined,
  row: SandboxSummary | null | undefined,
): string | null {
  if (attemptFailureCode === SANDBOX_CAPACITY_WAIT_CANCELLED)
    return "Wake cancelled";
  if (
    attemptFailureCode === undefined ||
    (row?.state !== "stopped" && row?.state !== "suspended") ||
    row.failureCode !== attemptFailureCode
  ) {
    return null;
  }
  return sandboxWakeRefusalMessage(
    attemptFailureCode,
    row.operation?.filesStillSaving === true,
  );
}

export function stagedWakeRefusalMessage(
  stage: StagedSandbox | null,
  row: SandboxSummary | null | undefined,
): string | null {
  const failure = stage?.failure;
  return wakeRefusalMessage(
    failure?.kind === "failed" ? failure.failureCode : undefined,
    row,
  );
}

interface SandboxSession {
  readonly userId: string | null;
  readonly sessionGeneration: number;
  readonly lifetime: AccountWriteLifetime;
}

function sandboxSessionCurrent(
  session: SandboxSession,
  auth: Pick<AuthService, "getAccountGeneration">,
): boolean {
  return (
    settledForStartingAccount(session) &&
    auth.getAccountGeneration() === session.sessionGeneration
  );
}

interface ActiveRejoin {
  readonly token: object;
  readonly key: string;
  readonly version: number;
  readonly anchor: string | null;
  promise: Promise<void>;
}

/** In-flight rejoins per surface; a matching double-click shares the same wait. */
const activeRejoins = new Map<string, ActiveRejoin>();

/** Presses awaiting `holdTerminalRequest` before entering `running`. */
const pendingHolds = new Map<string, object>();

function clearPendingHold(surfaceKey: string, runToken: object): void {
  if (pendingHolds.get(surfaceKey) === runToken)
    pendingHolds.delete(surfaceKey);
}

/** The held message a surface's run sends for, if it is one. */
function pendingSendIdOfSurfaceKey(surfaceKey: string): string | null {
  return surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)
    ? surfaceKey.slice(PENDING_SEND_SURFACE_PREFIX.length)
    : null;
}

/** Whether a run in this window is driving or entering the surface's stage. */
export function stagedRunActive(surfaceKey: string): boolean {
  return running.has(surfaceKey) || pendingHolds.has(surfaceKey);
}

/**
 * Creates or wakes the staged sandbox and waits until it is awake, its
 * guest ready, settings applied and its host connected.
 * Then it pins the surface and moves the stage to `handoff`: a pending send's
 * task driver delivers it, or a composer-owned action resubmits there.
 *
 * Owned by the store, not by a component: the composer may unmount, and the
 * stage, its idempotency key and the draft outlive it. An action on a stage
 * that may have an accepted create behind it reuses the key, so the server
 * answers with the row it already made. Retry creation after a terminal
 * sandbox failure mints a new one; a wake failure keeps the sandbox and key.
 */
export async function runStagedSandbox(
  surfaceKey: string,
  fresh: boolean,
  request: StagedRunRequest,
  deps: StagedSandboxRunDeps,
): Promise<void> {
  const picked = readStagedSandbox(surfaceKey);
  if (
    picked === null ||
    picked.phase === "handoff" ||
    stagedSandboxMoveInFlight(surfaceKey) ||
    !pendingSandboxStageRunAllowed(surfaceKey)
  )
    return;
  const press = prepareStagedPress(surfaceKey, picked, fresh, request.taskId);
  if (press === null) return;
  const { stage, terminal } = press;
  const freshCreate = press.fresh;
  if (
    !freshCreate &&
    stage.clientRequestId !== null &&
    running.get(surfaceKey) === stage.clientRequestId
  ) {
    // The run this key drives is still on its way: a repeat joins it, and a
    // send after Cancel takes it up again (it is current once more), rather
    // than a second run racing it on the same key. Its step and times stay
    // as that run left them.
    await rejoinStagedRun(surfaceKey, stage, terminal, () =>
      runStagedSandbox(surfaceKey, false, request, deps),
    );
    return;
  }
  const session: SandboxSession = {
    userId: signedInUserId(),
    lifetime: captureAccountWriteLifetime(),
    sessionGeneration: deps.auth.getAccountGeneration(),
  };
  const clientRequestId = useStagedSandboxStore
    .getState()
    .begin(surfaceKey, freshCreate, deps.now(), request.resume);
  if (clientRequestId === null) return;
  activeRejoins.delete(surfaceKey);
  const version = stagedSurfaceVersion(surfaceKey);
  const runToken = {};
  pendingHolds.set(surfaceKey, runToken);
  if (landingDraftIdOfOwnSurfaceKey(surfaceKey) !== null)
    ownStageDeps.set(surfaceKey, { deps, ...session });
  let enteredRun = false;
  const pendingId = pendingSendIdOfSurfaceKey(surfaceKey);
  try {
    if (
      terminal !== null &&
      !(await acquireRunEntry({
        terminal,
        picked,
        clientRequestId,
        runToken,
        version,
      }))
    )
      return;
    clearPendingHold(surfaceKey, runToken);
    enteredRun = true;
    running.set(surfaceKey, clientRequestId);
    markSandboxCreate(pendingId, "run");
    await drivePreparedRun(
      { surfaceKey, clientRequestId, session, terminal, ...request },
      stage,
      freshCreate,
      deps,
    );
  } finally {
    clearPendingHold(surfaceKey, runToken);
    if (enteredRun) {
      if (running.get(surfaceKey) === clientRequestId) {
        running.delete(surfaceKey);
        dropSandboxCreateTiming(pendingId);
      }
      void releaseTerminalRequestLive(surfaceKey, clientRequestId);
    }
    releaseOrphanedOwnStage(surfaceKey);
  }
}

/**
 * What a press runs: the stage, whether it takes a fresh key, and the saved
 * terminal request it runs under. A terminal on a draft or a task tab is
 * opened again after a restart with this run's key, so its press takes up
 * or checks that request first; `null` when the press was declined.
 */
function prepareStagedPress(
  surfaceKey: string,
  picked: StagedSandbox,
  fresh: boolean,
  taskId: string | null,
): {
  readonly stage: StagedSandbox;
  readonly fresh: boolean;
  readonly terminal: TerminalPress | null;
} | null {
  const anchor = terminalRequestAnchor(surfaceKey, picked);
  // A task tab's picker sends its terminal with the task; a draft's goes
  // before any task exists. A run without them keeps no saved request: main's
  // picker and mobile dialog tests drive a tab's run with no task and no Web
  // Locks, and their expectations hold.
  const ownRun = isTaskTerminalSurface(surfaceKey)
    ? taskId !== null && picked.sendTaken
    : taskId === null;
  const terminal =
    anchor === null || !ownRun
      ? null
      : { surfaceKey, anchor, userId: signedInUserId() };
  const admission =
    terminal === null ? "admitted" : admitTerminalPress(terminal, picked);
  if (terminal !== null && admission === "declined") {
    declineTerminalPress(terminal, picked.clientRequestId, picked, false);
    return null;
  }
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) return null;
  // A wake failure still names a usable sandbox, even when the original
  // pick was New. No retry of that wake may replace the sandbox or its key.
  const retryingWake =
    stage.failure?.kind === "failed" && stage.failure.code === "wake";
  return {
    stage,
    terminal,
    fresh: fresh && !retryingWake && admission !== "adopted",
  };
}

/** Whether a pre-entry press is still the current press on its surface and anchor. */
function isRunCurrent(input: {
  readonly terminal: TerminalPress;
  readonly clientRequestId: string;
  readonly runToken: object;
  readonly version: number;
}): () => boolean {
  const { terminal, clientRequestId, runToken, version } = input;
  const { surfaceKey, userId, anchor } = terminal;
  return () => {
    if (
      pendingHolds.get(surfaceKey) !== runToken ||
      stagedSurfaceVersion(surfaceKey) !== version ||
      running.get(surfaceKey) === clientRequestId ||
      !stillCurrent(surfaceKey, clientRequestId) ||
      signedInUserId() !== userId
    )
      return false;
    const currentStage = readStagedSandbox(surfaceKey);
    return (
      currentStage !== null &&
      terminalRequestRetireAnchor(surfaceKey, currentStage) === anchor
    );
  };
}

/** Acquires the live hold and saved request for a fresh press before it enters `running`. */
async function acquireRunEntry(input: {
  readonly terminal: TerminalPress;
  readonly picked: StagedSandbox;
  readonly clientRequestId: string;
  readonly runToken: object;
  readonly version: number;
}): Promise<boolean> {
  const { terminal, picked, clientRequestId, runToken, version } = input;
  rememberTerminalRequestAnchor(
    terminal.surfaceKey,
    clientRequestId,
    terminal.anchor,
  );
  const current = isRunCurrent({
    terminal,
    clientRequestId,
    runToken,
    version,
  });
  const releaseLive = await holdTerminalRequest(
    terminal,
    picked,
    clientRequestId,
    current,
  );
  if (releaseLive === null || !current()) {
    if (releaseLive !== null) void releaseLive();
    if (
      terminal.userId === null ||
      readTerminalRequest(terminal.userId, terminal.anchor)?.clientRequestId !==
        clientRequestId
    )
      forgetTerminalRequestAnchor(
        terminal.surfaceKey,
        clientRequestId,
        terminal.anchor,
      );
    return false;
  }
  return true;
}

/**
 * A repeat takes up the run still driving the stage's key after a Cancel.
 * A matching double-click shares the active wait; if the cancelled run ended
 * while this press took up its saved request, the press runs again (`again`)
 * on the same key.
 */
function rejoinStagedRun(
  surfaceKey: string,
  stage: StagedSandbox,
  terminal: TerminalPress | null,
  again: () => Promise<void>,
): Promise<void> {
  const joined = stage.clientRequestId;
  if (stage.phase === "creating" || joined === null) return Promise.resolve();
  const version = stagedSurfaceVersion(surfaceKey);
  const anchor = terminal?.anchor ?? null;
  const active = activeRejoins.get(surfaceKey);
  if (
    active !== undefined &&
    active.key === joined &&
    active.version === version &&
    active.anchor === anchor
  )
    return active.promise;
  const token = {};
  const entry: ActiveRejoin = {
    token,
    key: joined,
    version,
    anchor,
    promise: Promise.resolve(),
  };
  activeRejoins.set(surfaceKey, entry);
  entry.promise = driveRejoinStagedRun({
    surfaceKey,
    stage,
    terminal,
    joined,
    version,
    token,
    again,
  });
  return entry.promise;
}

async function driveRejoinStagedRun(input: {
  readonly surfaceKey: string;
  readonly stage: StagedSandbox;
  readonly terminal: TerminalPress | null;
  readonly joined: string;
  readonly version: number;
  readonly token: object;
  readonly again: () => Promise<void>;
}): Promise<void> {
  const { surfaceKey, stage, terminal, joined, version, token, again } = input;
  const isCurrent = (): boolean => {
    if (
      activeRejoins.get(surfaceKey)?.token !== token ||
      stagedSurfaceVersion(surfaceKey) !== version ||
      (terminal !== null && signedInUserId() !== terminal.userId)
    )
      return false;
    const currentStage = readStagedSandbox(surfaceKey);
    return (
      currentStage !== null &&
      currentStage.phase === "staged" &&
      currentStage.clientRequestId === joined &&
      (terminal === null ||
        terminalRequestAnchor(surfaceKey, currentStage) === terminal.anchor)
    );
  };
  let releaseLive: (() => Promise<void>) | null = null;
  try {
    if (terminal !== null) {
      releaseLive = await holdTerminalRequest(
        terminal,
        stage,
        joined,
        isCurrent,
      );
      if (releaseLive === null) return;
    }
    if (!isCurrent()) {
      void releaseLive?.();
      return;
    }
    if (running.get(surfaceKey) === joined) {
      useStagedSandboxStore.getState().rejoin(surfaceKey);
      return;
    }
    if (activeRejoins.get(surfaceKey)?.token === token)
      activeRejoins.delete(surfaceKey);
    await again();
    if (running.get(surfaceKey) !== joined) void releaseLive?.();
  } finally {
    if (activeRejoins.get(surfaceKey)?.token === token)
      activeRejoins.delete(surfaceKey);
  }
}

/**
 * The run holds its saved terminal request, live and saved, or the press is
 * declined (unless it became stale while waiting).
 */
async function holdTerminalRequest(
  terminal: TerminalPress,
  before: StagedSandbox,
  clientRequestId: string,
  isCurrent: () => boolean,
): Promise<(() => Promise<void>) | null> {
  const { surfaceKey, userId, anchor } = terminal;
  if (!isCurrent()) return null;
  const releaseLive =
    userId === null
      ? null
      : await holdTerminalRequestLive({
          surfaceKey,
          userId,
          anchor,
          owner: clientRequestId,
          isCurrent,
        });
  if (!isCurrent()) {
    void releaseLive?.();
    return null;
  }
  if (releaseLive === null) {
    declineTerminalPress(terminal, clientRequestId, before, false);
    return null;
  }
  const outcome = await saveTerminalRequest({
    press: terminal,
    before,
    clientRequestId,
    isCurrent,
    releaseLive,
  });
  if (outcome === "saved") return releaseLive;
  void releaseLive();
  if (outcome !== "stale" && isCurrent())
    declineTerminalPress(
      terminal,
      clientRequestId,
      before,
      outcome === "unproven",
    );
  return null;
}

/** The preflight and the accepted run share one resolved environment and attempt budget. */
async function drivePreparedRun(
  run: Omit<StagedRun, "environmentId">,
  stage: StagedSandbox,
  fresh: boolean,
  deps: StagedSandboxRunDeps,
): Promise<void> {
  const { surfaceKey, clientRequestId } = run;
  const prepared = await prepareRun(run, stage, fresh, deps);
  if (
    !stillCurrent(surfaceKey, clientRequestId) ||
    !sandboxSessionCurrent(run.session, deps.auth)
  )
    return;
  if (prepared === null) {
    fail(surfaceKey, { kind: "unavailable", freshCreateKey: false });
    return;
  }
  const budgetEntry = { clientRequestId, budget: prepared.budget };
  activeBudgets.set(surfaceKey, budgetEntry);
  try {
    const started = await startStagedRun(
      {
        ...run,
        environmentId: prepared.environmentId,
      },
      stage,
      fresh,
      deps,
    );
    if (started === null) return;
    let budgetFrom = prepared.startedAt;
    // A recovery restarts the budget, and a reload during it must find the restart.
    const { failure } = stage;
    if (
      stage.target.kind === "new" &&
      ((run.resume && preparingDraft(stage) && failure?.kind === "settings") ||
        (failure?.kind === "failed" && failure.code === "wake"))
    ) {
      budgetFrom = deps.now();
      useStagedSandboxStore.getState().report(surfaceKey, {
        createAttempt: { budgetMs: prepared.budget.ms, startedAt: budgetFrom },
      });
    }
    await settle(
      {
        surfaceKey,
        clientRequestId,
        started,
        deps,
        lifetime: run.session.lifetime,
      },
      stage.target.kind === "existing" ? deps.now() : budgetFrom,
      prepared.budget,
    );
  } finally {
    if (activeBudgets.get(surfaceKey) === budgetEntry)
      activeBudgets.delete(surfaceKey);
  }
}

interface PreparedCreate {
  readonly environmentId: string | null;
  readonly budgetMs: number;
  /**
   * The catalogue's own create bound, read beside the create; `null` where
   * nothing is read or the read fails.
   */
  readonly catalogueBudgetMs: Promise<number | null> | null;
}

/** How long the run waits; a late catalogue answer may only raise it. */
interface RunBudget {
  ms: number;
}

interface PreparedRun {
  readonly environmentId: string | null;
  readonly budget: RunBudget;
  readonly startedAt: number;
}

async function prepareRun(
  run: Omit<StagedRun, "environmentId">,
  stage: StagedSandbox,
  fresh: boolean,
  deps: StagedSandboxRunDeps,
): Promise<PreparedRun | null> {
  if (stage.target.kind === "existing") {
    return {
      environmentId: null,
      budget: { ms: STAGED_CREATE_BUDGET_MS },
      startedAt: deps.now(),
    };
  }
  const attempt = fresh ? null : (stage.createAttempt ?? null);
  const fallbackBudgetMs = STAGED_CREATE_FALLBACK_MS[stage.target.shape.os];
  const prepared: PreparedCreate | null =
    sandboxAlreadyMade(stage, fresh, run.resume) === null
      ? await prepareCreate(
          stage.target,
          deps,
          attempt?.budgetMs ?? null,
          fallbackBudgetMs,
        )
      : {
          environmentId: null,
          budgetMs: attempt?.budgetMs ?? fallbackBudgetMs,
          catalogueBudgetMs: null,
        };
  if (
    prepared === null ||
    !stillCurrent(run.surfaceKey, run.clientRequestId) ||
    !sandboxSessionCurrent(run.session, deps.auth)
  )
    return null;
  markSandboxCreate(pendingSendIdOfSurfaceKey(run.surfaceKey), "environment");
  const startedAt = run.resume
    ? (attempt?.startedAt ?? stage.startedAt ?? deps.now())
    : deps.now();
  const budget = openRunBudget(run, prepared, startedAt, deps);
  return { environmentId: prepared.environmentId, budget, startedAt };
}

/**
 * Stores the wait the run starts with, before its create leaves, and lets the
 * catalogue's answer raise it whenever that lands.
 */
function openRunBudget(
  run: Omit<StagedRun, "environmentId">,
  prepared: PreparedCreate,
  startedAt: number,
  deps: StagedSandboxRunDeps,
): RunBudget {
  const latest = readStagedSandbox(run.surfaceKey);
  const storedMs =
    latest?.clientRequestId === run.clientRequestId
      ? (latest.createAttempt?.budgetMs ?? 0)
      : 0;
  const budget: RunBudget = { ms: Math.max(prepared.budgetMs, storedMs) };
  useStagedSandboxStore.getState().report(run.surfaceKey, {
    createAttempt: { budgetMs: budget.ms, startedAt },
  });
  void prepared.catalogueBudgetMs?.then((budgetMs) => {
    markSandboxCreate(pendingSendIdOfSurfaceKey(run.surfaceKey), "catalogue");
    if (budgetMs !== null) raiseRunBudget(run, budget, budgetMs, deps);
  });
  return budget;
}

/** Raises the wait of the run and attempt that asked, including a same-key retry. */
function raiseRunBudget(
  run: Omit<StagedRun, "environmentId">,
  budget: RunBudget,
  budgetMs: number,
  deps: StagedSandboxRunDeps,
): void {
  const { surfaceKey, clientRequestId } = run;
  // A cancelled stage keeps its run, which a send after Cancel takes up again,
  // so the phase is not asked: only that the run and its key are still these.
  if (
    running.get(surfaceKey) !== clientRequestId ||
    readStagedSandbox(surfaceKey)?.clientRequestId !== clientRequestId ||
    !sandboxSessionCurrent(run.session, deps.auth)
  )
    return;
  const active = activeBudgets.get(surfaceKey);
  const liveBudget =
    active?.clientRequestId === clientRequestId ? active.budget : budget;
  const attempt = readStagedSandbox(surfaceKey)?.createAttempt ?? null;
  if (attempt === null) return;
  if (budgetMs <= liveBudget.ms && budgetMs <= attempt.budgetMs) return;
  if (budgetMs > liveBudget.ms) liveBudget.ms = budgetMs;
  if (budgetMs > attempt.budgetMs) {
    useStagedSandboxStore.getState().report(surfaceKey, {
      createAttempt: { budgetMs, startedAt: attempt.startedAt },
    });
  }
}

async function prepareCreate(
  target: Extract<StagedSandboxTarget, { kind: "new" }>,
  deps: StagedSandboxRunDeps,
  retainedBudgetMs: number | null,
  fallbackBudgetMs: number,
): Promise<PreparedCreate | null> {
  const environmentId = await environmentIdFor(target, deps);
  if (environmentId === undefined) return null;
  if (retainedBudgetMs !== null)
    return {
      environmentId,
      budgetMs: retainedBudgetMs,
      catalogueBudgetMs: null,
    };
  const catalogueBudgetMs = deps.queryClient
    .fetchQuery(
      sandboxCatalogueQueryOptions(
        deps.auth,
        deps.userId,
        true,
        sandboxReadinessContext(environmentId, target.shape),
      ),
    )
    .then(
      (catalogue) =>
        stageProviderForShape(catalogue, target.shape)?.createBudgetMs ?? null,
      () => null,
    );
  return { environmentId, budgetMs: fallbackBudgetMs, catalogueBudgetMs };
}

/**
 * The new sandbox this key already made, if any. It is read, never created
 * again: a repeat or a resume after a reload waits on that row, and a row
 * that failed or is gone stops the wait rather than naming the key a second
 * time. So is an existing sandbox on a resumed run: it is read for what it
 * is now, never woken for a reload.
 */
function sandboxAlreadyMade(
  stage: StagedSandbox,
  fresh: boolean,
  resume: boolean,
): StartedSandbox | null {
  if (
    fresh ||
    (stage.target.kind !== "new" && !resume) ||
    stage.createdSandboxId === null ||
    stage.createdHostId === null
  ) {
    return null;
  }
  return {
    sandboxId: stage.createdSandboxId,
    hostId: stage.createdHostId,
    missingRowAfter:
      stage.target.kind === "new" ? sandboxListReadBoundary() : null,
  };
}

interface StartedSandbox {
  readonly newSend?: NewSandboxStart;
  readonly sandboxId: string;
  readonly hostId: string;
  readonly missingRowAfter: number | null;
}

/** The original action survives a retry or reload with the stage. */
function stagedWakeGesture(stage: StagedSandbox): SandboxVerbGesture {
  return stage.openTerminal ? "open-terminal" : "send";
}

/** The run a wake belongs to. */
type StageWakeRun = Pick<StagedRun, "surfaceKey" | "clientRequestId">;

/**
 * Holds the wake's observation boundary, then publishes the booting step and
 * an existing target's IDs. Resume treats those as evidence of a wake, so a
 * held observation leaves the stage ready for its first wake.
 */
function beginStageWake(
  run: StageWakeRun,
  hostId: string,
  deps: StagedSandboxRunDeps,
  existingSandboxId: string | null,
): { readonly stage: StagedSandbox; readonly boundary: number } | null {
  const { surfaceKey, clientRequestId } = run;
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null || !stillCurrent(surfaceKey, clientRequestId)) return null;
  const boundary = holdPendingSandboxStageObservation(surfaceKey);
  if (boundary === null || !stillCurrent(surfaceKey, clientRequestId))
    return null;
  if (existingSandboxId === null) report(surfaceKey, "booting", deps.now());
  else
    useStagedSandboxStore.getState().report(surfaceKey, {
      createdSandboxId: existingSandboxId,
      createdHostId: hostId,
      step: "booting",
      stepAt: deps.now(),
    });
  return stillCurrent(surfaceKey, clientRequestId) ? { stage, boundary } : null;
}

/** Retain the first active operation even if the renderer reloads during the POST. */
function observeStageWake(
  run: StageWakeRun,
  hostId: string,
  deps: StagedSandboxRunDeps,
  listBoundary: number,
): () => void {
  const { queryClient, auth, userId } = deps;
  const { queryKey } = sandboxListQueryOptions(auth, userId, true);
  const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
  return queryClient.getQueryCache().subscribe((event) => {
    if (
      event.query.queryHash !== queryHash ||
      event.type !== "updated" ||
      event.action.type !== "success"
    )
      return;
    const response = queryClient.getQueryData(queryKey);
    if (
      response === undefined ||
      response === null ||
      (sandboxListReadSequence(response) ?? 0) <= listBoundary
    )
      return;
    const stage = readStagedSandbox(run.surfaceKey);
    if (stage === null || typeof stage.wakeOperationId === "string") return;
    const row = response.sandboxes.find(
      (item) => item.id === stage.createdSandboxId && item.hostId === hostId,
    );
    if (
      row?.wakeOperationId !== undefined &&
      (row.state === "starting" || row.state === "resuming") &&
      stillCurrent(run.surfaceKey, run.clientRequestId)
    )
      useStagedSandboxStore.getState().report(run.surfaceKey, {
        wakeOperationId: row.wakeOperationId,
      });
  });
}

/** Reports a wake only for the current run, preserving its original action. */
async function wakeCurrentStage(
  run: StageWakeRun,
  hostId: string,
  deps: StagedSandboxRunDeps,
  existingSandboxId: string | null,
): Promise<boolean> {
  const begun = beginStageWake(run, hostId, deps, existingSandboxId);
  if (begun === null) return false;
  const { surfaceKey, clientRequestId } = run;
  const { stage, boundary } = begun;
  const listBoundary = sandboxListReadBoundary();
  const unsubscribe = observeStageWake(run, hostId, deps, listBoundary);
  const answered = await deps
    .wake(hostId, stagedWakeGesture(stage))
    .finally(unsubscribe);
  if (!stillCurrent(surfaceKey, clientRequestId)) return false;
  const awake =
    answered === true ||
    (typeof answered === "object" && answered?.kind === "awake");
  const observed = pendingSandboxStageObservation(
    surfaceKey,
    awake ? "awake" : "waking",
    {
      kind: "wake-result",
      requestedAt: boundary,
    },
  );
  // A newer request owns settlement. Supersession is not a failed wake.
  if (observed === "unknown") return false;
  if (!awake) {
    const failure = stagedWakeFailure(answered);
    const gone =
      wakeFoundNoSandbox(answered) &&
      (await listProvesGone(deps, hostId, listBoundary));
    if (!stillCurrent(surfaceKey, clientRequestId)) return false;
    fail(
      surfaceKey,
      gone && failure.kind === "failed" ? { ...failure, gone } : failure,
    );
    return false;
  }
  // A read still on its way predates the wake: the wait must not join it, or
  // its old row reads as a rest.
  const sandboxId = existingSandboxId ?? stage.createdSandboxId;
  await Promise.all([
    sandboxId === null
      ? undefined
      : deps.queryClient.cancelQueries({
          queryKey: sandboxQueryKeys.row(deps.auth, deps.userId, sandboxId),
          exact: true,
        }),
    deps.queryClient.cancelQueries({
      queryKey: sandboxListQueryOptions(deps.auth, deps.userId, true).queryKey,
    }),
  ]);
  return true;
}

function stagedWakeFailure(
  answered: boolean | SandboxWakeOutcome | null,
): StagedSandboxFailure {
  if (typeof answered === "object" && answered !== null) {
    if (
      answered.kind === "stopped" &&
      answered.detail === SANDBOX_CAPACITY_WAIT_CANCELLED
    )
      return {
        kind: "failed",
        code: "wake",
        step: "booting",
        failureCode: answered.detail,
      };
    if (answered.kind === "credit-gate")
      return {
        kind: "credits",
        shortfallMc: answered.shortfallMc,
        creditSource: answered.creditSource ?? null,
      };
    if (answered.kind === "refused")
      return { kind: "credits", shortfallMc: null };
    if (answered.kind === "failed" && answered.failureCode !== undefined)
      return {
        kind: "failed",
        code: "wake",
        step: "booting",
        failureCode: answered.failureCode,
      };
  }
  return { kind: "failed", code: "wake", step: "booting" };
}

/** The wake found no row for the host, or a destroyed one. */
function wakeFoundNoSandbox(
  answered: boolean | SandboxWakeOutcome | null,
): boolean {
  return (
    typeof answered === "object" &&
    answered?.kind === "not-wakeable" &&
    (answered.state === null || answered.state === "destroyed")
  );
}

/**
 * Whether a list read sent after `boundary` holds no row for the host, or a
 * destroyed one. A joined wake may have read its list before the person's
 * action, so its answer alone is no proof.
 */
async function listProvesGone(
  deps: StagedSandboxRunDeps,
  hostId: string,
  boundary: number,
): Promise<boolean> {
  const options = sandboxListQueryOptions(
    deps.auth,
    deps.userId,
    true,
    "sandbox-destroy:reconcile",
  );
  await deps.queryClient.cancelQueries({ queryKey: options.queryKey });
  noteListJoin(deps.queryClient, options.queryKey, "sandbox-destroy:reconcile");
  const response = await fetchSandboxListObservation(
    deps.queryClient,
    options,
  ).catch(() => undefined);
  if (response === undefined || response === null) return false;
  const sequence = sandboxListReadSequence(response);
  if (sequence === null || sequence <= boundary) return false;
  const row = response.sandboxes.find((item) => item.hostId === hostId);
  return row === undefined || row.state === "destroyed";
}

/** Whether the run is still the one the stage holds (not cancelled or retried). */
function stillCurrent(surfaceKey: string, clientRequestId: string): boolean {
  const stage = readStagedSandbox(surfaceKey);
  return (
    stage !== null &&
    stage.phase === "creating" &&
    stage.clientRequestId === clientRequestId &&
    pendingSandboxStageRunAllowed(surfaceKey)
  );
}

function report(
  surfaceKey: string,
  step: StagedSandboxStep,
  now: number,
): void {
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null || stage.step === step) return;
  useStagedSandboxStore.getState().report(surfaceKey, { step, stepAt: now });
}

function fail(surfaceKey: string, failure: StagedSandboxFailure): void {
  useStagedSandboxStore.getState().report(surfaceKey, { failure });
  // A create refused, or a new sandbox that failed, spent its saved terminal
  // request: the next press saves a new one.
  const stage = readStagedSandbox(surfaceKey);
  if (stage !== null && stagedCreateNeedsFreshKey(stage))
    retireTerminalRequest(surfaceKey, stage);
}

/**
 * A terminal run that could not hold its saved request creates nothing. Its
 * press ends with the key the stage had before it and says it couldn't
 * start; pressing Open terminal again asks again.
 */
function declineTerminalPress(
  terminal: TerminalPress,
  clientRequestId: string | null,
  before: StagedSandbox,
  unproven: boolean,
): void {
  const { surfaceKey } = terminal;
  if (readStagedSandbox(surfaceKey)?.clientRequestId !== clientRequestId)
    return;
  useStagedSandboxStore.getState().report(surfaceKey, {
    phase: "staged",
    clientRequestId: unproven ? clientRequestId : before.clientRequestId,
    failure: {
      kind: "refused",
      message: couldntStartLine(before.target.name),
      freshCreateKey: unproven || stagedCreateNeedsFreshKey(before),
    },
  });
}

/**
 * Just before a create goes out: the saved terminal request is still this
 * run's. If another request took its place, the press is declined.
 */
function terminalRequestHeldAtDispatch(run: StagedRun): boolean {
  const { terminal, surfaceKey, clientRequestId } = run;
  if (terminal === null) return true;
  const stage = readStagedSandbox(surfaceKey);
  const anchor =
    stage === null
      ? terminal.anchor
      : (terminalRequestRetireAnchor(surfaceKey, stage) ?? terminal.anchor);
  if (
    readTerminalRequest(terminal.userId, anchor)?.clientRequestId ===
    clientRequestId
  )
    return true;
  if (stage !== null)
    declineTerminalPress(
      { ...terminal, anchor },
      clientRequestId,
      stage,
      false,
    );
  return false;
}

/** What the surface's send adds to the create. */
export interface StagedRunRequest {
  /** The task the action belongs to; `null` before one exists. */
  readonly taskId: string | null;
  /**
   * Takes up a run a reload stopped, keeping its step and times; `false` for
   * a send, Keep waiting or Retry, which start the wait again.
   */
  readonly resume: boolean;
}

/** Which run a step belongs to, and what its create adds. */
interface StagedRun extends StagedRunRequest {
  readonly surfaceKey: string;
  readonly clientRequestId: string;
  readonly session: SandboxSession;
  readonly environmentId: string | null;
  /** The saved terminal request the run holds, or `null` when it keeps none. */
  readonly terminal: TerminalPress | null;
}

/** Reuses a created sandbox and retries its wake before considering a create. */
async function startStagedRun(
  run: StagedRun,
  stage: StagedSandbox,
  fresh: boolean,
  deps: StagedSandboxRunDeps,
): Promise<StartedSandbox | null> {
  const made = sandboxAlreadyMade(stage, fresh, run.resume);
  if (made === null) {
    // Replay the original task, including no task, whenever we keep a key.
    const original =
      !fresh && stage.createTaskId !== undefined
        ? { ...run, taskId: stage.createTaskId }
        : run;
    return startTarget(original, stage.target, deps);
  }
  if (
    stage.target.kind === "new" &&
    !recordPendingSandboxStageCreated(run.surfaceKey, made.sandboxId)
  )
    return null;
  if (
    stage.failure?.kind === "failed" &&
    stage.failure.code === "wake" &&
    !(await wakeCurrentStage(run, made.hostId, deps, null))
  ) {
    return null;
  }
  return made;
}

/** The stage is still creating this exact target for this request. */
function creatingStageHolds(
  stage: StagedSandbox | null,
  clientRequestId: string,
  target: StagedSandboxTarget,
): boolean {
  return (
    stage !== null &&
    stage.phase === "creating" &&
    stage.clientRequestId === clientRequestId &&
    stage.target === target
  );
}

async function startTarget(
  run: StagedRun,
  target: StagedSandboxTarget,
  deps: StagedSandboxRunDeps,
): Promise<StartedSandbox | null> {
  const { surfaceKey, clientRequestId, taskId, environmentId } = run;
  if (target.kind === "existing") {
    if (!(await wakeCurrentStage(run, target.hostId, deps, target.sandboxId))) {
      return null;
    }
    return {
      sandboxId: target.sandboxId,
      hostId: target.hostId,
      missingRowAfter: null,
    };
  }
  if (
    !creatingStageHolds(readStagedSandbox(surfaceKey), clientRequestId, target)
  )
    return null;
  // Give an older persisted blank stage one name, retained across retries.
  const name = stagedSandboxName(target.name);
  if (name !== target.name) {
    const named = { ...target, name };
    useStagedSandboxStore.getState().setTarget(surfaceKey, named);
    if (
      !creatingStageHolds(readStagedSandbox(surfaceKey), clientRequestId, named)
    )
      return null;
  }
  const request = stagedSandboxCreateRequest(
    target.shape,
    name,
    environmentId,
    taskId,
    clientRequestId,
  );
  if (holdPendingSandboxStageObservation(surfaceKey) === null) return null;
  const pendingId = pendingSendIdOfSurfaceKey(surfaceKey);
  markSandboxCreate(pendingId, "boundary");
  const { result, missingRowAfter } = await createSandbox(run, request, deps);
  const createAnsweredAt = deps.now();
  markSandboxCreate(pendingId, "answered");
  finishSandboxCreateTiming(pendingId);
  if (!stillCurrent(surfaceKey, clientRequestId)) {
    if (result.kind === "ok") keepCancelledCreate(run, result.accepted);
    return null;
  }
  if (result.kind !== "ok") {
    fail(
      surfaceKey,
      createFailure(
        result,
        target.configuration.kind === "team"
          ? target.configuration.teamName
          : null,
      ),
    );
    return null;
  }
  const { sandboxId, hostId } = result.accepted;
  if (!recordPendingSandboxStageCreated(surfaceKey, sandboxId)) return null;
  useStagedSandboxStore.getState().report(surfaceKey, {
    createdSandboxId: sandboxId,
    createdHostId: hostId,
    rateLimit: result.accepted.sandbox.rateLimit ?? null,
    step: "booting",
    stepAt: deps.now(),
  });
  const started = { sandboxId, hostId, missingRowAfter };
  return isNewSend(run)
    ? { ...started, newSend: new NewSandboxStart(deps.now, createAnsweredAt) }
    : started;
}

function isNewSend(run: StagedRun): boolean {
  const stage = readStagedSandbox(run.surfaceKey);
  return (
    !run.resume &&
    !isTaskTerminalSurface(run.surfaceKey) &&
    !!stage?.sendTaken &&
    !stage.openTerminal &&
    !stage.draftStart
  );
}

/**
 * The environment a create goes into: `null` for Personal (the caller's own),
 * the team's id, or `undefined` when the team's could not be read.
 */
async function environmentIdFor(
  target: Extract<StagedSandboxTarget, { kind: "new" }>,
  deps: StagedSandboxRunDeps,
): Promise<string | null | undefined> {
  if (target.configuration.kind === "personal") return null;
  const answer = await deps.queryClient
    .fetchQuery(
      teamEnvironmentQueryOptions(
        deps.auth,
        deps.userId,
        target.configuration.teamId,
        true,
      ),
    )
    .catch(() => null);
  return answer !== null && answer.kind === "ok"
    ? answer.environmentId
    : undefined;
}

// The composer and the held send have independent lifetimes. Keep the
// dispatched answer across the handoff, even if it beats the pending driver.
// A reload has only the persisted key and replays the original request.
const draftCreates = new Map<
  string,
  {
    readonly session: SandboxSession;
    readonly request: SandboxCreateRequest;
    readonly answer: Promise<SandboxCreateFetchResult>;
  }
>();

function rememberDraftCreate(
  run: StagedRun,
  request: SandboxCreateRequest,
  answer: Promise<SandboxCreateFetchResult>,
): void {
  const { clientRequestId, session, surfaceKey } = run;
  const entry = { session, request, answer };
  draftCreates.set(clientRequestId, entry);
  let owner = surfaceKey;
  const unsubscribe = useStagedSandboxStore.subscribe(({ bySurface }) => {
    if (bySurface[owner] === undefined) {
      const next = Object.keys(bySurface).find(
        (key) =>
          (key === surfaceKey || key.startsWith(PENDING_SEND_SURFACE_PREFIX)) &&
          bySurface[key]?.clientRequestId === clientRequestId,
      );
      if (next !== undefined) owner = next;
    }
    const live = bySurface[owner];
    if (
      live?.clientRequestId === clientRequestId &&
      live.createdSandboxId === null &&
      live.failure === null &&
      live.phase === "creating" &&
      draftCreates.get(clientRequestId) === entry
    )
      return;
    unsubscribe();
    if (draftCreates.get(clientRequestId) === entry)
      draftCreates.delete(clientRequestId);
  });
}

/**
 * The create, as the app's create mutation runs it (`useSandboxCreate`):
 * keyed, and refreshing the directory and the lists once it settles, a
 * refusal included, since a `502 provider_failed` leaves a `failed` row.
 * The answer comes back as the fetch result; the line words a refusal. A
 * request that threw (the desktop bridge refusing it) reads as a create that
 * could not be confirmed, so the line stops instead of waiting forever.
 */
function createSandbox(
  run: StagedRun,
  request: SandboxCreateRequest,
  deps: StagedSandboxRunDeps,
): Promise<{ result: SandboxCreateFetchResult; missingRowAfter: number }> {
  const { auth, directory, queryClient } = deps;
  let missingRowAfter = 0;
  const observer = new QueryMutationObserver<SandboxCreateFetchResult>(
    queryClient,
    {
      mutationKey: sandboxMutationKeys.create(deps.userId),
      mutationFn: async () => {
        if (
          !stillCurrent(run.surfaceKey, run.clientRequestId) ||
          !sandboxSessionCurrent(run.session, auth) ||
          !terminalRequestHeldAtDispatch(run)
        ) {
          return {
            kind: "network-error",
            detail: "stage superseded",
          };
        }
        let result: SandboxCreateFetchResult;
        const pendingId = pendingSendIdOfSurfaceKey(run.surfaceKey);
        markSandboxCreate(pendingId, "issued");
        const draft =
          pendingId === null
            ? undefined
            : draftCreates.get(run.clientRequestId);
        if (draft !== undefined) {
          if (
            !sandboxSessionCurrent(draft.session, auth) ||
            !jsonValuesEqual(draft.request, request)
          )
            return { kind: "network-error", detail: "draft start changed" };
          result = await draft.answer;
        } else if (isComposerPickSurface(run.surfaceKey)) {
          const stage = readStagedSandbox(run.surfaceKey);
          // A returned key may already be in use. Its answer can be shared
          // with Send, but cancellation cannot claim it for cleanup.
          const answer =
            stage?.keptCreateRequestId === run.clientRequestId
              ? auth.createSandbox(request)
              : retainCreateForCleanup(run, request, deps);
          if (stage !== null && preparingDraft(stage))
            rememberDraftCreate(run, request, answer);
          result = await answer;
        } else result = await auth.createSandbox(request);
        if (result.kind === "ok") missingRowAfter = sandboxListReadBoundary();
        return result;
      },
      onSettled: (result) => {
        if (!sandboxSessionCurrent(run.session, auth)) return;
        void directory.refresh();
        void invalidateListAfterMutation(queryClient, {
          queryKey: authQueryKeys.registeredHostsAll(),
        });
        if (
          result !== undefined &&
          result.kind === "refused" &&
          result.code === SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND
        ) {
          void queryClient.invalidateQueries({
            queryKey: sandboxQueryKeys.teamEnvironmentAll(),
          });
        }
      },
    },
  );
  // Subscribed for the mutation's life, so the cache can collect it once it
  // settles.
  const unsubscribe = observer.subscribe(() => undefined);
  return observer
    .mutate()
    .catch((error: unknown): SandboxCreateFetchResult => ({
      kind: "network-error",
      detail: error instanceof Error ? error.message : String(error),
    }))
    .then((result) => ({ result, missingRowAfter }))
    .finally(unsubscribe);
}

/** Only a never-used draft can authorize a Stop before the answer arrives. */
function retainCreateForCleanup(
  { surfaceKey, clientRequestId, session }: StagedRun,
  request: SandboxCreateRequest,
  deps: StagedSandboxRunDeps,
): Promise<SandboxCreateFetchResult> {
  const stage = readStagedSandbox(surfaceKey);
  const early = stage !== null && preparingDraft(stage);
  const cleanupOwner =
    deps.auth.getStagedCreateCleanupOwner?.(session.userId) ?? null;
  const currentForCleanup = (signingOut: boolean): boolean =>
    sandboxSessionCurrent(session, deps.auth) ||
    (signingOut &&
      cleanupOwner !== null &&
      settledForStartingAccount(session) &&
      deps.auth.getStagedCreateCleanupOwner?.(session.userId) === cleanupOwner);
  const observe = trackStagedCreate(
    surfaceKey,
    clientRequestId,
    (reason, created) => {
      const signingOut = reason.kind === "sign-out";
      if (reason.kind === "pick" && reason.pickedHostId === created.hostId)
        return;
      const { sandboxId, hostId, state } = created;
      const orphaned = () =>
        currentForCleanup(signingOut) &&
        !sandboxPickedForUse(sandboxId, hostId);
      if (!orphaned()) return;
      if (signingOut) {
        const cached = deps.queryClient.getQueryData(
          sandboxListQueryOptions(deps.auth, deps.userId, true).queryKey,
        );
        const row = cached?.sandboxes.find((item) => item.id === sandboxId);
        if ((row?.state ?? state) !== "awake") return;
      }
      if (early && !signingOut) {
        const budget = stage.createAttempt?.budgetMs ?? STAGED_CREATE_BUDGET_MS;
        return () => stopUnusedDraft(created, deps, orphaned, budget);
      }
      return () => stopOrphan(sandboxId, deps, orphaned, signingOut);
    },
  );
  return deps.auth.createSandbox(request).then((answer) => {
    if (answer.kind === "ok") {
      const { sandboxId, hostId, sandbox } = answer.accepted;
      observe?.({ sandboxId, hostId, state: sandbox.state });
    } else if (answer.createdSandbox !== undefined) {
      observe?.({ ...answer.createdSandbox, state: undefined });
    }
    return answer;
  });
}

/** Stop is admitted only while awake. Never follow a subsequent wake. */
async function stopUnusedDraft(
  {
    sandboxId,
    hostId,
  }: { readonly sandboxId: string; readonly hostId: string },
  deps: StagedSandboxRunDeps,
  unused: () => boolean,
  budgetMs: number,
): Promise<void> {
  const until = deps.now() + budgetMs;
  while (unused() && deps.now() < until) {
    const answer = await deps.queryClient
      .fetchQuery({
        ...sandboxRowQueryOptions(deps.auth, deps.userId, sandboxId, true),
        staleTime: 0,
      })
      .catch(() => null);
    const row = answer?.row;
    if (row !== undefined && row !== null) {
      if (
        row.hostId !== hostId ||
        row.id !== sandboxId ||
        row.wakeOperationId !== undefined
      )
        return;
      if (row.state === "awake")
        return stopOrphan(sandboxId, deps, unused, false);
      if (row.state !== "creating") return;
    }
    await deps.sleep(POLL_INTERVAL_MS);
  }
}

function isComposerPickSurface(surfaceKey: string): boolean {
  return (
    isWindowComposerSurfaceKey(surfaceKey) ||
    landingDraftIdOfOwnSurfaceKey(surfaceKey) !== null ||
    surfaceKey.startsWith(surfaceHostKey("new-conversation", "")) ||
    isTaskTerminalSurface(surfaceKey)
  );
}

function sandboxPickedForUse(sandboxId: string, hostId: string): boolean {
  return (
    Object.values(useSurfaceHostSelectionStore.getState().selections).includes(
      hostId,
    ) ||
    Object.values(useStagedSandboxStore.getState().bySurface).some(
      (stage) =>
        stage?.target.kind === "existing" &&
        stage.target.sandboxId === sandboxId,
    )
  );
}

/** A create failure's line and the verdict to persist with it. */
export function createFailure(
  failure: SandboxControlFailure,
  teamName: string | null,
): StagedSandboxFailure {
  return {
    ...createFailureForLine(failure, teamName),
    freshCreateKey: createAnswerNeedsFreshKey(failure),
  };
}

function createFailureForLine(
  failure: SandboxControlFailure,
  teamName: string | null,
): StagedSandboxFailure {
  if (failure.kind === "refused") {
    if (failure.code === SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT) {
      return failure.reason === "unverified"
        ? { kind: "unverified" }
        : {
            kind: "credits",
            shortfallMc: failure.shortfallMc,
            creditSource: failure.creditSource ?? null,
          };
    }
    if (failure.code === SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED) {
      return { kind: "shape" };
    }
    if (failure.code === SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE) {
      return { kind: "unavailable" };
    }
  }
  if (failure.kind === "network-error") return { kind: "unverified" };
  return {
    kind: "refused",
    message: sandboxCreateFailureMessage(failure, teamName),
  };
}

/**
 * A failed row's Retry and team setup use the same create answer verdict as
 * a stage. Any other error keeps the key available to rejoin an earlier create.
 */
export function createErrorNeedsFreshKey(error: Error): boolean {
  return (
    error instanceof SandboxCreateError &&
    error.failure !== null &&
    createAnswerNeedsFreshKey(error.failure)
  );
}

interface SandboxSettlement {
  readonly lifetime: AccountWriteLifetime;
  readonly surfaceKey: string;
  readonly clientRequestId: string;
  readonly started: StartedSandbox;
  readonly deps: StagedSandboxRunDeps;
}

/**
 * A Cancel pressed while the create was on its way leaves the stage `staged`
 * under the same key: it keeps the sandbox the server accepted, as a Cancel
 * after the answer does, so the next send names it again and a release
 * stops it.
 */
function keepCancelledCreate(
  run: StagedRun,
  accepted: { readonly sandboxId: string; readonly hostId: string },
): void {
  const stage = readStagedSandbox(run.surfaceKey);
  if (
    stage === null ||
    stage.phase !== "staged" ||
    stage.clientRequestId !== run.clientRequestId
  )
    return;
  useStagedSandboxStore.getState().report(run.surfaceKey, {
    createdSandboxId: accepted.sandboxId,
    createdHostId: accepted.hostId,
  });
}

/** The short pause running for each query client, whose runs read one list. */
const awakePauses = new WeakMap<QueryClient, Promise<void>>();

/**
 * Runs in the short pause share it: they look again together, and the list
 * query joins reads made together into one request.
 */
function awakePause(deps: StagedSandboxRunDeps, ms: number): Promise<void> {
  const running = awakePauses.get(deps.queryClient);
  if (running !== undefined) return running;
  const pause = deps.sleep(ms).finally(() => {
    awakePauses.delete(deps.queryClient);
  });
  awakePauses.set(deps.queryClient, pause);
  return pause;
}

/** `applying` starts at the first list read that shows the sandbox awake. */
function wokeWithin(
  surfaceKey: string,
  now: number,
  windowMs: number,
): boolean {
  const stage = readStagedSandbox(surfaceKey);
  if (stage?.step !== "applying" || stage.stepAt === null) return false;
  const age = now - stage.stepAt;
  return age >= 0 && age < windowMs;
}

type PollReason = "host" | "waiting" | "settings";

/** The pause after each of one wait's rounds: short at first once awake. */
function roundPause(
  surfaceKey: string,
  deps: StagedSandboxRunDeps,
): (round: PollReason) => Promise<void> {
  let awakeRounds = 0;
  return (round) => {
    const now = deps.now();
    if (
      awakeRounds < AWAKE_POLL_ROUNDS &&
      wokeWithin(surfaceKey, now, AWAKE_POLL_WINDOW_MS)
    ) {
      awakeRounds += 1;
      return awakePause(deps, AWAKE_POLL_INTERVAL_MS);
    }
    if (
      round === "settings" &&
      isDocumentVisible() &&
      wokeWithin(surfaceKey, now, SETTINGS_POLL_WINDOW_MS)
    )
      return awakePause(deps, SETTINGS_POLL_INTERVAL_MS);
    return deps.sleep(POLL_INTERVAL_MS);
  };
}

/**
 * A refresh driven by the row can finish before the round starts waiting.
 * Once we reached settings, that check owns its bounded registration retries.
 */
function watchForReturn({ started, deps }: SandboxSettlement) {
  const { hostId } = started;
  const epoch = setup.readHostRegistrationEpoch(hostId);
  const offline = setup.setupFor(hostId)?.proof === null;
  return (reason: PollReason) =>
    reason === "host" &&
    ((offline && !!setup.setupFor(hostId)?.proof) ||
      (setup.readHostRegistrationEpoch(hostId) !== epoch &&
        dialableHostEndpoint(deps.directory.findById(hostId)) !== null));
}

/**
 * A directory refresh or a mounted reader can see progress between polls.
 * Use it only to bring forward the next round. The run still needs its own
 * current row and settings receipt on the same registration.
 */
async function waitForProgress(
  { started, deps }: SandboxSettlement,
  poll: Promise<void | RowTrigger>,
): Promise<RowTrigger> {
  const { hostId, sandboxId } = started;
  const progress = Promise.withResolvers<RowTrigger>();
  const unregister = setup.subscribeHostRegistration(hostId, () => {
    if (dialableHostEndpoint(deps.directory.findById(hostId)) !== null)
      progress.resolve("registration");
  });
  const stopSetup = setup.useSetupAfter.subscribe((current, previous) => {
    const before = previous.get(hostId);
    const after = current.get(hostId);
    if (before?.proof === null && after?.proof)
      progress.resolve("registration");
    if (after?.report?.id === sandboxId && after.stamp !== before?.stamp)
      progress.resolve("stamp");
  });
  const queryKey = hostQueryKeys.methodScope(hostId, "environment.status");
  const stopSettings = deps.queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      event.query.getObserversCount() > 0 &&
      matchQuery({ queryKey }, event.query)
    )
      progress.resolve("status");
  });
  try {
    return (await Promise.race([poll, progress.promise])) ?? "sleep";
  } finally {
    unregister();
    stopSetup();
    stopSettings();
  }
}

/**
 * Waits for the sandbox to be ready for the handoff, reporting each step.
 * Cancellation ends the wait, and its budget ends with a failure on the line.
 */
async function settle(
  input: SandboxSettlement,
  budgetFrom: number,
  budget: RunBudget,
): Promise<void> {
  const { surfaceKey, clientRequestId, deps } = input;
  let trigger: RowTrigger = "initial";
  const savedWake = readStagedSandbox(surfaceKey)?.wakeOperationId;
  const renew = deps.auth.supportsCapacityWait?.()
    ? sandboxWakeRenewal()
    : null;
  // A reloaded wake may have already outlasted the original Create deadline.
  const resumingWake = typeof savedWake === "string" && renew !== null;
  // Read on each turn: a late catalogue answer can raise the budget.
  let from = resumingWake ? deps.now() : budgetFrom;
  const pause = roundPause(surfaceKey, deps);
  setup.observeHostDirectory(deps.directory);
  const arrival = watchArrival(input);
  try {
    while (deps.now() < from + budget.ms) {
      if (!stillCurrent(surfaceKey, clientRequestId)) return;
      const returned = watchForReturn(input);
      const row = await readRow(input, trigger, arrival);
      if (!stillCurrent(surfaceKey, clientRequestId)) return;
      if (renew?.(row)) {
        from = deps.now();
      }
      const settled = await settleRow(input, row, savedWake);
      if (settled === "finished") return;
      trigger = returned(settled)
        ? "registration"
        : await waitForProgress(
            input,
            arrival.race(row, () => pause(settled)),
          );
    }
  } finally {
    arrival.stop();
  }
  if (!stillCurrent(surfaceKey, clientRequestId)) return;
  fail(surfaceKey, {
    kind: "timed-out",
    step: readStagedSandbox(surfaceKey)?.step ?? "booting",
  });
}

interface ArrivalWatch {
  beginRead(trigger: RowTrigger): SandboxSingleRowAnswer | null;
  readonly dispatched: (sequence: number) => void;
  race(
    row: SandboxSummary | null | undefined,
    poll: () => Promise<void>,
  ): Promise<void | RowTrigger>;
  stop(): void;
}

/** A ring is an invalidation, never a lifecycle answer. Joining a fetch
 * already in progress cannot spend a ring that might be newer than it. */
function watchArrival(input: SandboxSettlement): ArrivalWatch {
  const { started, deps, surfaceKey } = input;
  let boundary: number | null = null;
  let immediate = false;
  let wake: (() => void) | null = null;
  const stop = readStagedSandbox(surfaceKey)?.sendTaken
    ? ringHoldsFor(deps.queryClient).watch(started.hostId, () => {
        if (!isDocumentVisible()) return;
        boundary = sandboxListReadBoundary();
        immediate = true;
        wake?.();
      })
    : null;
  const proof = started.newSend ? watchProof(input) : null;
  return {
    beginRead(trigger) {
      wake = null;
      immediate = false;
      return proof?.take(trigger) ?? null;
    },
    dispatched(sequence) {
      // A failed fresh single still spent the ring, even if its fallback
      // joins an older list. Purely pre-ring work leaves one follow-up.
      if (boundary === null) return;
      if (sequence > boundary) boundary = null;
      immediate = boundary !== null;
    },
    race(
      row: SandboxSummary | null | undefined,
      poll: () => Promise<void>,
    ): Promise<void | RowTrigger> {
      if (!stop || (row?.state === "awake" && setup.admitted(row)))
        return poll();
      if (immediate && isDocumentVisible()) return Promise.resolve("recovered");
      const ring = Promise.withResolvers<RowTrigger>();
      wake = () => ring.resolve("recovered");
      const ordinary = poll();
      const extra = proof?.listen();
      return Promise.race(
        extra ? [ordinary, ring.promise, extra] : [ordinary, ring.promise],
      );
    },
    stop() {
      stop?.();
      proof?.stop();
    },
  };
}

function proofRow(
  answer: SandboxSingleRowAnswer | null | undefined,
  started: StartedSandbox,
) {
  if (
    !answer ||
    answer.kind !== "row" ||
    answer.sequence === null ||
    answer.sequence <= (started.missingRowAfter ?? -1)
  )
    return null;
  const row = answer.row;
  return row && row.id === started.sandboxId && row.hostId === started.hostId
    ? row
    : null;
}

function endsProbeWindow(row: SandboxSummary) {
  return (
    row.phase === "ready" ||
    row.frozen ||
    row.capacityWait ||
    row.rateLimit ||
    row.guestConfigured === false ||
    settleVerdict(row)?.kind === "failure"
  );
}

/** The ordinary round owns its deadline. Probe only between rounds and
 * let that same deadline win even if a single is still on the wire. */
function watchProof({
  started,
  deps,
  surfaceKey,
  clientRequestId,
}: SandboxSettlement) {
  const { queryClient: client, auth, userId } = deps;
  const { sandboxId, hostId } = started;
  const { queryKey } = sandboxRowQueryOptions(auth, userId, sandboxId, true);
  let until: number | null = null;
  let timer: number | null = null;
  let waiting: PromiseWithResolvers<RowTrigger> | null = null;
  let sequence: number | null = null;
  let progress: SandboxSingleRowAnswer | null = null;
  let probing = false;

  function clearTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }
  function schedule() {
    clearTimer();
    if (
      !waiting ||
      until === null ||
      performance.now() + PROOF_POLL.interval > until ||
      !isDocumentVisible()
    )
      return;
    timer = window.setTimeout(() => void probe(), PROOF_POLL.interval);
  }
  async function probe() {
    timer = null;
    const round = waiting;
    const current = () =>
      waiting === round &&
      isDocumentVisible() &&
      stillCurrent(surfaceKey, clientRequestId);
    if (!round || until === null || performance.now() > until || !current())
      return;
    if (probing || client.getQueryState(queryKey)?.fetchStatus === "fetching")
      return;
    probing = true;
    const answer = await probeSandboxRow(
      { client, auth, userId, sandboxId, hostId, current },
      (sent) => {
        sequence = sent;
      },
    );
    probing = false;
    if (!answer && waiting === round) {
      until = 0;
      clearTimer();
    }
  }
  const off = client.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      !matchQuery({ queryKey, exact: true }, event.query)
    )
      return;
    const answer = client.getQueryData(queryKey);
    const row = proofRow(answer, started);
    if (!row || !answer) return;
    if (endsProbeWindow(row)) {
      until = 0;
      if (answer.sequence === sequence && waiting) {
        progress = answer;
        waiting.resolve("probe");
      }
    } else if (
      until === null &&
      row.phase !== null &&
      ["proving", "attaching", "proxy-reachable"].includes(row.phase)
    ) {
      until = performance.now() + PROOF_POLL.window;
    }
    schedule();
  });
  function reset() {
    clearTimer();
    waiting = null;
    sequence = null;
    progress = null;
  }
  return {
    listen() {
      if (until !== null && performance.now() >= until) return null;
      waiting = Promise.withResolvers<RowTrigger>();
      schedule();
      return waiting.promise;
    },
    take(trigger: RowTrigger) {
      const answer =
        trigger === "probe" || trigger === "stamp" ? progress : null;
      reset();
      return answer &&
        client.getQueryData(queryKey)?.sequence === answer.sequence
        ? answer
        : null;
    },
    stop() {
      reset();
      off();
    },
  };
}

/** A retained sandbox can be in a wake even when its original pick was New. */
function recordWakeObservation(
  surfaceKey: string,
  row: SandboxSummary | null,
  deps: StagedSandboxRunDeps,
): boolean {
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) return false;
  if (
    row?.wakeOperationId !== undefined &&
    typeof stage.wakeOperationId === "string" &&
    stage.wakeOperationId !== row.wakeOperationId
  ) {
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return false;
  }
  const active = row?.state === "starting" || row?.state === "resuming";
  const wakeOperationId = active ? row.wakeOperationId : undefined;
  useStagedSandboxStore.getState().report(surfaceKey, {
    rateLimit: row?.rateLimit ?? null,
    ...(wakeOperationId === undefined ? {} : { wakeOperationId }),
    ...(wakeOperationId !== undefined && stage.step === "creating"
      ? { step: "booting", stepAt: deps.now() }
      : {}),
  });
  return true;
}

function stageCanWake(surfaceKey: string): boolean {
  const stage = readStagedSandbox(surfaceKey);
  return (
    stage?.step === "creating" && typeof stage.wakeOperationId !== "string"
  );
}

/** Applies one fresh lifecycle answer, waking retained sandboxes before handoff. */
async function settleRow(
  input: SandboxSettlement,
  row: SandboxSummary | null | undefined,
  savedWake: string | null | undefined,
): Promise<PollReason | "finished"> {
  const { surfaceKey, started, deps } = input;
  if (row !== undefined && !recordWakeObservation(surfaceKey, row, deps))
    return "finished";
  if (row?.state === "suspended" || row?.state === "stopped") {
    // A run wakes once, for the person's action that started it: only at
    // `creating` has it not woken anything yet, which is how Cancel retains
    // an already-created sandbox after it rested. Any later rest is the
    // sandbox's, or someone's Suspend, and a reload keeps the step it found
    // and is nobody's gesture: the stage records the rest, its send goes
    // back, and a composer stages it to wake on the next one.
    if (!stageCanWake(surfaceKey)) {
      // A wake first observed during this run cannot explain a prior cancellation.
      const detail = row.failureCode;
      const cancelled =
        typeof savedWake === "string" &&
        row.wakeOperationId === savedWake &&
        detail === SANDBOX_CAPACITY_WAIT_CANCELLED;
      fail(
        surfaceKey,
        cancelled
          ? stagedWakeFailure({ kind: "stopped", detail })
          : { kind: "rested" },
      );
      return "finished";
    }
    const awake = await wakeCurrentStage(input, started.hostId, deps, null);
    return awake ? "waiting" : "finished";
  }
  const verdict = row === undefined ? null : settleVerdict(row);
  if (verdict === null) return "host";
  if (verdict.kind === "failure") {
    fail(surfaceKey, verdict.failure);
    return "finished";
  }
  report(surfaceKey, "applying", deps.now());
  return settleRegistration(input);
}

function settleRegistration(input: SandboxSettlement) {
  const { started, deps } = input;
  const refreshed = refreshDirectoryPaced(deps.directory, deps.now());
  const initialEntry = deps.directory.findById(started.hostId);
  if (dialableHostEndpoint(initialEntry) === null) {
    started.newSend?.needsListing(deps.directory, refreshed, "registration");
    return "host" as const;
  }
  return settleSettings(input, initialEntry);
}

function matchingSetup(started: StartedSandbox) {
  const after = setup.setupFor(started.hostId);
  if (after?.stamp && after.report?.id === started.sandboxId) return after;
  started.newSend?.waitingForStamp();
  return null;
}

const MAX_IMMEDIATE_SETTINGS_REREADS = 3;

/** Carry the registration that issued the read alongside its answer. */
async function readRegisteredSettings(
  deps: StagedSandboxRunDeps,
  hostId: string,
  entry: HostDirectoryEntry | null,
) {
  const registration = setup.observeHostRegistration(hostId, entry);
  const settings = await deps.readSettings(hostId);
  return { registration, settings };
}

/**
 * A connected host must prove configuration delivery before its message is
 * handed off. `settings`: the host answered, and they are still applying.
 */
async function settleSettings(
  input: SandboxSettlement,
  initialEntry: HostDirectoryEntry | null,
): Promise<"waiting" | "settings" | "finished"> {
  const { surfaceKey, clientRequestId, started, deps } = input;
  let entry = initialEntry;
  for (
    let attempt = 0;
    attempt <= MAX_IMMEDIATE_SETTINGS_REREADS;
    attempt += 1
  ) {
    const after = matchingSetup(started);
    if (!after) return "waiting";
    const record = started.newSend?.beginSettingsCheck();
    const { registration, settings } = await readRegisteredSettings(
      deps,
      started.hostId,
      entry,
    );
    if (!stillCurrent(surfaceKey, clientRequestId)) return "finished";
    const nextEntry = deps.directory.findById(started.hostId);
    const nextRegistration = setup.observeHostRegistration(
      started.hostId,
      nextEntry,
    );
    if (setup.setupFor(started.hostId)?.stamp !== after.stamp) {
      record?.("stamp-changed");
      return "waiting";
    }
    if (dialableHostEndpoint(nextEntry) === null) {
      record?.("offline");
      return "waiting";
    }
    if (nextRegistration.epoch !== registration.epoch) {
      record?.("registration-changed");
      entry = nextEntry;
      continue;
    }
    // A registration can change in the next microtask. Consume the answer
    // in the same turn as the final registration and stage checks.
    return consumeSettings(input, after.proof, settings, record);
  }
  return "waiting";
}

function consumeSettings(
  input: SandboxSettlement,
  proof: WeakSet<object> | null,
  settings: EnvironmentStatusResponseV11 | "unsupported" | null,
  record: RecordSettingsCheck | undefined,
): "waiting" | "settings" | "finished" {
  if (settings === null) {
    record?.("unavailable");
    return "waiting";
  }
  if (settings === "unsupported") {
    record?.("unsupported");
    return handOffReadySandbox(input);
  }
  const { ready, failure } = sandboxSettingsReadiness(settings);
  if (failure !== null) {
    record?.("failed");
    const problem: StagedSandboxFailure = {
      kind: "settings",
      code: "SBX-0520",
      steps: failure,
    };
    proof?.add(problem);
    fail(input.surfaceKey, problem);
    return "finished";
  }
  record?.(ready ? "ready" : "applying");
  return ready ? handOffReadySandbox(input) : "settings";
}

function handOffReadySandbox(
  input: SandboxSettlement,
): "settings" | "finished" {
  const { surfaceKey, started, deps } = input;
  // Send will take the stage. On refusal recheck registration and settings
  // on the next round before pinning this host to the unsent draft.
  const stage = readStagedSandbox(surfaceKey);
  if (
    stage !== null &&
    preparingDraft(stage) &&
    stagedSandboxLineage(stage).draftSendChecks > 0
  )
    return "settings";
  report(surfaceKey, "delivering", deps.now());
  handOff(surfaceKey, started.hostId, deps, input.lifetime);
  if (started.newSend)
    recordStartTiming(readStagedSandbox(surfaceKey), started.newSend.timing);
  return "finished";
}

async function readOrdinaryRow(
  { started, deps }: SandboxSettlement,
  arrival: ArrivalWatch,
) {
  const options = sandboxRowQueryOptions(
    deps.auth,
    deps.userId,
    started.sandboxId,
    true,
  );
  const pending = deps.queryClient.fetchQuery({ ...options, staleTime: 0 });
  const stop = followSandboxDispatch(
    deps.queryClient,
    options.queryKey,
    arrival.dispatched,
  );
  // Invalidation can make this await adopt another dispatch. A revert can
  // erase the outcome, so also keep the original start or join evidence.
  try {
    const answer = await pending;
    if (answer && answer.sequence !== null) arrival.dispatched(answer.sequence);
    return answer;
  } catch (error) {
    const sequence = sandboxListFailureSequence(error);
    if (sequence !== null) arrival.dispatched(sequence);
    return undefined;
  } finally {
    stop();
  }
}

/**
 * Reads the sandbox's row, `null` when current evidence proves it absent,
 * or `undefined` when the evidence does not establish its state.
 */
async function readRow(
  input: SandboxSettlement,
  trigger: RowTrigger,
  arrival: ArrivalWatch,
): Promise<SandboxSummary | null | undefined> {
  const { started, deps, surfaceKey } = input;
  const before = readStagedSandbox(surfaceKey);
  const { sandboxId } = started;
  const probe = arrival.beginRead(trigger);
  const answer = probe ?? (await readOrdinaryRow(input, arrival));
  if (answer === null || answer === undefined) return undefined;
  const selected = selectNewestSandboxRowAnswer(
    sandboxId,
    answer,
    deps.queryClient.getQueryData(
      sandboxListQueryOptions(deps.auth, deps.userId, true).queryKey,
    ),
    sandboxListReadSentAt,
  );
  if (selected === null) return undefined;
  const { row, sentAt, sequence } = selected;
  if (
    row?.hostId === started.hostId &&
    setup.needsSetup(row) &&
    started.newSend?.awake(row, probe ? "probe" : trigger, selected.kind)
  ) {
    deps.directory.refreshAfterJoinedMiss(
      () =>
        stillCurrent(surfaceKey, input.clientRequestId) &&
        (setup.setupFor(started.hostId)?.proof === null ||
          dialableHostEndpoint(deps.directory.findById(started.hostId)) ===
            null),
    );
  }
  if (!rowAnswerIsCurrent(selected.kind, sequence, started, row)) {
    driveBeforeAdmission(input, before, row);
    return undefined;
  }
  const host = observedHost(row);
  const observation = {
    kind: "list",
    sentAt,
    mountedAt: 0,
    missingSandboxId: row === null ? sandboxId : undefined,
  } as const;
  if (
    row !== null &&
    !markPendingSandboxStageRowSeen(surfaceKey, sandboxId, observation)
  )
    return undefined;
  return pendingSandboxStageObservation(surfaceKey, host, observation) ===
    "unknown"
    ? undefined
    : row;
}

function observedHost(row: SandboxSummary | null) {
  let host: "awake" | "ended" | "resting" | "waking" = "waking";
  if (
    row === null ||
    row.state === "failed" ||
    row.state === "destroying" ||
    row.state === "destroyed"
  )
    host = "ended";
  else if (row.state === "awake") host = "awake";
  else if (row.state === "stopped" || row.state === "suspended")
    host = "resting";
  return host;
}

/**
 * Awake but not yet admitted: the line shows the woken sandbox while the run
 * drives it; nothing hands off.
 */
function driveBeforeAdmission(
  { surfaceKey, deps, started: { newSend } }: SandboxSettlement,
  before: StagedSandbox | null,
  row: SandboxSummary | null,
): void {
  const requestId = before?.clientRequestId;
  if (!before || !requestId || !stillCurrent(surfaceKey, requestId)) return;
  if (row?.hostId !== before.createdHostId || !setup.needsSetup(row)) return;
  report(surfaceKey, "applying", deps.now());
  // While the directory's last listing has this host offline, no report from
  // it is admitted, and only a newer listing lifts that. Nothing else asks
  // for one before the directory's own slow poll.
  if (setup.setupFor(row.hostId)?.proof === null) {
    const refreshed = refreshDirectoryPaced(deps.directory, deps.now());
    newSend?.needsListing(deps.directory, refreshed, "proof");
    return;
  }
  // A ready answer can predate the latest outage boundary. Even a new
  // listing cannot admit that answer. The runner still needs a fresh stamp.
  if (newSend && row.guestConfigured && row.phase === "ready") {
    if (dialableHostEndpoint(deps.directory.findById(row.hostId)) === null)
      newSend.needsListing(deps.directory, false, "registration");
    else newSend.waitingForStamp();
  }
}

function rowAnswerIsCurrent(
  sourceKind: "row" | "list",
  sequence: number | null,
  started: StartedSandbox,
  row: SandboxSummary | null,
): boolean {
  if (row) {
    if (row.hostId !== started.hostId) return false;
    return !setup.needsSetup(row) || setup.admitted(row);
  }
  if (sourceKind !== "list") return false;
  if (started.missingRowAfter === null) return true;
  return sequence !== null && sequence > started.missingRowAfter;
}

type SettleVerdict =
  | { readonly kind: "awake" }
  | { readonly kind: "failure"; readonly failure: StagedSandboxFailure };

/** What a row says about the wait, or `null` while it is on its way. */
export function settleVerdict(
  row: SandboxSummary | null,
): SettleVerdict | null {
  if (row === null) {
    return {
      kind: "failure",
      failure: { kind: "failed", code: "gone", step: "booting", gone: true },
    };
  }
  switch (row.state) {
    case "failed":
    case "destroying":
    case "destroyed":
      return {
        kind: "failure",
        failure: {
          kind: "failed",
          code: row.failureCode ?? row.state,
          step: "booting",
          gone: row.state === "destroyed",
        },
      };
    case "awake":
      if (row.frozen) {
        return {
          kind: "failure",
          failure: { kind: "credits", shortfallMc: null },
        };
      }
      return row.guestConfigured === false
        ? {
            kind: "failure",
            failure: {
              kind: "settings",
              code: row.failureCode ?? "settings",
              steps: { applied: [], notApplied: ["Sandbox setup"] },
            },
          }
        : { kind: "awake" };
    default:
      return null;
  }
}

/** Whether the person picked another host for what the draft now holds. */
function draftPickedOther(epicId: string, hostId: string): boolean {
  const draft =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  return (
    draft?.placedHost?.chosenBy === "person" &&
    draft.placedHost.hostId !== hostId &&
    isNewConversationDraftBegun(draft, signedInUserId())
  );
}

/**
 * The surface is pinned to the new host and the stage moves to `handoff`;
 * its pending driver delivers there, or its composer resubmits there. A
 * draft start prepares the workspace there without resubmitting. Any other
 * stage with no send to resubmit ends here, its terminal asked of the landing
 * panel if one was: one only an explicit terminal ask started, or one whose
 * sending draft is gone (its modal's tab or its start page closed meanwhile)
 * with no other send claiming it since. A setup draft's own stage pins the
 * window instead, which places that draft (`stagedSandboxPinSurfaceKey`). A
 * New bot draft whose host the person picked meanwhile stays there, unsent.
 */
function handOff(
  surfaceKey: string,
  hostId: string,
  deps: Pick<StagedSandboxRunDeps, "queryClient" | "windowSurfaceKey">,
  lifetime: AccountWriteLifetime,
): void {
  const pending = readStagedSandbox(surfaceKey);
  if (pending !== null && preparingDraft(pending)) {
    // A background create must not replace the computer of a newer draft.
    const draftId = landingDraftIdOfOwnSurfaceKey(surfaceKey);
    const active = useLandingDraftStore.getState().activeDraftId;
    if (
      !handoffOwnerLive(surfaceKey, pending.ownerId) ||
      (draftId !== null && active !== null && draftId !== active)
    ) {
      useStagedSandboxStore.getState().cancel(surfaceKey);
      return;
    }
  }
  const pinKey = stagedSandboxPinSurfaceKey(
    surfaceKey,
    deps.windowSurfaceKey(),
  );
  markStagedSandboxInUse(surfaceKey, hostId);
  retireTerminalRequest(surfaceKey, readStagedSandbox(surfaceKey));
  const epicId = newBotTaskOfStage(surfaceKey);
  const pickedSince = epicId !== null && draftPickedOther(epicId, hostId);
  applyAccountWrite(lifetime, () => {
    if (pickedSince) return;
    // The draft reads the pin only while it has no host of its own.
    if (epicId !== null)
      useNewConversationModalStore.getState().setPlacedHost(epicId, null);
    useSurfaceHostSelectionStore.getState().setSelection(pinKey, hostId);
  });
  const stage = readStagedSandbox(surfaceKey);
  if (
    stage !== null &&
    (pickedSince ||
      (!stage.sendTaken && !preparingDraft(stage)) ||
      !handoffOwnerLive(surfaceKey, stage.ownerId))
  ) {
    if (stage.openTerminal) {
      useLandingPanelStore.getState().requestTerminal(pinKey, hostId);
    }
    useStagedSandboxStore.getState().clear(surfaceKey);
    return;
  }
  if (stage === null) return;
  useStagedSandboxStore.getState().report(surfaceKey, {
    phase: "handoff",
    handedOffSandboxId: stage.createdSandboxId,
  });
  if (!stage.sendTaken) return;
  // A held message delivers on its own read of the settings, which would
  // otherwise repeat only at its next poll.
  void rereadMountedQueries(
    deps.queryClient,
    hostQueryKeys.methodScope(hostId, "environment.status"),
  );
}

/**
 * The deps of the last run on each landing draft's own stage, kept while the
 * key holds a stage: only a stage some run started can fail or name a
 * sandbox, and its release stops that sandbox with them.
 */
const ownStageDeps = new Map<
  string,
  SandboxSession & { readonly deps: StagedSandboxRunDeps }
>();

/**
 * A setup draft's own stage is drawn, with its Stop, only by that draft's
 * composer. Once the draft is gone (closed, or moved to another window) a
 * stage it leaves behind is released here, from whichever comes last, the
 * draft leaving or its run ending. While a run is on its way for the key
 * nothing is decided: a create it sent may still answer with a sandbox, even
 * after a Cancel, and every way the run ends calls this again. The entry is
 * removed, and a sandbox this stage created, which failed, stopped short or
 * was cancelled, is sent one stop, whatever it answers. One still starting
 * refuses it and rests on its own idle period, as any unused sandbox does. An
 * existing sandbox the stage only picked or woke is never stopped: it may
 * carry the person's other tasks. Nor is the one the stage handed to the
 * window (`handedOffSandboxId`), whatever its resubmit met, whatever phase a
 * Cancel or a rest left it in and wherever the window's pin points since:
 * once the window was given the sandbox, it can carry tasks the app cannot
 * see from here. A sandbox a later fresh create made under the same key was
 * never handed off, and is stopped.
 */
function releaseOrphanedOwnStage(surfaceKey: string): void {
  const draftId = landingDraftIdOfOwnSurfaceKey(surfaceKey);
  if (draftId === null) return;
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) {
    ownStageDeps.delete(surfaceKey);
    return;
  }
  if (
    ownStageDraftOpen(surfaceKey, draftId) ||
    stagedSandboxMoveInFlight(surfaceKey) ||
    stagedRunActive(surfaceKey) ||
    !ownStageReleasable(stage)
  )
    return;
  const createdSandboxId =
    stage.target.kind === "new" &&
    stage.createdSandboxId !== stage.handedOffSandboxId
      ? stage.createdSandboxId
      : null;
  const context = ownStageDeps.get(surfaceKey);
  const hostId = stage.createdHostId;
  useStagedSandboxStore.getState().clear(surfaceKey);
  ownStageDeps.delete(surfaceKey);
  if (createdSandboxId !== null && hostId !== null && context !== undefined)
    void stopOrphan(
      createdSandboxId,
      context.deps,
      () =>
        sandboxSessionCurrent(context, context.deps.auth) &&
        !sandboxPickedForUse(createdSandboxId, hostId),
      false,
    );
}

/**
 * Whether the release stands down: the draft's tab is open in this window,
 * its composer mounted or not. An open draft no composer holds is held here
 * with no mount, so its later close still reaches the release, and a later
 * mount draws the same entry.
 */
function ownStageDraftOpen(surfaceKey: string, draftId: string): boolean {
  if (!landingDraftOpen(draftId)) return false;
  if (!handoffOwnerLive(surfaceKey, draftId))
    holdHandoffOwner(surfaceKey, draftId, watchLandingDraftOpen(draftId))();
  return true;
}

/**
 * Whether a stage left this way is the release's to end: it is staged, or it
 * failed. Whether a run is still on its way is `stagedRunActive`'s to say.
 */
function ownStageReleasable(stage: StagedSandbox): boolean {
  return stage.phase === "staged" || stage.failure !== null;
}

/**
 * The stop, as the run's create goes (`createSandbox`): a mutation, under its
 * own key rather than `verb`, whose pending records the pending-send line
 * counts as its own Stop in flight. Once it settles, whatever the answer, it
 * refreshes what the line's Stop refreshes, for the account that sent it.
 */
function stopOrphan(
  sandboxId: string,
  deps: StagedSandboxRunDeps,
  eligible: () => boolean,
  signingOut: boolean,
): Promise<void> {
  const context = {
    userId: signedInUserId(),
    sessionGeneration: deps.auth.getAccountGeneration(),
  };
  const send = () =>
    deps.auth.runSandboxVerb(
      sandboxId,
      "stop",
      null,
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
    );
  const observer = new QueryMutationObserver<
    SandboxLifecycleVerbFetchResult | undefined,
    Error,
    Promise<SandboxLifecycleVerbFetchResult> | undefined
  >(deps.queryClient, {
    mutationKey: sandboxMutationKeys.releaseStop(sandboxId),
    networkMode: "always",
    retry: false,
    mutationFn: async (outgoing) => {
      if (outgoing !== undefined) return outgoing;
      if (eligible()) return send();
      return undefined;
    },
    onSettled: () => {
      if (
        settledForStartingAccount(context) &&
        deps.auth.getAccountGeneration() === context.sessionGeneration
      )
        refreshAfterStopSettled(deps);
    },
  });
  const unsubscribe = observer.subscribe(() => undefined);
  // The mutation schedules its function asynchronously. Send before that
  // boundary only when the outgoing account is about to lose its credentials.
  const outgoing = signingOut && eligible() ? send() : undefined;
  void outgoing?.catch(() => undefined);
  return observer
    .mutate(outgoing)
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(unsubscribe);
}

/**
 * What the line's Stop refreshes once its verb settles (`useSandboxVerb`):
 * the directory, the fleet, the host and sandbox lists, and the cost view,
 * since the burn moved. Settled, not success: a busy refusal puts a row a
 * list read may have cached as `stopping` back to `awake`.
 */
function refreshAfterStopSettled(deps: StagedSandboxRunDeps): void {
  void deps.directory.refresh();
  deps.refreshFleet();
  void invalidateListAfterMutation(deps.queryClient, {
    queryKey: authQueryKeys.registeredHostsAll(),
  });
  refreshSandboxCostQueries(deps.queryClient, sandboxQueryKeys.costsAll());
}

onHandoffOwnerGone((surfaceKey) => {
  releaseOrphanedOwnStage(surfaceKey);
});
