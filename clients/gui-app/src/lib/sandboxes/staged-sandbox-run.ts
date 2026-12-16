import type { WakeIdentityListener } from "@/lib/sandboxes/sandbox-wake";
import {
  applyAccountWrite,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  releaseSandboxAction,
  type SandboxAction,
} from "@traycer-clients/shared/host-client/sandbox-action";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import { stageProviderForShape } from "@/lib/sandboxes/sandbox-stage-model";
import { sandboxReadinessContext } from "@/lib/sandboxes/sandbox-readiness";
import {
  MutationObserver as QueryMutationObserver,
  type QueryClient,
} from "@tanstack/react-query";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  createAnswerNeedsFreshKey,
  sandboxWakeMatches,
  sandboxWakeRenewal,
  sandboxWakeCapacityRefusalMessage,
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
  type SandboxListResponse,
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
import { sandboxCreateFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { SandboxCreateError } from "@/hooks/sandboxes/use-sandbox-create-mutation";
import {
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  sandboxListReadSequence,
  sandboxListReadSentAt,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { teamEnvironmentQueryOptions } from "@/hooks/sandboxes/use-team-environment-query";
import { sandboxCatalogueQueryOptions } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import type { AuthService } from "@/lib/auth/auth-service";
import type { HostDirectoryService } from "@/lib/host";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  dialableHostEndpoint,
  hostTransportKey,
} from "@/lib/host/transport-key";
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
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  landingDraftOpen,
  watchLandingDraftOpen,
} from "@/stores/home/landing-draft-owner-watch";
import {
  handoffOwnerLive,
  holdHandoffOwner,
  onHandoffOwnerGone,
  markStagedSandboxInUse,
  preparingDraft,
  trackStagedCreate,
  stagedSandboxMoveInFlight,
  stagedCreateKeySaved,
  stagedSandboxLineage,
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
  > &
    Partial<Pick<AuthService, "getStagedCreateCleanupOwner">>;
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
    onIdentity: WakeIdentityListener,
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
    stagedSandboxMoveInFlight(surfaceKey) ||
    !pendingSandboxStageRunAllowed(surfaceKey)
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
    running.get(surfaceKey) === stage.clientRequestId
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
  const session: SandboxSession = {
    userId: signedInUserId(),
    lifetime: captureAccountWriteLifetime(),
    sessionGeneration: deps.auth.getAccountGeneration(),
  };
  const clientRequestId = useStagedSandboxStore
    .getState()
    .begin(surfaceKey, freshCreate, deps.now(), request.resume);
  if (clientRequestId === null) return;
  running.set(surfaceKey, clientRequestId);
  if (landingDraftIdOfOwnSurfaceKey(surfaceKey) !== null)
    ownStageDeps.set(surfaceKey, { deps, ...session });
  try {
    await drivePreparedRun(
      { surfaceKey, clientRequestId, session, ...request },
      stage,
      freshCreate,
      deps,
    );
  } finally {
    if (running.get(surfaceKey) === clientRequestId) running.delete(surfaceKey);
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
    },
    stage.target.kind === "existing" ? deps.now() : budgetFrom,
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
    (stage.target.kind !== "new" && !resume) ||
    stage.createdSandboxId === null ||
    stage.createdHostId === null
  ) {
    return null;
  }
  return {
    sandboxId: stage.createdSandboxId,
    hostId: stage.createdHostId,
    environmentId: stage.createdEnvironmentId,
    missingRowAfter:
      stage.target.kind === "new" ? sandboxListReadBoundary() : null,
  };
}

interface StartedSandbox {
  readonly environmentId?: string | null | undefined;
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
  // A draft can prepare a new sandbox, but only a later explicit action
  // may wake one that has since come to rest.
  if (preparingDraft(stage)) {
    fail(surfaceKey, { kind: "rested" });
    return null;
  }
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

/** A concurrent LIST is enough to show Cancel, never to attribute a press. */
function saveWakeIdentity(
  run: StageWakeRun,
  operationId: string | null,
  legacy: boolean,
): boolean {
  const { surfaceKey, clientRequestId } = run;
  if (!stillCurrent(surfaceKey, clientRequestId)) return false;
  const known = readStagedSandbox(surfaceKey)?.wakeOperationId;
  if (typeof known === "string" && known !== operationId) return false;
  const proof = {
    wakeProofPending: operationId === null && !legacy,
    wakeOperationId: operationId,
  };
  useStagedSandboxStore.getState().report(surfaceKey, proof);
  return (
    stillCurrent(surfaceKey, clientRequestId) &&
    stagedCreateKeySaved(surfaceKey, clientRequestId, proof)
  );
}

function wakeProved(
  run: StageWakeRun,
  answered: boolean | SandboxWakeOutcome | null,
): boolean {
  if (
    typeof answered === "object" &&
    answered?.kind === "awake" &&
    answered.wakeOperationId !== undefined
  )
    return saveWakeIdentity(run, answered.wakeOperationId, false);
  return (
    (answered === true ||
      (typeof answered === "object" && answered?.kind === "awake")) &&
    readStagedSandbox(run.surfaceKey)?.wakeProofPending !== true
  );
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
  const gesture = stagedWakeGesture(stage);
  const answered = await deps.wake(hostId, gesture, (id, legacy) =>
    saveWakeIdentity(run, id, legacy),
  );
  if (!stillCurrent(surfaceKey, clientRequestId)) return false;
  const awake = wakeProved(run, answered);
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
  // A list read still on its way predates the wake: the wait must not join
  // it, or its old row reads as a rest.
  await deps.queryClient.cancelQueries({
    queryKey: sandboxListQueryOptions(deps.auth, deps.userId, true).queryKey,
  });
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
      return { kind: "rested" };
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
  if (run.resume && !fresh && stage.wakeProofPending === true) {
    fail(run.surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return null;
  }
  const made = sandboxAlreadyMade(stage, fresh, run.resume);
  if (made === null) return startTarget(run, stage.target, deps);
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
  const { result, missingRowAfter, wakeConfirmed } = await createSandbox(
    run,
    request,
    deps,
  );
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
  if (!wakeConfirmed) {
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return null;
  }
  const { sandboxId, hostId } = result.accepted;
  if (!recordPendingSandboxStageCreated(surfaceKey, sandboxId)) return null;
  useStagedSandboxStore.getState().report(surfaceKey, {
    createdSandboxId: sandboxId,
    createdHostId: hostId,
    createdEnvironmentId: result.accepted.sandbox.environmentId,
    rateLimit: result.accepted.sandbox.rateLimit ?? null,
    step: "booting",
    stepAt: deps.now(),
  });
  return {
    sandboxId,
    hostId,
    missingRowAfter,
    environmentId: result.accepted.sandbox.environmentId,
  };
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

/** An idempotent Create can return a wake in progress or its Awake result.
 * Bind the accepted operation before invalidating any lists. */
function retainAcceptedWake(
  run: StagedRun,
  accepted: Extract<SandboxCreateFetchResult, { kind: "ok" }>["accepted"],
): boolean {
  const { sandbox } = accepted;
  const active = sandbox.state === "starting" || sandbox.state === "resuming";
  const awakened =
    sandbox.state === "awake" && sandbox.wakeOperationId !== undefined;
  if (!active && !awakened) return true;
  if (
    sandbox.id !== accepted.sandboxId ||
    sandbox.hostId !== accepted.hostId ||
    !sandboxWakeMatches(sandbox, undefined)
  )
    return false;
  if (sandbox.wakeOperationId === undefined) return true;
  if (!stillCurrent(run.surfaceKey, run.clientRequestId)) return false;
  // A refused proof write must still leave the accepted resource available
  // to the draft's orphan cleanup.
  useStagedSandboxStore.getState().report(run.surfaceKey, {
    createdSandboxId: accepted.sandboxId,
    createdHostId: accepted.hostId,
    createdEnvironmentId: sandbox.environmentId,
  });
  return saveWakeIdentity(run, sandbox.wakeOperationId, false);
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
): Promise<{
  result: SandboxCreateFetchResult;
  missingRowAfter: number;
  wakeConfirmed: boolean;
}> {
  const { auth, directory, queryClient } = deps;
  let wakeConfirmed = true;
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
        if (result.kind === "ok") {
          missingRowAfter = sandboxListReadBoundary();
          wakeConfirmed = retainAcceptedWake(run, result.accepted);
        }
        return result;
      },
      onSettled: (result) => {
        if (!sandboxSessionCurrent(run.session, auth)) return;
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
    .catch((error: unknown): SandboxCreateFetchResult => ({
      kind: "network-error",
      detail: error instanceof Error ? error.message : String(error),
    }))
    .then((result) => ({ result, missingRowAfter, wakeConfirmed }))
    .finally(unsubscribe);
}

/** Only a reply already observed at retirement can authorize a Stop. */
function retainCreateForCleanup(
  { surfaceKey, clientRequestId, session }: StagedRun,
  request: SandboxCreateRequest,
  deps: StagedSandboxRunDeps,
): Promise<SandboxCreateFetchResult> {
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
  accepted: {
    readonly sandboxId: string;
    readonly hostId: string;
    readonly sandbox: SandboxSummary;
  },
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
    createdEnvironmentId: accepted.sandbox.environmentId,
  });
}

interface PendingSettlement extends SandboxSettlement {
  // Once settings begin, every poll belongs to that same uninterrupted wake.
  release: (() => boolean) | null;
  readonly expired: () => boolean;
  readonly remainingMs: () => number;
}

/** A late read can time out its own stage only while the same account owns it. */
function settlementEnded(input: PendingSettlement): boolean {
  const { surfaceKey, clientRequestId, session, deps } = input;
  if (
    !stillCurrent(surfaceKey, clientRequestId) ||
    !sandboxSessionCurrent(session, deps.auth)
  )
    return true;
  if (!input.expired()) {
    if (input.release?.() !== false) return false;
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return true;
  }
  fail(surfaceKey, {
    kind: "timed-out",
    step: readStagedSandbox(surfaceKey)?.step ?? "booting",
  });
  return true;
}

function stagedWakeClock(
  input: SandboxSettlement,
  budgetFrom: number,
  budgetMs: number,
) {
  const { deps, surfaceKey } = input;
  const renew = sandboxWakeRenewal();
  const initial = readStagedSandbox(surfaceKey);
  const bound =
    typeof initial?.wakeOperationId === "string" && !preparingDraft(initial);
  const start = bound ? deps.now() : budgetFrom;
  let deadline = start + budgetMs;
  let allowance: number | undefined;
  return {
    expired: () => deps.now() >= deadline,
    remainingMs: () => Math.max(0, deadline - deps.now()),
    observe(row: SandboxSummary | null | undefined, awakened: boolean): void {
      if (awakened) {
        // A nested wake already observed its own budget. Leave time for configuration.
        deadline = deps.now() + budgetMs;
        return;
      }
      // Draft preparation keeps the original Create deadline. A Send can
      // take over that same run and join its already identified queue.
      const current = readStagedSandbox(surfaceKey);
      if (
        current === null ||
        preparingDraft(current) ||
        !row?.capacityWaitSupported ||
        (row.state !== "starting" && row.state !== "resuming")
      )
        return;
      // Use the first active offer once, anchored to the original start.
      // Polling an unchanged active row can never move this deadline.
      if (allowance === undefined) {
        allowance = row.wakeBudgetMs ?? budgetMs;
        deadline = start + allowance;
      }
      if (deps.now() < deadline && renew(row))
        deadline = deps.now() + allowance;
    },
  };
}

/**
 * Waits for the sandbox to be ready for the handoff, reporting each step.
 * Cancellation ends the wait, and its budget ends with a failure on the line.
 */
async function settle(
  input: SandboxSettlement,
  budgetFrom: number,
  budgetMs: number,
): Promise<void> {
  const { surfaceKey, started, deps } = input;
  const clock = stagedWakeClock(input, budgetFrom, budgetMs);
  const pending: PendingSettlement = {
    ...input,
    release: null,
    expired: clock.expired,
    remainingMs: clock.remainingMs,
  };
  while (!settlementEnded(pending)) {
    const row = await readRow(deps, started, surfaceKey, null);
    if (settlementEnded(pending)) return;
    const result = await settleRow(pending, row);
    if (result === "finished") return;
    clock.observe(row, result === "awakened");
    await deps.sleep(POLL_INTERVAL_MS);
  }
}

/** A retained sandbox can be in a wake even when its original pick was New. */
function recordWakeObservation(
  surfaceKey: string,
  row: SandboxSummary | null,
  deps: StagedSandboxRunDeps,
): boolean {
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) return false;
  if (row !== null && !sandboxWakeMatches(row, stage.wakeOperationId)) {
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return false;
  }
  const active = row?.state === "starting" || row?.state === "resuming";
  const wakeOperationId = active ? row.wakeOperationId : undefined;
  if (
    wakeOperationId !== undefined &&
    stage.wakeOperationId !== wakeOperationId &&
    (stage.clientRequestId === null ||
      !saveWakeIdentity(
        { surfaceKey, clientRequestId: stage.clientRequestId },
        wakeOperationId,
        false,
      ))
  ) {
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return false;
  }
  useStagedSandboxStore.getState().report(surfaceKey, {
    rateLimit: row?.rateLimit ?? null,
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
  input: PendingSettlement,
  row: SandboxSummary | null | undefined,
): Promise<"waiting" | "finished" | "awakened"> {
  const { surfaceKey, started, deps } = input;
  if (!retainStageScope(input, row)) return "finished";
  if (row?.state === "suspended" || row?.state === "stopped") {
    // A run wakes once, for the person's action that started it: only at
    // `creating` has it not woken anything yet, which is how Cancel retains
    // an already-created sandbox after it rested. Any later rest is the
    // sandbox's, or someone's Suspend, and a reload keeps the step it found
    // and is nobody's gesture: the stage records the rest, its send goes
    // back, and a composer stages it to wake on the next one.
    if (!stageCanWake(surfaceKey)) {
      fail(surfaceKey, { kind: "rested" });
      return "finished";
    }
    const awake = await wakeCurrentStage(input, started.hostId, deps, null);
    return awake ? "awakened" : "finished";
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
  if (row === null || row === undefined) return "waiting";
  if (settlementEnded(input)) return "finished";
  return settleSettings(input, retainStageRelease(input, row));
}

function retainStageRelease(
  input: PendingSettlement,
  row: SandboxSummary,
): () => boolean {
  if (input.release !== null) return input.release;
  const release = stageRelease(input, row);
  input.release = release;
  const stage = readStagedSandbox(input.surfaceKey);
  if (stage !== null) {
    const preparation = stagedSandboxLineage(stage).preparation;
    preparation.release = release;
    preparation.remainingMs = input.remainingMs;
  }
  return release;
}

/** A connected host must prove configuration delivery before its message is handed off. */
async function settleSettings(
  input: PendingSettlement,
  release: () => boolean,
): Promise<"waiting" | "finished"> {
  const { surfaceKey, started, deps } = input;
  const settings = await deps.readSettings(started.hostId);
  if (settlementEnded(input)) return "finished";
  if (!release()) {
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return "finished";
  }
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
  return finishConfiguredStage(input, release);
}

// A settings answer belongs to one uninterrupted route. Remember loss even
// when the directory or lease recovers before the next read.
function stageAttachment(directory: HostDirectoryService, hostId: string) {
  const key = () => {
    const entry = directory.findById(hostId);
    return entry?.hostId === hostId ? hostTransportKey(entry) : null;
  };
  const original = key();
  let attached = false;
  let ready = false;
  return () => {
    const state = useSelectionAuthorityStore.getState();
    const connected = state.leases.some(
      (lease) => lease.hostId === hostId && lease.status === "ready",
    );
    if (
      original === null ||
      original !== key() ||
      (attached && !state.attached) ||
      (ready && !connected) ||
      fleetConfirmsHostAbsent(state.fleetMembership, hostId)
    )
      return false;
    attached = state.attached;
    ready = connected;
    return true;
  };
}

/** Keep the original scope through workspace preparation, upload and submit. */
function stageRelease(
  input: PendingSettlement,
  first: SandboxSummary,
): () => boolean {
  const { deps, started, session, surfaceKey } = input;
  const stage = readStagedSandbox(surfaceKey);
  const attached = stageAttachment(deps.directory, started.hostId);
  const action: SandboxAction | null =
    stage === null || stage.wakeProofPending
      ? null
      : {
          sandboxId: started.sandboxId,
          hostId: started.hostId,
          environmentId: first.environmentId,
          operationId: stage.wakeOperationId ?? undefined,
          current: () =>
            sandboxSessionCurrent(session, deps.auth) && attached(),
          expired: input.expired,
        };
  const queryKey = sandboxQueryKeys.list(deps.auth, deps.userId);
  const { queryHash } = deps.queryClient.defaultQueryOptions({ queryKey });
  const dispose: Array<() => void> = [];
  let continuous = true;
  const retire = () => {
    continuous = false;
    for (const stop of dispose.splice(0)) stop();
  };
  const release = () => {
    if (!continuous) return false;
    const list = deps.queryClient.getQueryState<SandboxListResponse | null>(
      queryKey,
    );
    const row = list?.data?.sandboxes.find(
      (item) => item.id === started.sandboxId,
    );
    if (
      list?.status !== "success" ||
      row === undefined ||
      row.lastTransitionAt < first.lastTransitionAt ||
      !releaseSandboxAction(action, row)
    )
      retire();
    return continuous;
  };
  const check = () => {
    if (!attached()) retire();
  };
  const subscription = deps.directory.onChange(check);
  const timeout = setTimeout(retire, input.remainingMs());
  dispose.push(
    () => subscription.dispose(),
    () => clearTimeout(timeout),
    useSelectionAuthorityStore.subscribe(check),
    deps.queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryHash !== queryHash) return;
      if (event.type === "removed") retire();
      if (
        event.type === "updated" &&
        (event.action.type === "error" || event.action.type === "success")
      )
        release();
    }),
    useStagedSandboxStore.subscribe(() => {
      const current = readStagedSandbox(surfaceKey);
      if (current === null && stage?.openTerminal) return;
      if (
        current?.clientRequestId !== input.clientRequestId ||
        current.phase === "staged" ||
        current.createdHostId !== started.hostId ||
        current.createdSandboxId !== started.sandboxId ||
        current.createdEnvironmentId !== first.environmentId ||
        current.wakeOperationId !== stage?.wakeOperationId
      )
        retire();
    }),
  );
  check();
  return release;
}

async function finishConfiguredStage(
  input: PendingSettlement,
  release: () => boolean,
): Promise<"waiting" | "finished"> {
  const { surfaceKey, deps, started } = input;
  const operationId = readStagedSandbox(surfaceKey)?.wakeOperationId;
  if (typeof operationId === "string") {
    // Settings can complete after another window has cancelled or replaced
    // the wake. Ask for a fresh row before releasing this action.
    const row = await readRow(
      deps,
      started,
      surfaceKey,
      sandboxListReadBoundary(),
    );
    if (settlementEnded(input)) return "finished";
    if (row === undefined) return "waiting";
  }
  report(surfaceKey, "delivering", deps.now());
  if (!release()) {
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return "finished";
  }
  handOff(input, release);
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
  after: number | null,
): Promise<SandboxSummary | null | undefined> {
  const response = await deps.queryClient
    .fetchQuery({
      ...sandboxListQueryOptions(deps.auth, deps.userId, true),
      staleTime: 0,
    })
    .catch(() => undefined);
  if (response === undefined || response === null) return undefined;
  if (!listIsCurrent(response, started, after)) return undefined;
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
  else if (row.state === "stopped" || row.state === "suspended")
    host = "resting";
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

function listIsCurrent(
  response: SandboxListResponse,
  started: StartedSandbox,
  after: number | null,
): boolean {
  if (after !== null && (sandboxListReadSequence(response) ?? 0) <= after)
    return false;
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
 * draft start prepares the workspace there without resubmitting. Any other
 * stage with no send to resubmit ends here, its terminal asked of the landing
 * panel if one was: one only an explicit terminal ask started, or one whose
 * sending draft is gone (its modal's tab or its start page closed meanwhile)
 * with no other send claiming it since. A setup draft's own stage pins the
 * window instead, which places that draft (`stagedSandboxPinSurfaceKey`).
 */
function handOff(input: PendingSettlement, release: () => boolean): void {
  const {
    surfaceKey,
    started: { hostId },
    session: { lifetime },
  } = input;
  const windowSurfaceKey = input.deps.windowSurfaceKey();
  if (!draftCanHandOff(surfaceKey)) return;
  const pinKey = stagedSandboxPinSurfaceKey(surfaceKey, windowSurfaceKey);
  markStagedSandboxInUse(surfaceKey, hostId);
  if (settlementEnded(input)) return;
  applyAccountWrite(lifetime, () => {
    if (release())
      useSurfaceHostSelectionStore.getState().setSelection(pinKey, hostId);
  });
  if (settlementEnded(input)) return;
  if (
    !release() ||
    useSurfaceHostSelectionStore.getState().selections[pinKey] !== hostId
  ) {
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return;
  }
  const stage = readStagedSandbox(surfaceKey);
  if (
    stage !== null &&
    ((!stage.sendTaken && !preparingDraft(stage)) ||
      !handoffOwnerLive(surfaceKey, stage.ownerId))
  ) {
    if (stage.openTerminal) {
      useLandingPanelStore.getState().requestTerminal(pinKey, hostId, release);
      if (
        readStagedSandbox(surfaceKey) !== stage ||
        useSurfaceHostSelectionStore.getState().selections[pinKey] !== hostId ||
        !release()
      )
        return;
    }
    useStagedSandboxStore.getState().clear(surfaceKey);
    return;
  }
  if (stage === null) return;
  stagedSandboxLineage(stage).preparation.release = release;
  stagedSandboxLineage(stage).preparation.remainingMs = input.remainingMs;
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

function retainStageScope(
  input: PendingSettlement,
  row: SandboxSummary | null | undefined,
): boolean {
  const { surfaceKey, started, deps } = input;
  const saved = readStagedSandbox(surfaceKey)?.createdEnvironmentId;
  const environment =
    started.environmentId === undefined ? saved : started.environmentId;
  if (
    row &&
    (row.hostId !== started.hostId ||
      (environment !== undefined && row.environmentId !== environment))
  ) {
    fail(surfaceKey, { kind: "failed", code: "wake", step: "booting" });
    return false;
  }
  if (row && saved === undefined) {
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { createdEnvironmentId: row.environmentId });
    if (settlementEnded(input)) return false;
  }
  if (row !== undefined && !recordWakeObservation(surfaceKey, row, deps))
    return false;
  return true;
}

function draftCanHandOff(surfaceKey: string): boolean {
  const pending = readStagedSandbox(surfaceKey);
  if (pending !== null && preparingDraft(pending)) {
    // A background create must not replace the computer of a newer draft.
    // Retain its request key so this draft can explicitly resume it.
    const draftId = landingDraftIdOfOwnSurfaceKey(surfaceKey);
    const active = useLandingDraftStore.getState().activeDraftId;
    if (
      !handoffOwnerLive(surfaceKey, pending.ownerId) ||
      (draftId !== null && active !== null && draftId !== active)
    ) {
      useStagedSandboxStore.getState().cancel(surfaceKey);
      return false;
    }
  }
  return true;
}
