import type { SandboxWakeAnswer } from "./sandbox-wake";
import { takeWakeResend } from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import {
  restedWithoutEvidence,
  sandboxStartEvidence,
  wakeBaseline,
} from "./sandbox-start-evidence";
import {
  applyAccountWrite,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import { stageProviderForShape } from "@/lib/sandboxes/sandbox-stage-model";
import { sandboxReadinessContext } from "@/lib/sandboxes/sandbox-readiness";
import {
  MutationObserver as QueryMutationObserver,
  type QueryClient,
} from "@tanstack/react-query";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  createAnswerNeedsFreshKey,
  sandboxWakeCapacityRefusalMessage,
  type SandboxControlFailure,
  type SandboxLifecycleVerbFetchResult,
  type SandboxCreateFetchResult,
  WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
  wakeVerbFor,
  isSandboxAtRest,
  type SandboxWakeVerb,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED,
  type SandboxCreateRequest,
  type SandboxListResponse,
  type SandboxSummary,
  type SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import {
  pendingSandboxStageRunAllowed,
  holdPendingSandboxStageObservation,
  pendingSandboxStageObservation,
  recordPendingSandboxStageCreated,
  markPendingSandboxStageRowSeen,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { desktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import { notifySandboxDraftSaveFailed } from "@/lib/sandboxes/pending-stage-storage";
import { sandboxCreateFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { SandboxCreateError } from "@/hooks/sandboxes/use-sandbox-create-mutation";
import {
  sandboxListQueryOptions,
  readSandboxListForCheck,
  sandboxListReadBoundary,
  sandboxListReadSequence,
  sandboxListReadSentAt,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { teamEnvironmentQueryOptions } from "@/hooks/sandboxes/use-team-environment-query";
import { sandboxCatalogueQueryOptions } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import type { AuthService } from "@/lib/auth/auth-service";
import type { HostDirectoryService } from "@/lib/host";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";
import {
  sandboxSettingsFailed,
  sandboxSettingsReady,
  sandboxSettingsSteps,
} from "@traycer/protocol/host/sandbox-settings";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  landingDraftIdOfOwnSurfaceKey,
  stagedSandboxPinSurfaceKey,
  isWindowComposerSurfaceKey,
  surfaceHostKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  landingDraftOpen,
  watchLandingDraftOpen,
} from "@/stores/home/landing-draft-owner-watch";
import {
  handoffOwnerLive,
  holdHandoffOwner,
  onHandoffOwnerGone,
  markStagedSandboxInUse,
  trackStagedCreate,
  stagedSandboxMoveInFlight,
  stagedCreateKeySaved,
  commitPendingStageStart,
  restorePendingStageRetry,
  PENDING_SEND_SURFACE_PREFIX,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxFailure,
  type StagedSandboxStep,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

/**
 * The create's budget: the server's create forward is 300 s, so the wait
 * outlasts it. A wake has no deadline.
 */
export const STAGED_CREATE_BUDGET_MS = 360_000;
const STAGED_CREATE_FALLBACK_MS = {
  linux: STAGED_CREATE_BUDGET_MS,
  windows: WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
};
/** Past this the line reads "taking longer than usual". */
export const STAGED_TAKING_LONGER_MS = 90_000;
const POLL_INTERVAL_MS = 2_000;
/** An optional quote must not hold up the create if its shared read stalls. */
const CATALOGUE_PREFLIGHT_BUDGET_MS = 2_000;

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
    signal: AbortSignal,
  ) => Promise<boolean | SandboxWakeAnswer | null>;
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
const running = new Map<string, { readonly id: string; dispatched: boolean }>();

// Both observers see the same stage. A storage refresh gives them a new
// snapshot, and an explicit press can always retry the old one.
const refusedStarts = new WeakMap<StagedSandbox, PendingSandboxSend | null>();

function pendingSnapshot(surfaceKey: string): PendingSandboxSend | null {
  return surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)
    ? (usePendingSandboxSendStore.getState().sends[
        surfaceKey.slice(PENDING_SEND_SURFACE_PREFIX.length)
      ] ?? null)
    : null;
}

class StageProgressRefused extends Error {}

function parkRefusedRun(
  surfaceKey: string,
  stage: StagedSandbox,
  press: boolean,
): void {
  if (desktopUndeliveredSends()) return;
  refusedStarts.set(stage, pendingSnapshot(surfaceKey));
  if (press) notifySandboxDraftSaveFailed();
}

/** The observation and the stage describe the same attempt. A refused
 * update to either record must stop both automatic observers. */
function holdStageObservation(
  surfaceKey: string,
  clientRequestId: string,
): number {
  const boundary = holdPendingSandboxStageObservation(surfaceKey);
  if (
    boundary === null ||
    !commitPendingStageStart(surfaceKey, clientRequestId)
  )
    throw new StageProgressRefused();
  const run = running.get(surfaceKey);
  if (run?.id === clientRequestId) run.dispatched = true;
  return boundary;
}

function startAllowed(
  surfaceKey: string,
  stage: StagedSandbox,
  request: StagedRunRequest,
): boolean {
  return (
    (request.press === true ||
      refusedStarts.get(stage) !== pendingSnapshot(surfaceKey)) &&
    !stagedSandboxMoveInFlight(surfaceKey) &&
    pendingSandboxStageRunAllowed(surfaceKey)
  );
}

/**
 * The no-room sentence for an attempt's own refused wake, while its sandbox
 * still rests with that refusal's code. A code the row kept from an earlier
 * attempt does not speak for this one.
 */
export function wakeRefusalMessage(
  attemptFailureCode: string | undefined,
  row: SandboxSummary | null | undefined,
): string | null {
  if (
    attemptFailureCode === undefined ||
    (row?.state !== "stopped" && row?.state !== "suspended") ||
    row.failureCode !== attemptFailureCode
  ) {
    return null;
  }
  return sandboxWakeCapacityRefusalMessage(attemptFailureCode);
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

/** Whether a run in this window is driving the surface's stage. */
export function stagedRunActive(surfaceKey: string): boolean {
  return running.has(surfaceKey);
}

/**
 * Creates or wakes the staged sandbox and waits until it is awake, its
 * settings applied (`guestConfigured !== false`) and its host connected.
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
  const stage = readStagedSandbox(surfaceKey);
  if (
    stage === null ||
    stage.phase === "handoff" ||
    !startAllowed(surfaceKey, stage, request)
  )
    return;
  // A wake failure still names a usable sandbox, even when the original
  // pick was New. No retry of that wake may replace the sandbox or its key.
  const retryingWake =
    stage.failure?.kind === "failed" && stage.failure.code === "wake";
  const freshCreate = fresh && !retryingWake;
  if (
    !freshCreate &&
    stage.clientRequestId !== null &&
    running.get(surfaceKey)?.id === stage.clientRequestId
  ) {
    // The run this key drives is still on its way: a repeat joins it, and a
    // send after Cancel takes it up again (it is current once more), rather
    // than a second run racing it on the same key. Its step and times stay
    // as that run left them.
    if (stage.phase !== "creating") {
      useStagedSandboxStore.getState().rejoin(surfaceKey);
    }
    return;
  }
  await startRun(surfaceKey, stage, { ...request, freshCreate }, deps);
}

async function startRun(
  surfaceKey: string,
  stage: StagedSandbox,
  request: StagedRunRequest & { readonly freshCreate: boolean },
  deps: StagedSandboxRunDeps,
): Promise<void> {
  const { freshCreate } = request;
  const session: SandboxSession = {
    userId: signedInUserId(),
    lifetime: captureAccountWriteLifetime(),
    sessionGeneration: deps.auth.getAccountGeneration(),
  };
  const clientRequestId = useStagedSandboxStore
    .getState()
    .begin(surfaceKey, freshCreate, deps.now(), request.resume);
  if (clientRequestId === null) {
    parkRefusedRun(surfaceKey, stage, request.press === true);
    return;
  }
  const attempt = { id: clientRequestId, dispatched: false };
  running.set(surfaceKey, attempt);
  if (landingDraftIdOfOwnSurfaceKey(surfaceKey) !== null)
    ownStageDeps.set(surfaceKey, { deps, ...session });
  try {
    await drivePreparedRun(
      { surfaceKey, clientRequestId, session, ...request },
      stage,
      freshCreate,
      deps,
    );
  } catch (error) {
    if (
      !(error instanceof StageProgressRefused) &&
      (!surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX) ||
        stagedCreateKeySaved(surfaceKey, clientRequestId))
    )
      throw error;
    const current = readStagedSandbox(surfaceKey);
    if (current?.clientRequestId !== clientRequestId) return;
    if (!surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)) {
      // A superseded pick must not stay busy after its dispatch was refused.
      useStagedSandboxStore.getState().report(surfaceKey, {
        phase: "staged",
        sendTaken: false,
        openTerminal: false,
      });
    }
    // Park the stage the store now exposes: the report above replaced it.
    parkRefusedRun(
      surfaceKey,
      restorePendingStageRetry(
        surfaceKey,
        readStagedSandbox(surfaceKey) ?? current,
      ),
      request.press === true && !attempt.dispatched,
    );
  } finally {
    if (running.get(surfaceKey) === attempt) running.delete(surfaceKey);
    releaseOrphanedOwnStage(surfaceKey);
  }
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
  if (
    stage.target.kind === "new" &&
    stage.failure?.kind === "failed" &&
    stage.failure.code === "wake"
  ) {
    budgetFrom = deps.now();
    useStagedSandboxStore.getState().report(surfaceKey, {
      createAttempt: { budgetMs: prepared.budgetMs, startedAt: budgetFrom },
    });
  }
  await settle(
    {
      surfaceKey,
      clientRequestId,
      started,
      deps,
      session: run.session,
      resume: run.resume,
    },
    stage.target.kind === "existing" || started.checking ? null : budgetFrom,
    prepared.budgetMs,
  );
}

interface PreparedCreate {
  readonly environmentId: string | null;
  readonly budgetMs: number;
}

interface PreparedRun extends PreparedCreate {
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
      budgetMs: STAGED_CREATE_BUDGET_MS,
      startedAt: deps.now(),
    };
  }
  const attempt = fresh ? null : (stage.createAttempt ?? null);
  const fallbackBudgetMs = STAGED_CREATE_FALLBACK_MS[stage.target.shape.os];
  const prepared =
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
        };
  if (
    prepared === null ||
    !stillCurrent(run.surfaceKey, run.clientRequestId) ||
    !sandboxSessionCurrent(run.session, deps.auth)
  )
    return null;
  const startedAt = run.resume
    ? (attempt?.startedAt ?? stage.startedAt ?? deps.now())
    : deps.now();
  useStagedSandboxStore.getState().report(run.surfaceKey, {
    createAttempt: { budgetMs: prepared.budgetMs, startedAt },
  });
  return { ...prepared, startedAt };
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
    return { environmentId, budgetMs: retainedBudgetMs };
  let timer: number | null = null;
  const catalogue = await Promise.race([
    deps.queryClient.fetchQuery(
      sandboxCatalogueQueryOptions(
        deps.auth,
        deps.userId,
        true,
        sandboxReadinessContext(environmentId, target.shape),
      ),
    ),
    new Promise<null>((resolve) => {
      timer = window.setTimeout(
        () => resolve(null),
        CATALOGUE_PREFLIGHT_BUDGET_MS,
      );
    }),
  ])
    .catch(() => null)
    .finally(() => {
      if (timer !== null) window.clearTimeout(timer);
    });
  const entry =
    catalogue === null ? null : stageProviderForShape(catalogue, target.shape);
  return {
    environmentId,
    budgetMs: Math.max(fallbackBudgetMs, entry?.createBudgetMs ?? 0),
  };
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
    (stage.target.kind !== "new" &&
      !resume &&
      stage.failure?.kind !== "unconfirmed") ||
    stage.createdSandboxId === null ||
    stage.createdHostId === null
  ) {
    return null;
  }
  return {
    sandboxId: stage.createdSandboxId,
    hostId: stage.createdHostId,
    checking: stage.failure?.kind === "unconfirmed" ? stage.failure : null,
    missingRowAfter:
      stage.target.kind === "new" ? sandboxListReadBoundary() : null,
  };
}

type UnconfirmedWake = Extract<StagedSandboxFailure, { kind: "unconfirmed" }>;

interface StartedSandbox {
  checking: UnconfirmedWake | null;
  readonly sandboxId: string;
  readonly hostId: string;
  readonly missingRowAfter: number | null;
}

/** The original action survives a retry or reload with the stage. */
function stagedWakeGesture(stage: StagedSandbox): SandboxVerbGesture {
  return stage.openTerminal ? "open-terminal" : "send";
}

/** Reports a wake only for the current run, preserving its original action. */
async function wakeCurrentStage(
  surfaceKey: string,
  clientRequestId: string,
  { hostId, verb }: { hostId: string; verb: SandboxWakeVerb | null },
  deps: StagedSandboxRunDeps,
): Promise<boolean> {
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null || !stillCurrent(surfaceKey, clientRequestId))
    return false;
  report(surfaceKey, "booting", deps.now());
  const boundary = holdStageObservation(surfaceKey, clientRequestId);
  const listBoundary = sandboxListReadBoundary();
  const answered = await stageWake(
    { surfaceKey, clientRequestId, hostId, stage },
    deps,
  );
  if (answered === "left") return false;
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
      failedWake(failure, { gone, verb: sentWakeVerb(answered) ?? verb }),
    );
    return false;
  }
  // A list read still on its way predates the wake: the wait must not join
  // it, or its old row reads as a rest.
  await deps.queryClient.cancelQueries({
    queryKey: sandboxListQueryOptions(deps.auth, deps.userId, true).queryKey,
  });
  return true;
}

/** The send the wake began with was handed back, and no send took it up again. */
function sendReturned(surfaceKey: string, stage: StagedSandbox): boolean {
  const current = readStagedSandbox(surfaceKey);
  return (
    stage.sendTaken &&
    current !== null &&
    !current.sendTaken &&
    !current.openTerminal
  );
}

/**
 * A saved send owns its run across composer remounts. Losing the stage or
 * its dispatch authority ends only this caller's share of the wake. A Send
 * that takes the stage up again before that share has ended joins the wake
 * again: the abort ended the share, not the Send.
 */
async function stageWake(
  {
    surfaceKey,
    clientRequestId,
    hostId,
    stage,
  }: {
    surfaceKey: string;
    clientRequestId: string;
    hostId: string;
    stage: StagedSandbox;
  },
  deps: StagedSandboxRunDeps,
): Promise<boolean | SandboxWakeAnswer | null | "left"> {
  for (;;) {
    const controller = new AbortController();
    const release = (): void => {
      if (
        !stillCurrent(surfaceKey, clientRequestId) ||
        sendReturned(surfaceKey, stage)
      )
        controller.abort();
    };
    const stopStage = useStagedSandboxStore.subscribe(release);
    const stopPending = usePendingSandboxSendStore.subscribe(release);
    const answered = await deps
      .wake(hostId, stagedWakeGesture(stage), controller.signal)
      .catch(() => null)
      .finally(() => {
        stopStage();
        stopPending();
      });
    if (!stillCurrent(surfaceKey, clientRequestId)) return "left";
    if (!controller.signal.aborted) return answered;
    if (sendReturned(surfaceKey, stage)) {
      useStagedSandboxStore.getState().cancel(surfaceKey);
      return "left";
    }
  }
}

function stagedWakeFailure(
  answered: boolean | SandboxWakeAnswer | null,
): StagedSandboxFailure {
  if (answered !== null && typeof answered === "object") {
    if (answered.kind === "unconfirmed")
      return {
        kind: "unconfirmed",
        evidence: answered.evidence,
        previousAt: answered.previousAt,
        source: answered.source,
        resent: answered.resent,
      };
    if (answered.kind === "operation-failed")
      return {
        kind: "failed",
        code: "wake",
        step: "booting",
        evidence: answered.evidence,
        failureCode: answered.failureCode ?? undefined,
      };
    if (answered.kind === "rested") return { kind: "rested" };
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

/** The verb the shared wake sent or followed, read from its answer. */
function sentWakeVerb(
  answered: boolean | SandboxWakeAnswer | null,
): SandboxWakeVerb | null {
  if (answered === null || typeof answered !== "object") return null;
  if (answered.kind === "failed") return answered.verb ?? null;
  if (answered.kind !== "operation-failed") return null;
  const { verb } = answered.evidence;
  return verb === "start" || verb === "resume" ? verb : null;
}

/** A failed wake keeps the verb it sent, so its line names that verb. */
function failedWake(
  failure: StagedSandboxFailure,
  { gone, verb }: { gone: boolean; verb: SandboxWakeVerb | null },
): StagedSandboxFailure {
  if (failure.kind !== "failed") return failure;
  const named = verb === null ? failure : { ...failure, verb };
  return gone ? { ...named, gone } : named;
}

/** The wake found no row for the host, or a destroyed one. */
function wakeFoundNoSandbox(
  answered: boolean | SandboxWakeAnswer | null,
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
  const { queryKey } = sandboxListQueryOptions(deps.auth, deps.userId, true);
  await deps.queryClient.cancelQueries({ queryKey });
  const response = await deps.queryClient
    .fetchQuery({
      ...sandboxListQueryOptions(deps.auth, deps.userId, true),
      staleTime: 0,
    })
    .catch(() => undefined);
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
}

/** What the surface's send adds to the create. */
export interface StagedRunRequest {
  /** Only an explicit gesture may raise a storage refusal. */
  readonly press?: true;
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
}

/** Reuses a created sandbox and retries its wake before considering a create. */
async function startStagedRun(
  run: StagedRun,
  stage: StagedSandbox,
  fresh: boolean,
  deps: StagedSandboxRunDeps,
): Promise<StartedSandbox | null> {
  const made = sandboxAlreadyMade(stage, fresh, run.resume);
  if (made === null) return startTarget(run, stage.target, deps);
  if (
    stage.target.kind === "new" &&
    !recordPendingSandboxStageCreated(run.surfaceKey, made.sandboxId) &&
    !desktopUndeliveredSends()
  )
    throw new StageProgressRefused();
  if (
    stage.failure?.kind === "failed" &&
    stage.failure.code === "wake" &&
    !(await wakeCurrentStage(
      run.surfaceKey,
      run.clientRequestId,
      { hostId: made.hostId, verb: stage.failure.verb ?? null },
      deps,
    ))
  ) {
    return null;
  }
  if (!commitPendingStageStart(run.surfaceKey, run.clientRequestId))
    throw new StageProgressRefused();
  return made;
}

async function startTarget(
  run: StagedRun,
  target: StagedSandboxTarget,
  deps: StagedSandboxRunDeps,
): Promise<StartedSandbox | null> {
  const { surfaceKey, clientRequestId, taskId, environmentId } = run;
  if (target.kind === "existing") {
    useStagedSandboxStore.getState().report(surfaceKey, {
      createdSandboxId: target.sandboxId,
      createdHostId: target.hostId,
      step: "booting",
      stepAt: deps.now(),
    });
    if (
      !(await wakeCurrentStage(
        surfaceKey,
        clientRequestId,
        { hostId: target.hostId, verb: target.verb },
        deps,
      ))
    ) {
      return null;
    }
    return {
      sandboxId: target.sandboxId,
      hostId: target.hostId,
      checking: null,
      missingRowAfter: null,
    };
  }
  // begin resolves a blank name before saving the request key.
  const active = readStagedSandbox(surfaceKey);
  if (active?.clientRequestId !== clientRequestId) return null;
  const request = stagedSandboxCreateRequest(
    target.shape,
    active.target.name,
    environmentId,
    taskId,
    clientRequestId,
  );
  const { result, missingRowAfter } = await createSandbox(run, request, deps);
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
  const recorded = recordPendingSandboxStageCreated(surfaceKey, sandboxId);
  useStagedSandboxStore.getState().report(surfaceKey, {
    createdSandboxId: sandboxId,
    createdHostId: hostId,
    rateLimit: result.accepted.sandbox.rateLimit ?? null,
    step: "booting",
    stepAt: deps.now(),
  });
  if (!recorded && !desktopUndeliveredSends()) throw new StageProgressRefused();
  return { sandboxId, hostId, missingRowAfter, checking: null };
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
          !sandboxSessionCurrent(run.session, auth)
        ) {
          return {
            kind: "network-error",
            detail: "stage superseded",
          };
        }
        // Another window can retire the key while the catalogue or mutation waits.
        holdStageObservation(run.surfaceKey, run.clientRequestId);
        let result: SandboxCreateFetchResult;
        if (
          !isComposerPickSurface(run.surfaceKey) ||
          readStagedSandbox(run.surfaceKey)?.keptCreateRequestId ===
            run.clientRequestId
        ) {
          result = await auth.createSandbox(request);
        } else {
          result = await retainCreateForCleanup(run, request, deps);
        }
        if (result.kind === "ok") missingRowAfter = sandboxListReadBoundary();
        return result;
      },
      onSettled: (result, error) => {
        if (
          error instanceof StageProgressRefused ||
          !sandboxSessionCurrent(run.session, auth)
        )
          return;
        void directory.refresh();
        void queryClient.invalidateQueries({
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
    .catch((error: unknown): SandboxCreateFetchResult => {
      if (error instanceof StageProgressRefused) throw error;
      return {
        kind: "network-error",
        detail: error instanceof Error ? error.message : String(error),
      };
    })
    .then((result) => ({ result, missingRowAfter }))
    .finally(unsubscribe);
}

/** Only a reply already observed at retirement can authorize a Stop. */
function retainCreateForCleanup(
  { surfaceKey, clientRequestId, session }: StagedRun,
  request: SandboxCreateRequest,
  deps: StagedSandboxRunDeps,
): Promise<SandboxCreateFetchResult> {
  const observe = trackStagedCreate(
    surfaceKey,
    clientRequestId,
    (reason, created) => {
      const signingOut = reason.kind === "sign-out";
      if (reason.kind === "pick" && reason.pickedHostId === created.hostId)
        return;
      const { sandboxId, hostId, state } = created;
      const orphaned = () =>
        sandboxSessionCurrent(session, deps.auth) &&
        !sandboxPickedForUse(sandboxId, hostId);
      if (!orphaned()) return;
      if (signingOut) {
        const cached = deps.queryClient.getQueryData(
          sandboxListQueryOptions(deps.auth, deps.userId, true).queryKey,
        );
        const row = cached?.sandboxes.find((item) => item.id === sandboxId);
        if ((row?.state ?? state) !== "awake") return;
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

function isComposerPickSurface(surfaceKey: string): boolean {
  return (
    isWindowComposerSurfaceKey(surfaceKey) ||
    landingDraftIdOfOwnSurfaceKey(surfaceKey) !== null ||
    surfaceKey.startsWith(surfaceHostKey("new-conversation", "")) ||
    surfaceKey.startsWith(surfaceHostKey("new-terminal", ""))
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
  readonly session: SandboxSession;
  readonly resume: boolean;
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

/**
 * Waits for the sandbox to be ready for the handoff, reporting each step.
 * Cancellation ends the wait, and its budget ends with a failure on the line.
 */
async function settle(
  input: SandboxSettlement,
  budgetFrom: number | null,
  budgetMs: number,
): Promise<void> {
  const { surfaceKey, clientRequestId, started, deps } = input;
  const deadline = budgetFrom === null ? null : budgetFrom + budgetMs;
  while (deadline === null || deps.now() < deadline) {
    if (!stillCurrent(surfaceKey, clientRequestId)) return;
    const row = await readRow(deps, started, surfaceKey);
    if (!stillCurrent(surfaceKey, clientRequestId)) return;
    if ((await settleRow(input, row)) === "finished") return;
    await deps.sleep(POLL_INTERVAL_MS);
  }
  if (!stillCurrent(surfaceKey, clientRequestId)) return;
  fail(surfaceKey, {
    kind: "timed-out",
    step: readStagedSandbox(surfaceKey)?.step ?? "booting",
  });
}

/** A failed operation at the source still describes the previous attempt. */
function wakeReportFailure(
  row: SandboxSummary | null | undefined,
  started: StartedSandbox,
): StagedSandboxFailure | null {
  const baseline = wakeBaseline(row, started.checking);
  if (baseline !== "other") return started.checking;
  const evidence = row && sandboxStartEvidence(row);
  if (evidence?.result === "unproved")
    return { kind: "unconfirmed", evidence, previousAt: row?.operation?.at };
  if (evidence) {
    return {
      kind: "failed",
      code: "wake",
      step: "booting",
      evidence,
      failureCode: row.failureCode ?? undefined,
    };
  }
  const ended = row && checkEndedAtRest(row, started.checking);
  if (ended) return ended;
  if (row === undefined || (row && isSandboxAtRest(row.state)))
    return started.checking;
  return null;
}

/** A checked wake's newer operation settled at rest with no proof of its
 * own: a rolled-back wake failed with its code, any other rest rested. */
function checkEndedAtRest(
  row: SandboxSummary,
  checking: UnconfirmedWake | null,
): StagedSandboxFailure | null {
  if (checking?.source === undefined && checking?.previousAt === undefined)
    return null;
  const ended = restedWithoutEvidence(row, checking.previousAt);
  if (ended === null) return null;
  if (ended === "rested") return { kind: "rested" };
  const operation = row.operation;
  const verb = operation ? wakeVerbFor(operation.fromState) : null;
  const failureCode = row.failureCode ?? operation?.outcomeDetail ?? null;
  return {
    kind: "failed",
    code: "wake",
    step: "booting",
    ...(failureCode === null ? {} : { failureCode }),
    ...(verb === null ? {} : { verb }),
  };
}

/** Only the person's Check again can repeat a lost wake. Persist the claim
 * before sending so a remount or a second lost reply cannot repeat it. */
async function recheckStageWake(
  input: SandboxSettlement,
  row: SandboxSummary,
  held: UnconfirmedWake,
): Promise<"waiting" | "finished"> {
  const { surfaceKey, started, deps, session } = input;
  const stage = readStagedSandbox(surfaceKey);
  if (!stage || !sandboxSessionCurrent(session, deps.auth)) return "finished";
  const verb =
    input.resume || row.hostId !== started.hostId
      ? null
      : takeWakeResend(deps.queryClient, session.userId, row, held);
  if (!verb) {
    fail(surfaceKey, held);
    return "finished";
  }
  started.checking = { ...held, resent: true };
  fail(surfaceKey, started.checking);
  const answer = await deps.auth
    .runSandboxVerb(
      row.id,
      verb,
      stagedWakeGesture(stage),
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
    )
    .catch(() => null);
  if (
    answer?.kind !== "ok" ||
    !stillCurrent(surfaceKey, input.clientRequestId) ||
    !sandboxSessionCurrent(session, deps.auth)
  )
    return "finished";
  useStagedSandboxStore
    .getState()
    .report(surfaceKey, { failure: null, step: "booting" });
  return "waiting";
}

/** Applies one fresh lifecycle answer, waking retained sandboxes before handoff. */
async function settleRow(
  input: SandboxSettlement,
  row: SandboxSummary | null | undefined,
): Promise<"waiting" | "finished"> {
  const { surfaceKey, clientRequestId, started, deps } = input;
  if (row !== undefined) {
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { rateLimit: row?.rateLimit ?? null });
  }
  const failure = wakeReportFailure(row, started);
  if (failure) {
    if (row && failure.kind === "unconfirmed")
      return recheckStageWake(input, row, failure);
    fail(surfaceKey, failure);
    return "finished";
  }
  if (row && isSandboxAtRest(row.state)) {
    // A run wakes once, for the person's action that started it: only at
    // `creating` has it not woken anything yet, which is how Cancel retains
    // an already-created sandbox after it rested. Any later rest is the
    // sandbox's, or someone's Suspend, and a reload keeps the step it found
    // and is nobody's gesture: the stage records the rest, its send goes
    // back, and a composer stages it to wake on the next one.
    if (readStagedSandbox(surfaceKey)?.step !== "creating") {
      fail(surfaceKey, { kind: "rested" });
      return "finished";
    }
    const awake = await wakeCurrentStage(
      surfaceKey,
      clientRequestId,
      { hostId: started.hostId, verb: wakeVerbFor(row.state) },
      deps,
    );
    return awake ? "waiting" : "finished";
  }
  const verdict = row === undefined ? null : settleVerdict(row);
  if (verdict === null) return "waiting";
  if (verdict.kind === "failure") {
    fail(surfaceKey, verdict.failure);
    return "finished";
  }
  report(surfaceKey, "applying", deps.now());
  void deps.directory.refresh();
  if (dialableHostEndpoint(deps.directory.findById(started.hostId)) === null) {
    return "waiting";
  }
  return settleSettings(input);
}

/** A connected host must prove configuration delivery before its message is handed off. */
async function settleSettings(
  input: SandboxSettlement,
): Promise<"waiting" | "finished"> {
  const { surfaceKey, clientRequestId, started, deps } = input;
  const settings = await deps.readSettings(started.hostId);
  if (!stillCurrent(surfaceKey, clientRequestId)) return "finished";
  if (settings === null) return "waiting";
  if (settings !== "unsupported" && sandboxSettingsFailed(settings.items)) {
    fail(surfaceKey, {
      kind: "settings",
      code: "SBX-0520",
      steps: sandboxSettingsSteps(settings.items),
    });
    return "finished";
  }
  if (
    settings !== "unsupported" &&
    (settings.principal === null ||
      settings.receivedRevision === null ||
      settings.sandboxSettingsOperationId === null ||
      !sandboxSettingsReady(settings.items))
  )
    return "waiting";
  report(surfaceKey, "delivering", deps.now());
  handOff(
    surfaceKey,
    started.hostId,
    deps.windowSurfaceKey(),
    input.session.lifetime,
  );
  return "finished";
}

/**
 * Reads the sandbox's row, `null` when current evidence proves it absent,
 * or `undefined` when the evidence does not establish its state.
 */
async function readRow(
  deps: StagedSandboxRunDeps,
  started: StartedSandbox,
  surfaceKey: string,
): Promise<SandboxSummary | null | undefined> {
  const read = () =>
    deps.queryClient
      .fetchQuery({
        ...sandboxListQueryOptions(deps.auth, deps.userId, true),
        staleTime: 0,
      })
      .catch(() => undefined);
  const response = started.checking
    ? await readSandboxListForCheck(read)
    : await read();
  if (!response) return undefined;
  if (!listIsCurrent(response, started)) return undefined;
  const { sandboxId } = started;
  const row = response.sandboxes.find((item) => item.id === sandboxId) ?? null;
  const sentAt = sandboxListReadSentAt(response);
  let host: "awake" | "ended" | "resting" | "waking" = "waking";
  if (
    row === null ||
    row.state === "failed" ||
    row.state === "destroying" ||
    row.state === "destroyed"
  )
    host = "ended";
  else if (row.state === "awake") host = "awake";
  else if (isSandboxAtRest(row.state)) host = "resting";
  const observation = {
    kind: "list",
    sentAt,
    mountedAt: 0,
    missingSandboxId: row === null ? sandboxId : undefined,
  } as const;
  if (
    pendingSandboxStageObservation(surfaceKey, host, observation) === "unknown"
  )
    return undefined;
  if (
    row !== null &&
    !markPendingSandboxStageRowSeen(surfaceKey, sandboxId, observation)
  ) {
    if (desktopUndeliveredSends()) return undefined;
    throw new StageProgressRefused();
  }
  return row;
}

function listIsCurrent(
  response: SandboxListResponse,
  started: StartedSandbox,
): boolean {
  if (started.missingRowAfter === null) return true;
  const sequence = sandboxListReadSequence(response);
  return (
    (sequence !== null && sequence > started.missingRowAfter) ||
    response.sandboxes.some((item) => item.id === started.sandboxId)
  );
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

/**
 * The surface is pinned to the new host and the stage moves to `handoff`;
 * its pending driver delivers there, or its composer resubmits there. A
 * stage with no send to resubmit ends here, its terminal asked of the landing
 * panel if one was: one only an explicit terminal ask started, or one whose
 * sending draft is gone (its modal's tab or its start page closed meanwhile)
 * with no other send claiming it since. A setup draft's own stage pins the
 * window instead, which places that draft (`stagedSandboxPinSurfaceKey`).
 */
function handOff(
  surfaceKey: string,
  hostId: string,
  windowSurfaceKey: string,
  lifetime: AccountWriteLifetime,
): void {
  const pinKey = stagedSandboxPinSurfaceKey(surfaceKey, windowSurfaceKey);
  markStagedSandboxInUse(surfaceKey, hostId);
  applyAccountWrite(lifetime, () => {
    useSurfaceHostSelectionStore.getState().setSelection(pinKey, hostId);
  });
  const stage = readStagedSandbox(surfaceKey);
  if (
    stage !== null &&
    (!stage.sendTaken || !handoffOwnerLive(surfaceKey, stage.ownerId))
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
  void deps.queryClient.invalidateQueries({
    queryKey: authQueryKeys.registeredHostsAll(),
  });
  refreshSandboxCostQueries(deps.queryClient, sandboxQueryKeys.costsAll());
}

onHandoffOwnerGone((surfaceKey) => {
  releaseOrphanedOwnStage(surfaceKey);
});
