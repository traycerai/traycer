import { storedJsonEquals } from "@/lib/json-values-equal";
import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import type {
  SandboxOperationEvidence,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxWakeVerb } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSettingsSteps } from "@traycer/protocol/host/sandbox-settings";
import type { PendingStageRetryAction } from "@/lib/sandboxes/pending-sandbox-send-transition";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { v4 as uuidv4 } from "uuid";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import type {
  StageConfiguration,
  StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  isWindowComposerSurfaceKey,
  landingDraftIdOfOwnSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createPendingStageStorage,
  notifySandboxDraftSaveFailed,
  sandboxStorageReady,
  requestPendingStageRetry,
  type PendingStageRetryRequest,
} from "@/lib/sandboxes/pending-stage-storage";
import { stagedTargetToJson } from "@/lib/sandboxes/returned-sandbox";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  desktopUndeliveredSends,
  readUndeliveredSend,
} from "@/lib/persist/undelivered-sends-port";

/**
 * What a composer surface has picked and not yet started: a new sandbox to
 * create, or a resting sandbox of the person's to wake. A pick only stages;
 * the first action (the send, or the terminal open) creates or wakes it.
 *
 * Picks live in memory. A pending send and a composer that has begun a
 * create both keep the key across reloads. Only pending sends run on load.
 */
export type StagedSandboxTarget =
  | {
      readonly kind: "new";
      readonly configuration: StageConfiguration;
      readonly shape: StageShape;
      readonly name: string;
      /** The class's wake string, or `null` for a class this build does not know. */
      readonly wakeString: string | null;
    }
  | {
      readonly kind: "existing";
      readonly hostId: string;
      readonly sandboxId: string;
      readonly name: string;
      readonly configuration: StageConfiguration;
      /** Resume a suspended sandbox, or start a stopped one. */
      readonly verb: "resume" | "start";
    };

/**
 * - `staged`: picked, nothing created.
 * - `creating`: the first action ran; the create or wake is under way.
 * - `handoff`: the sandbox is awake, its settings applied and its host
 *   connected; its pending send or composer action may proceed there.
 */
export type StagedSandboxPhase = "staged" | "creating" | "handoff";

/** The setup line's step: the last one reported. */
export type StagedSandboxStep =
  | "creating"
  | "booting"
  | "woken"
  | "applying"
  | "delivering";

/** Failed after the create was accepted, or the wake failed. */
interface StagedSandboxFailedDetail {
  readonly kind: "failed";
  readonly code: string;
  readonly step: StagedSandboxStep;
  /** The server's failure code for a wake it refused; absent otherwise. */
  readonly failureCode?: string;
  readonly evidence?: SandboxOperationEvidence;
  /** The verb a failed wake sent; absent for a create. */
  readonly verb?: SandboxWakeVerb;
}

type StagedSandboxFailureDetail =
  | {
      readonly kind: "credits";
      readonly shortfallMc: number | null;
      readonly creditSource?: "personal" | "team-allowance" | "team" | null;
    }
  | { readonly kind: "unverified" }
  | { readonly kind: "shape" }
  | { readonly kind: "unavailable" }
  /** Refused for any other reason; the sentence is the refusal copy. */
  | {
      readonly kind: "refused";
      readonly message: string;
      /** The server's code for a refusal this build has no words for; it
       * is shown, and the refusal can be tried again. */
      readonly code?: string;
    }
  | StagedSandboxFailedDetail
  /** Awake, but the configuration's settings did not apply. */
  | {
      readonly kind: "settings";
      readonly code: string;
      readonly steps?: SandboxSettingsSteps | null;
    }
  | {
      readonly kind: "unconfirmed";
      readonly evidence?: SandboxOperationEvidence;
      readonly previousAt?: number;
      readonly source?: SandboxSummary["state"];
      readonly resent?: true;
    }
  /** A reload's run found the sandbox at rest: nobody asked it to wake. */
  | { readonly kind: "rested" }
  /** The sandbox is up, and runs no agent the send can take. */
  | { readonly kind: "no-provider" }
  /** The sandbox is up; its own Traycer Inference switch is off. */
  | { readonly kind: "traycer-off" }
  /**
   * The sandbox is up; the requested agent's install there failed. `detail`
   * is the host's own sentence for it.
   */
  | { readonly kind: "agent-setup-failed"; readonly detail: string }
  /** The sandbox is up; the send handed to it stopped short of its create. */
  | { readonly kind: "not-sent" };

/** Why the first action stopped short, said on the line or above the draft. */
export type StagedSandboxFailure =
  | StagedSandboxFailureDetail
  | (StagedSandboxFailureDetail & {
      /**
       * The create or its preflight stopped before the app learned a sandbox ID.
       * Only a reply that proves it is safe to start a new create sets this true.
       * Older persisted failures lack this field and keep their original key rule.
       */
      readonly freshCreateKey: boolean;
    })
  | (StagedSandboxFailedDetail & {
      /**
       * `true` when a list read the action could not predate proved the
       * sandbox gone: it holds no row for it, or a destroyed one. A retry
       * aimed at it could only repeat the not-found. A destroying row is not
       * proof, since its deletion can end unconfirmed. Older persisted
       * failures lack this field and read as not gone.
       */
      readonly gone: boolean;
    });

/** Whether the failure proved the sandbox it waited for gone. */
export function stagedSandboxProvedGone(
  failure: StagedSandboxFailure | null,
): boolean {
  return failure?.kind === "failed" && "gone" in failure && failure.gone;
}

export interface StagedChatLaunch {
  readonly settings: ChatRunSettings;
  readonly accountChosen: boolean;
  readonly profileIdForHistory: string | null | undefined;
}

export interface StagedSandbox {
  /** A saved composer action is inert until its draft takes it up again. */
  readonly composerSurfaceKey?: string;
  /** Distinguishes a refused repeat from the previous saved press. */
  readonly pressId?: string;
  /** Account that owns a persisted pending-send stage. */
  readonly userId?: string | null;
  /** Only the latest quota report determines whether Cancel is also shown inline. */
  readonly rateLimited?: boolean;
  /** A same-account window asks the exclusive owner to retry this stage. */
  readonly retryRequest?: PendingStageRetryRequest;
  /** Only the owner acknowledges a mailbox request after executing its retry. */
  readonly retryHandledId?: string;
  readonly target: StagedSandboxTarget;
  readonly phase: StagedSandboxPhase;
  /**
   * The create's idempotency key, one per send: minted when a send starts
   * and reused by every repeat of that send (Check again, Retry), so the
   * server answers with the same row. `null` before the first send.
   */
  readonly clientRequestId: string | null;
  /** A returned or moved draft keeps the earlier sandbox create. */
  readonly keptCreateRequestId?: string;
  /**
   * The draft whose send started the action, where a surface holds several
   * (the landing composer's drafts share one window pin): only its composer
   * resubmits in phase 2. `null` before the first send, and on a surface
   * with one draft.
   */
  readonly ownerId: string | null;
  /** The created (or woken) sandbox, once the server named it. */
  readonly createdSandboxId: string | null;
  readonly createdHostId: string | null;
  /** When the first action ran (epoch ms); `null` while staged. */
  readonly startedAt: number | null;
  readonly step: StagedSandboxStep;
  readonly failure: StagedSandboxFailure | null;
  /**
   * A Start Page send taken before a host could create its task.
   */
  readonly chatLaunch?: StagedChatLaunch | null;
  /**
   * A folderless terminal was asked for on the sandbox (a row's Open
   * terminal, the landing panel's `+`): the landing panel opens it on the
   * handoff, once the sandbox is awake. Cleared when it is asked for.
   */
  readonly openTerminal: boolean;
  /**
   * A send took the stage, so phase 2 resubmits
   * the surface's draft. `false` while it is only staged, or when an explicit
   * terminal ask started it alone: that handoff opens the terminal and sends
   * nothing.
   */
  readonly sendTaken: boolean;
  /**
   * The sandbox this stage handed to the window: the handoff pinned the
   * window to it, and from then on the window's own picker and composer hold
   * it. Every later write keeps it, Cancel and a rest's cancel included,
   * which leave `handoff`. A fresh create names a new `createdSandboxId`, so
   * the two stop matching with no reset.
   */
  readonly handedOffSandboxId: string | null;
}

/**
 * A new create verdict comes from the answer, since the same failure kind can
 * also mean a retry never reached replay. Only legacy failures with no
 * recorded verdict use the original rule based on the kind.
 */
function refusedBeforeCreate(failure: StagedSandboxFailure): boolean {
  if ("freshCreateKey" in failure) return failure.freshCreateKey;
  switch (failure.kind) {
    case "credits":
    case "shape":
    case "unavailable":
    case "refused":
      return true;
    case "unconfirmed":
    case "unverified":
    case "failed":
    case "settings":
    case "rested":
    case "no-provider":
    case "traycer-off":
    case "agent-setup-failed":
    case "not-sent":
      return false;
  }
}

/**
 * The stage's next action takes a fresh key if it has none, has a create
 * refusal that permits a fresh key, or must replace a failed new sandbox.
 * Reusing the key lets an uncertain retry rejoin an earlier create. A wake
 * failure keeps the sandbox, including one originally picked as New.
 */
export function stagedCreateNeedsFreshKey(stage: StagedSandbox): boolean {
  if (stage.clientRequestId === null) return true;
  if (stage.failure === null) return false;
  if (stage.failure.kind === "failed") {
    return stage.target.kind === "new" && stage.failure.code !== "wake";
  }
  return stage.createdSandboxId === null && refusedBeforeCreate(stage.failure);
}

/** The row can prove the sandbox awake before the host reports any settings. */
export function stagedSandboxHasWoken(step: StagedSandboxStep): boolean {
  return step === "woken" || step === "applying" || step === "delivering";
}

/** A run can discover a rest before the composer's list catches up.
 * A settings failure keeps its own line, which says the sandbox's state. */
export function stagedSandboxRested(
  stage: StagedSandbox,
  resting: boolean,
): boolean {
  if (stage.failure?.kind === "rested") return true;
  if (!resting || stage.failure?.kind === "settings") return false;
  return (
    stage.phase === "handoff" ||
    (stage.phase === "creating" && stagedSandboxHasWoken(stage.step))
  );
}

interface StagedSandboxStoreState {
  /** Keyed by the composer surface's host-pin key. */
  readonly bySurface: Readonly<Partial<Record<string, StagedSandbox>>>;
  /**
   * Counts `clearAll` teardowns, and nothing else: a stage gone with one was
   * not sent or replaced, so a shown draft's returned sandbox is put back.
   */
  readonly teardowns: number;
  /** Stages a pick, replacing whatever the surface had staged. */
  readonly stage: (surfaceKey: string, target: StagedSandboxTarget) => void;
  /** Puts a saved draft back without resuming its send on mount. */
  readonly restore: (surfaceKey: string, saved: StagedSandbox) => void;
  /** Drops the stage after an action or teardown. */
  readonly clear: (surfaceKey: string) => void;
  /** Applies a different choice immediately and retires the prior creates. */
  readonly pick: (
    surfaceKey: string,
    target: StagedSandboxTarget | null,
    pickedHostId: string | null,
  ) => Promise<void>;
  /** Ends a departing owner's attempt and returns the shape to retain with its draft. */
  readonly close: (
    surfaceKey: string,
    ownerId: string | null,
  ) => StagedSandboxTarget | null;
  /**
   * Starts an action: a new `clientRequestId` when `fresh`
   * ({@link stagedCreateNeedsFreshKey}, or Retry creation after a terminal
   * failure) or when the stage has none, else the one it holds. Returns the
   * id, `null` when nothing is staged. `resume` takes up a run a reload
   * stopped: its step and times stay as they were persisted.
   */
  readonly begin: (
    surfaceKey: string,
    fresh: boolean,
    now: number,
    resume: boolean,
  ) => string | null;
  /**
   * Takes up the run still driving the stage's key after a Cancel: back to
   * `creating` with its step and times as that run left them.
   */
  readonly rejoin: (surfaceKey: string) => void;
  readonly report: (
    surfaceKey: string,
    patch: Partial<
      Pick<
        StagedSandbox,
        | "phase"
        | "clientRequestId"
        | "keptCreateRequestId"
        | "ownerId"
        | "createdSandboxId"
        | "createdHostId"
        | "startedAt"
        | "step"
        | "rateLimited"
        | "failure"
        | "chatLaunch"
        | "openTerminal"
        | "sendTaken"
        | "handedOffSandboxId"
        | "retryHandledId"
      >
    >,
  ) => void;
  /** Back to staged with the draft kept (Cancel and keep the draft). */
  readonly cancel: (surfaceKey: string) => void;
  readonly requestRetry: (
    surfaceKey: string,
    userId: string | null,
    action: PendingStageRetryAction,
  ) => Promise<string | null>;
  /**
   * The account changed: drops every composer's stage. A send's stage stays:
   * it may name a create the server accepted, and is that send's only record
   * of it. Only its own account's driver reads it again.
   */
  readonly clearAll: () => void;
}

type StageCreateRetirement =
  | { readonly kind: "pick"; readonly pickedHostId: string | null }
  | { readonly kind: "close" }
  | { readonly kind: "sign-out" };

type StopRetiredCreate = () => Promise<void>;

interface ObservedStageCreate {
  readonly sandboxId: string;
  readonly hostId: string;
  readonly state: SandboxSummary["state"] | undefined;
}

type StageCreateCleanup = (
  reason: StageCreateRetirement,
  created: ObservedStageCreate,
) => StopRetiredCreate | undefined;

interface TrackedStageCreate {
  readonly clientRequestId: string;
  readonly cleanup: StageCreateCleanup;
  observed: ObservedStageCreate | null;
}

interface TrackedStageCreates {
  ownerId: string | null;
  request?: TrackedStageCreate;
  move?: { stopOnFailure: StopRetiredCreate | undefined };
}

const stageCreates = new WeakMap<StagedSandbox, TrackedStageCreates>();

/** An in-memory claim on one continuous staged selection and handoff. */
export interface StagedSandboxLineage {
  readonly preparation: { preparedHostId: string | null };
  retryEpoch: object;
}

const stageLineages = new WeakMap<StagedSandbox, StagedSandboxLineage>();
const launchTokens = new WeakMap<StagedChatLaunch, object>();

/** One transient Send claim, retained only while its staged launch survives. */
export function stagedSandboxLaunchToken(launch: StagedChatLaunch): object {
  const current = launchTokens.get(launch);
  if (current !== undefined) return current;
  const token = {};
  launchTokens.set(launch, token);
  return token;
}

function forgetStageLaunch(stage: StagedSandbox | undefined): void {
  const launch = stage?.chatLaunch ?? null;
  if (launch !== null) launchTokens.delete(launch);
}

/** Ordinary reports keep the claim; a different selection or send does not. */
function sameStagedSandboxLineage(a: StagedSandbox, b: StagedSandbox): boolean {
  return (
    a.phase === b.phase &&
    a.target === b.target &&
    a.ownerId === b.ownerId &&
    a.clientRequestId === b.clientRequestId &&
    a.createdSandboxId === b.createdSandboxId &&
    a.createdHostId === b.createdHostId &&
    a.sendTaken === b.sendTaken &&
    (a.chatLaunch ?? null) === (b.chatLaunch ?? null)
  );
}

/**
 * A token exists only in memory and is invalidated when the stage is detached;
 * a handed-over stage given back keeps its token.
 */
export function stagedSandboxLineage(
  stage: StagedSandbox,
): StagedSandboxLineage {
  const current = stageLineages.get(stage);
  if (current !== undefined) return current;
  const lineage: StagedSandboxLineage = {
    preparation: { preparedHostId: null },
    retryEpoch: {},
  };
  stageLineages.set(stage, lineage);
  return lineage;
}

function forgetStageLineage(stage: StagedSandbox | undefined): void {
  if (stage !== undefined) {
    stageLineages.delete(stage);
    forgetStageLaunch(stage);
  }
}

async function retireStageCreates(
  stage: StagedSandbox | undefined,
  reason: StageCreateRetirement,
): Promise<void> {
  if (stage === undefined) return;
  const creates = stageCreates.get(stage);
  if (creates === undefined) return;
  stageCreates.delete(stage);
  const request = creates.request;
  const stop =
    request === undefined || request.observed === null
      ? undefined
      : request.cleanup(reason, request.observed);
  if (creates.move !== undefined) {
    // The destination may already own the draft. Capture only what Close or
    // Pick already knew, and release it only if the move fails.
    if (reason.kind !== "sign-out") creates.move.stopOnFailure = stop;
    return;
  }
  await stop?.();
}

// Until the retry's complete attempt and observation are both saved, a
// restart must find the last failure, never an automatically runnable retry.
const pendingRetries = new WeakMap<StagedSandbox, StagedSandbox>();

const savedApplying = new WeakSet<StagedSandbox>();

/** A stored step proves identity to main. Only a live report proves progress. */
export function hasSavedApplyingStep(stage: StagedSandbox): boolean {
  return savedApplying.has(stage);
}

function transferStageLineage(stage: StagedSandbox, next: StagedSandbox): void {
  if (next === stage) return;
  // Naming a New pick keeps the same launch. Replacing the selection
  // retires its lineage at the picker, outside a progress update.
  if (
    next.chatLaunch !== stage.chatLaunch ||
    next.ownerId !== stage.ownerId ||
    !next.sendTaken
  )
    forgetStageLaunch(stage);
  const lineage = stageLineages.get(stage);
  stageLineages.delete(stage);
  if (lineage !== undefined && sameStagedSandboxLineage(stage, next)) {
    // A refusal or Retry is a new send attempt, but does not re-prepare the
    // same sandbox or reset the workspace the person already edited there.
    stageLineages.set(
      next,
      stage.failure === next.failure
        ? lineage
        : {
            preparation: lineage.preparation,
            retryEpoch: lineage.retryEpoch,
          },
    );
  }
}

function withStage(
  bySurface: StagedSandboxStoreState["bySurface"],
  surfaceKey: string,
  update: (stage: StagedSandbox) => StagedSandbox,
): StagedSandboxStoreState["bySurface"] {
  const stage = bySurface[surfaceKey];
  if (stage === undefined) return bySurface;
  const next = update(stage);
  if (
    recoveredOpens.has(stage) &&
    next.phase === "staged" &&
    !reservedStarts.has(next)
  )
    recoveredOpens.add(next);
  // Progress belongs to the same wake. A new press makes its own save decision.
  if (unsavedWakes.has(stage) && !reservedStarts.has(next))
    unsavedWakes.add(next);
  const prior = pendingRetries.get(stage);
  if (prior !== undefined && next.phase === "creating" && next.failure === null)
    pendingRetries.set(next, prior);
  if (next.step === "applying" && savedApplying.has(stage))
    savedApplying.add(next);
  transferStageLineage(stage, next);
  const creates = stageCreates.get(stage);
  if (creates !== undefined && next.phase !== "handoff") {
    if (next.ownerId !== null) creates.ownerId = next.ownerId;
    stageCreates.set(next, creates);
  }
  return { ...bySurface, [surfaceKey]: next };
}

function freshStage(target: StagedSandboxTarget): StagedSandbox {
  return {
    target,
    phase: "staged",
    clientRequestId: null,
    ownerId: null,
    createdSandboxId: null,
    createdHostId: null,
    startedAt: null,
    step: "creating",
    failure: null,
    openTerminal: false,
    sendTaken: false,
    handedOffSandboxId: null,
  };
}

export { PENDING_SEND_SURFACE_PREFIX };
const COMPOSER_CREATE_PREFIX = "composer-create:";
type Stages = StagedSandboxStoreState["bySurface"];

function durableKey(key: string): boolean {
  return (
    key.startsWith(PENDING_SEND_SURFACE_PREFIX) ||
    key.startsWith(COMPOSER_CREATE_PREFIX)
  );
}

/** On the desktop only an Open that can create is saved before it starts.
 * An existing sandbox's Open wakes it, as before, even if main refuses. */
function mustSaveStart(surfaceKey: string, stage: StagedSandbox): boolean {
  return (
    durableKey(surfaceKey) ||
    !desktopUndeliveredSends() ||
    (stage.openTerminal && stage.target.kind === "new")
  );
}

/** Saved Opens this window retired while the write was refused. Readers
 * skip them, and every later write leaves them out until one is accepted. */
const retiringRecords = new Set<string>();

function holdRetiredRecords(before: Stages, after: Stages): void {
  for (const [key, stage] of Object.entries(before))
    if (
      key.startsWith(COMPOSER_CREATE_PREFIX) &&
      stage !== undefined &&
      after[key] === undefined
    )
      retiringRecords.add(key);
}

function persistedStages(bySurface: Stages): Stages {
  return Object.fromEntries(
    Object.entries(bySurface)
      .filter(([key]) => durableKey(key) && !retiringRecords.has(key))
      .map(([key, stage]) => [
        key,
        stage === undefined ? stage : (pendingRetries.get(stage) ?? stage),
      ]),
  );
}

function composerRecordKey(
  stages: Stages,
  id: string | null,
): string | undefined {
  if (id === null) return undefined;
  const userId = signedInUserId();
  return Object.keys(stages).find(
    (key) =>
      key.startsWith(COMPOSER_CREATE_PREFIX) &&
      stages[key]?.clientRequestId === id &&
      stages[key]?.userId === userId,
  );
}

/** A window can have several drafts with saved creates. A change to the
 * surface retires only the record of the stage it replaces. */
function withoutComposerRecord(stages: Stages, surfaceKey: string): Stages {
  if (durableKey(surfaceKey)) return stages;
  return withoutRecordOf(stages, pendingTerminalStage(stages, surfaceKey));
}

/** A person's own pick or press acts for the draft its composer shows, and
 * retires that draft's hidden Open too. */
function withoutPickedOverOpen(stages: Stages, surfaceKey: string): Stages {
  if (durableKey(surfaceKey)) return stages;
  return withoutRecordOf(stages, pickedOverOpen(stages, surfaceKey));
}

function withoutRecordOf(stages: Stages, stage: StagedSandbox | null): Stages {
  if (stage === null) return stages;
  const key = composerRecordKey(
    stages,
    reservedStarts.get(stage) ?? stage.clientRequestId,
  );
  if (key === undefined) return stages;
  const next = { ...stages };
  delete next[key];
  return next;
}

/** Only a draft of the same account can recover a create after a restart. */
export function savedComposerCreate(
  surfaceKey: string,
  draftId: string | null,
): StagedSandbox | null {
  const desktop = desktopUndeliveredSends();
  const stages = useStagedSandboxStore.getState().bySurface;
  const userId = signedInUserId();
  for (const [key, saved] of Object.entries(stages)) {
    if (!key.startsWith(COMPOSER_CREATE_PREFIX) || saved?.userId !== userId)
      continue;
    const sameDraft =
      draftId === null
        ? saved.ownerId === null && saved.composerSurfaceKey === surfaceKey
        : saved.ownerId === draftId;
    if (
      !sameDraft ||
      saved.clientRequestId === null ||
      (desktop && !saved.openTerminal)
    )
      continue;
    if (retiredComposerRecord(key)) continue;
    return saved;
  }
  return null;
}

/** An unreadable record can still own a billed create. Only a successful
 * read showing retirement lets the next press choose a new key. */
function retiredComposerRecord(key: string): boolean {
  if (retiringRecords.has(key)) return true;
  try {
    const name = recordMapStorageKey(stageOptions.name, key);
    const raw = desktopUndeliveredSends()
      ? readUndeliveredSend(name)
      : localStorage.getItem(name);
    return raw === "null" || raw === null;
  } catch {
    return false;
  }
}

/** The Open a change to this surface would retire. A keyless pick retires
 * only a hidden Open of its own owner: a cleanup that runs after another
 * draft became active must not take that draft's billed create. */
function pendingTerminalStage(
  stages: Stages,
  surfaceKey: string,
): StagedSandbox | null {
  const live = stages[surfaceKey];
  if (live && (live.clientRequestId !== null || reservedStarts.has(live)))
    return live;
  const ownerId = live?.ownerId ?? landingDraftIdOfOwnSurfaceKey(surfaceKey);
  return savedTerminalStage(stages, surfaceKey, null, ownerId);
}

function pickedOverOpen(
  stages: Stages,
  surfaceKey: string,
): StagedSandbox | null {
  const live = stages[surfaceKey];
  if (live && (live.clientRequestId !== null || reservedStarts.has(live)))
    return live;
  return savedTerminalStage(
    stages,
    surfaceKey,
    null,
    activeDraftOf(surfaceKey),
  );
}

function activeDraftOf(surfaceKey: string): string | null {
  return isWindowComposerSurfaceKey(surfaceKey)
    ? useLandingDraftStore.getState().activeDraftId
    : landingDraftIdOfOwnSurfaceKey(surfaceKey);
}

/** Only an explicit pick can recover a hidden Open. The panel's terminal
 * actions and pool availability see the live selection alone. */
function savedTerminalStage(
  stages: Stages,
  surfaceKey: string,
  target: StagedSandboxTarget | null,
  draftId: string | null,
): StagedSandbox | null {
  const userId = signedInUserId();
  for (const [key, saved] of Object.entries(stages)) {
    if (
      !key.startsWith(COMPOSER_CREATE_PREFIX) ||
      !saved?.openTerminal ||
      saved.userId !== userId ||
      saved.clientRequestId === null ||
      (target !== null && !sameSavedPick(saved.target, target))
    )
      continue;
    if (
      (saved.ownerId === null
        ? saved.composerSurfaceKey === surfaceKey
        : saved.ownerId === draftId) &&
      !retiredComposerRecord(key)
    )
      return saved;
  }
  return null;
}

/** A blank setup name is resolved once when the draft first creates. */
export function sameSavedPick(
  saved: StagedSandboxTarget,
  expected: StagedSandboxTarget,
): boolean {
  if (saved.kind === "existing" && expected.kind === "existing")
    return (
      saved.sandboxId === expected.sandboxId && saved.hostId === expected.hostId
    );
  const target =
    expected.kind === "new" && expected.name.trim() === ""
      ? { ...expected, name: saved.name }
      : expected;
  return (
    JSON.stringify(stagedTargetToJson(target)) ===
    JSON.stringify(stagedTargetToJson(saved))
  );
}

// A live pick can outlast the record another tab cancelled or completed.
const recoveredOpens = new WeakSet<StagedSandbox>();

function recoveredStage(saved: StagedSandbox): StagedSandbox {
  const stage = {
    ...freshStage(saved.target),
    ownerId: saved.ownerId,
    clientRequestId: saved.clientRequestId,
  };
  if (saved.openTerminal) recoveredOpens.add(stage);
  return stage;
}

/** Window picks are shared by drafts. A pick with no key can take up the
 * active draft's matching Open, even when selected under another draft. */
function matchingOpen(
  stages: Stages,
  surfaceKey: string,
  target: StagedSandboxTarget,
): StagedSandbox | null {
  const live = stages[surfaceKey];
  if (live && live.clientRequestId !== null && !recoveredOpens.has(live))
    return null;
  return savedTerminalStage(
    stages,
    surfaceKey,
    target,
    activeDraftOf(surfaceKey),
  );
}

function retireOpen(stages: Stages, surfaceKey: string): Stages {
  const stage = pendingTerminalStage(stages, surfaceKey);
  if (!stage) return stages;
  const key = composerRecordKey(
    stages,
    reservedStarts.get(stage) ?? stage.clientRequestId,
  );
  const record = key === undefined ? undefined : stages[key];
  if (key === undefined || !record?.openTerminal) return stages;
  if (stages[surfaceKey]?.sendTaken)
    return { ...stages, [key]: { ...record, openTerminal: false } };
  return withoutComposerRecord(stages, surfaceKey);
}

const stageStorage = createPendingStageStorage();
const stageOptions = basePersistOptions(
  persistKey(STORE_KEYS.stagedSandboxSend),
);

function writeStages(stages: Stages): void {
  stageStorage.setItem(
    stageOptions.name,
    JSON.stringify({
      state: { bySurface: persistedStages(stages) },
      version: stageOptions.version,
    }),
  );
}

/** Publish only after read-back. In particular a refused automatic start
 * must not publish a creating stage and roll it back into the same driver. */
function saveStart(
  before: Stages,
  next: Stages,
  surfaceKey: string,
  id: string,
): boolean {
  const current = useStagedSandboxStore.getState().bySurface;
  try {
    writeStages(next);
    if (stageRecordSaved(next, surfaceKey, id)) return true;
  } catch {
    // A full browser and a silently dropped write both refuse this action.
  }
  if (useStagedSandboxStore.getState().bySurface !== current) return false;
  try {
    writeStages(before);
  } catch {
    // The composer and the pending driver still have the original stage.
  }
  return false;
}

function withComposerRecord(
  stages: Stages,
  surfaceKey: string,
  stage: StagedSandbox,
  id: string,
): Stages {
  const key =
    composerRecordKey(stages, id) ?? COMPOSER_CREATE_PREFIX + uuidv4();
  return {
    ...stages,
    [key]: {
      ...freshStage(stage.target),
      clientRequestId: id,
      ownerId: stage.ownerId,
      userId: signedInUserId(),
      composerSurfaceKey: surfaceKey,
      openTerminal: stage.openTerminal,
      pressId: uuidv4(),
    },
  };
}

const reservedStarts = new WeakMap<StagedSandbox, string>();

/** Desktop composer picks are in memory. A queue scan cannot gate them,
 * except for an Open press (`openPressReady`), which may rejoin a saved Open. */
function stageStorageReady(surfaceKey: string): boolean {
  return (
    (desktopUndeliveredSends() && !durableKey(surfaceKey)) ||
    sandboxStorageReady(useStagedSandboxStore.persist)
  );
}

/** A saved Open's create may already be billed. An Open that can create
 * looks for it only in loaded stages, and refuses while they cannot be
 * loaded. An existing sandbox only wakes, so its Open never waits. */
export function openPressReady(target: StagedSandboxTarget): boolean {
  if (target.kind === "existing") return true;
  if (sandboxStorageReady(useStagedSandboxStore.persist)) return true;
  notifySandboxDraftSaveFailed();
  return false;
}

type ComposerPress =
  | "settings-open"
  | Partial<
      Pick<
        StagedSandbox,
        "ownerId" | "chatLaunch" | "sendTaken" | "openTerminal"
      >
    >;

/** A Settings Open only wakes an existing sandbox, even when the pick
 * came back from storage. Replacing a taken send still requires a save. */
function wakesOnly(
  surfaceKey: string,
  press: ComposerPress,
  target: StagedSandboxTarget,
): boolean {
  return (
    press === "settings-open" &&
    target.kind === "existing" &&
    !durableKey(surfaceKey) &&
    useStagedSandboxStore.getState().bySurface[surfaceKey]?.sendTaken !== true
  );
}

// A later press can reuse the same request key without inheriting this exemption.
const unsavedWakes = new WeakSet<StagedSandbox>();

function unsavedWake(stage: StagedSandbox | undefined): boolean {
  return (
    stage?.target.kind === "existing" &&
    stage.openTerminal &&
    !stage.sendTaken &&
    unsavedWakes.has(stage)
  );
}

/** A start waits on the saved stages, except a wake taken unsaved. */
function startReady(surfaceKey: string, stage: StagedSandbox): boolean {
  return unsavedWake(stage) || stageStorageReady(surfaceKey);
}

/** A press can synchronously complete hydration. A setup projection may
 * have acquired its original key while the press was waiting for the scan. */
function pickAfterScan(
  surfaceKey: string,
  source: StagedSandbox | StagedSandboxTarget,
  press: ComposerPress,
): StagedSandbox | StagedSandboxTarget | null {
  if (useStagedSandboxStore.persist.hasHydrated()) return source;
  const target = "kind" in source ? source : source.target;
  if (
    target.kind === "new" &&
    (press === "settings-open" || press.openTerminal === true)
  ) {
    if (!openPressReady(target)) return null;
    // The caller's lookup ran before this load.
    const { bySurface } = useStagedSandboxStore.getState();
    return matchingOpen(bySurface, surfaceKey, target) ?? source;
  }
  if (!wakesOnly(surfaceKey, press, target) && !stageStorageReady(surfaceKey)) {
    if (!desktopUndeliveredSends()) notifySandboxDraftSaveFailed();
    return null;
  }
  if ("kind" in source || source.clientRequestId !== null) return source;
  return readStagedSandbox(surfaceKey);
}

/** A stage the scan recovered keeps its key even for a fresh press. */
function pressKey(
  fresh: boolean,
  recovered: boolean,
  stage: StagedSandbox,
): string {
  return (fresh && !recovered) || stage.clientRequestId === null
    ? uuidv4()
    : stage.clientRequestId;
}

/** A panel action can only rejoin a saved Open through its live pick. */
export function selectedTerminalStage(
  surfaceKey: string,
): StagedSandbox | null {
  const { bySurface } = useStagedSandboxStore.getState();
  const live = bySurface[surfaceKey];
  if (!live) return null;
  const saved = matchingOpen(bySurface, surfaceKey, live.target);
  if (saved) return recoveredStage(saved);
  return recoveredOpens.has(live) ? freshStage(live.target) : live;
}

function stageForPress(
  source: StagedSandbox | StagedSandboxTarget,
  press: ComposerPress,
): StagedSandbox {
  const patch = press === "settings-open" ? { openTerminal: true } : press;
  let current: StagedSandbox;
  if ("kind" in source) current = freshStage(source);
  else if (source.composerSurfaceKey !== undefined)
    current = recoveredStage(source);
  else current = source;
  return {
    ...current,
    ...(patch.ownerId !== undefined && patch.ownerId !== current.ownerId
      ? { chatLaunch: null }
      : {}),
    ...patch,
    target: namedTarget(current.target),
  };
}

/** Save the press's record before it starts. A press that only wakes an
 * existing sandbox starts unsaved when the stages are not loaded or the save
 * fails; any other refused save refuses the press. */
function savePress(
  before: Stages,
  surfaceKey: string,
  press: {
    readonly stage: StagedSandbox;
    readonly id: string;
    readonly wakes: boolean;
    readonly persist: boolean;
  },
): Stages | null {
  const { stage, id, wakes, persist } = press;
  if (!persist) {
    if (
      stage.target.kind === "existing" &&
      stage.openTerminal &&
      !stage.sendTaken
    )
      unsavedWakes.add(stage);
    return before;
  }
  const saved = withComposerRecord(before, surfaceKey, stage, id);
  if (
    (!wakes || stageStorageReady(surfaceKey)) &&
    saveStart(before, saved, surfaceKey, id)
  )
    return saved;
  if (!wakes) {
    notifySandboxDraftSaveFailed();
    return null;
  }
  unsavedWakes.add(stage);
  return before;
}

/** Reserve the real request key before taking a message, replacing a pick,
 * or retiring its create. A press joining a live run never calls begin. */
export function takeComposerStage(
  surfaceKey: string,
  source: StagedSandbox | StagedSandboxTarget,
  fresh: boolean,
  press: ComposerPress,
): boolean {
  const selected = pickAfterScan(surfaceKey, source, press);
  if (selected === null) return false;
  const before = useStagedSandboxStore.getState().bySurface;
  const replacing = "kind" in selected;
  const stage = stageForPress(selected, press);
  const id = pressKey(fresh, selected !== source, stage);
  const persist = mustSaveStart(surfaceKey, stage);
  let saved = savePress(before, surfaceKey, {
    stage,
    id,
    wakes: wakesOnly(surfaceKey, press, stage.target),
    persist,
  });
  if (saved === null) return false;
  // Keep the old pick recoverable until its replacement is verified.
  if (replacing && pickedOverOpen(before, surfaceKey) !== null)
    saved = withoutPickedOverOpen(saved, surfaceKey);
  reservedStarts.set(stage, id);
  const bySurface =
    replacing || before[surfaceKey] === undefined
      ? { ...saved, [surfaceKey]: stage }
      : withStage(saved, surfaceKey, () => stage);
  if (!publishStageStart(before, bySurface, unsavedWake(stage))) {
    if (persist) notifySandboxDraftSaveFailed();
    return false;
  }
  if (replacing) {
    forgetStageLineage(before[surfaceKey]);
    void retireStageCreates(before[surfaceKey], {
      kind: "pick",
      pickedHostId: selected.kind === "existing" ? selected.hostId : null,
    });
  }
  return true;
}

/** A send joining a composer action shares the key reserved for that action. */
export function stagedHandoffKey(stage: StagedSandbox, sendId: string): string {
  return reservedStarts.get(stage) ?? stage.clientRequestId ?? sendId;
}

function namedTarget(target: StagedSandboxTarget): StagedSandboxTarget {
  if (target.kind === "existing") return target;
  const name = stagedSandboxName(target.name);
  return target.name === name ? target : { ...target, name };
}

/** Zustand publishes in memory before persisting. A terminal-only wake
 * can keep that change through progress and handoff even if retiring the
 * old Open still fails. The next accepted write retries the retirement. */
function publishStages(
  before: Stages,
  bySurface: Stages,
  unsaved: boolean,
): void {
  try {
    useStagedSandboxStore.setState({ bySurface });
  } catch (error) {
    if (!unsaved || useStagedSandboxStore.getState().bySurface !== bySurface)
      throw error;
    holdRetiredRecords(before, bySurface);
  }
}

/** If another pending record cannot be read, leave the picker available
 * to the next press. */
function publishStageStart(
  before: Stages,
  bySurface: Stages,
  unsaved: boolean,
): boolean {
  if (useStagedSandboxStore.getState().bySurface !== before) return false;
  try {
    publishStages(before, bySurface, unsaved);
    return true;
  } catch {
    if (useStagedSandboxStore.getState().bySurface !== bySurface) return false;
    try {
      useStagedSandboxStore.setState({ bySurface: before });
    } catch {
      // The visible pick is already restored.
    }
    return false;
  }
}

function prepareStageStart(
  surfaceKey: string,
  stage: StagedSandbox,
  before: Stages,
  next: Stages,
): Stages | null {
  const active = next[surfaceKey];
  if (active === undefined || active.clientRequestId === null) return null;
  if (
    desktopUndeliveredSends() &&
    (durableKey(surfaceKey) || !active.openTerminal)
  )
    return next;
  const { clientRequestId } = active;
  if (
    stage.failure !== null &&
    surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)
  ) {
    pendingRetries.set(active, stage);
    return next;
  }
  // A taken pick already owns the verified record for this gesture.
  if (reservedStarts.has(stage)) return next;
  const saved = durableKey(surfaceKey)
    ? next
    : withComposerRecord(next, surfaceKey, active, clientRequestId);
  return saveStart(before, saved, surfaceKey, clientRequestId) ? saved : null;
}

function commitStageStart(
  surfaceKey: string,
  stage: StagedSandbox,
  before: Stages,
  next: Stages,
): boolean {
  const start = prepareStageStart(surfaceKey, stage, before, next);
  if (start === null || !publishStageStart(before, start, unsavedWake(stage)))
    return false;
  const active = start[surfaceKey];
  if (
    active === undefined ||
    (desktopUndeliveredSends() &&
      !stagedCreateKeySaved(surfaceKey, active.clientRequestId))
  )
    return false;
  // A synchronous subscriber can replace the pick during publication.
  return readStagedSandbox(surfaceKey) === active;
}

export const useStagedSandboxStore = create<StagedSandboxStoreState>()(
  persist(
    (set, get) => ({
      bySurface: {},
      teardowns: 0,
      stage: (surfaceKey, target) => {
        const saved = matchingOpen(get().bySurface, surfaceKey, target);
        if (saved) {
          get().restore(surfaceKey, saved);
          return;
        }
        forgetStageLineage(get().bySurface[surfaceKey]);
        set((state) => ({
          bySurface: {
            ...withoutComposerRecord(state.bySurface, surfaceKey),
            [surfaceKey]: freshStage(target),
          },
        }));
      },
      restore: (surfaceKey, saved) => {
        forgetStageLineage(get().bySurface[surfaceKey]);
        set((state) => ({
          bySurface: {
            ...state.bySurface,
            [surfaceKey]: recoveredStage(saved),
          },
        }));
      },
      clear: (surfaceKey) => {
        const before = get().bySurface;
        const remaining = withoutComposerRecord(before, surfaceKey);
        if (before[surfaceKey] === undefined && remaining === before) return;
        forgetStageLineage(before[surfaceKey]);
        const next = { ...remaining };
        delete next[surfaceKey];
        publishStages(before, next, unsavedWake(before[surfaceKey]));
      },
      pick: (surfaceKey, target, pickedHostId) => {
        const stage = get().bySurface[surfaceKey];
        const before = get().bySurface;
        // A pick stands even when its write is refused: Zustand publishes
        // before it persists, and the retired Open stays retired.
        if (target === null || !matchingOpen(before, surfaceKey, target)) {
          const retired = withoutPickedOverOpen(before, surfaceKey);
          try {
            set({ bySurface: retired });
          } catch {
            holdRetiredRecords(before, retired);
          }
        }
        try {
          if (target === null) get().clear(surfaceKey);
          else get().stage(surfaceKey, target);
        } catch {
          // Published in memory; the next accepted write saves it.
        }
        return retireStageCreates(stage, { kind: "pick", pickedHostId });
      },
      close: (surfaceKey, ownerId) => {
        const stage = get().bySurface[surfaceKey];
        if (
          stage === undefined ||
          (stage.ownerId ?? stageCreates.get(stage)?.ownerId ?? null) !==
            ownerId ||
          stage.target.kind !== "new" ||
          stage.phase === "handoff" ||
          stage.keptCreateRequestId === stage.clientRequestId ||
          (stage.clientRequestId === null && !stageCreates.has(stage))
        )
          return null;
        get().clear(surfaceKey);
        void retireStageCreates(stage, { kind: "close" });
        return stage.target;
      },
      begin: (surfaceKey, fresh, now, resume) => {
        const stage = get().bySurface[surfaceKey];
        if (stage === undefined) return null;
        if (!startReady(surfaceKey, stage)) return null;
        const creates = stageCreates.get(stage);
        if (creates?.move !== undefined) return null;
        const reserved = reservedStarts.get(stage);
        const clientRequestId =
          reserved ??
          (fresh || stage.clientRequestId === null
            ? uuidv4()
            : stage.clientRequestId);
        const resumed = resume && !fresh && stage.startedAt !== null;
        const before = get().bySurface;
        if (before[surfaceKey] !== stage) return null;
        const next = withStage(before, surfaceKey, (current) => ({
          ...current,
          phase: "creating",
          target: namedTarget(current.target),
          clientRequestId,
          createdSandboxId: fresh ? null : current.createdSandboxId,
          createdHostId: fresh ? null : current.createdHostId,
          rateLimited: fresh ? false : current.rateLimited,
          startedAt: resumed ? current.startedAt : now,
          step: resumed ? current.step : "creating",
          failure: null,
        }));
        if (!commitStageStart(surfaceKey, stage, before, next)) return null;
        if (creates !== undefined && clientRequestId !== stage.clientRequestId)
          delete creates.request;
        return clientRequestId;
      },
      rejoin: (surfaceKey) =>
        set((state) => ({
          bySurface: withStage(state.bySurface, surfaceKey, (stage) => ({
            ...stage,
            phase: "creating",
          })),
        })),
      report: (surfaceKey, patch) => {
        const before = get().bySurface;
        let bySurface = withStage(before, surfaceKey, (stage) => ({
          ...stage,
          ...(patch.ownerId !== undefined && patch.ownerId !== stage.ownerId
            ? { chatLaunch: null }
            : {}),
          ...patch,
        }));
        const updated = bySurface[surfaceKey];
        if (patch.step !== undefined && updated !== undefined)
          savedApplying.delete(updated);
        if (patch.openTerminal === false)
          bySurface = retireOpen(bySurface, surfaceKey);
        else if (updated?.failure && stagedCreateNeedsFreshKey(updated))
          bySurface = withoutComposerRecord(bySurface, surfaceKey);
        publishStages(before, bySurface, unsavedWake(updated));
      },
      cancel: (surfaceKey) =>
        set((state) => ({
          bySurface: withStage(
            retireOpen(state.bySurface, surfaceKey),
            surfaceKey,
            (stage) => {
              forgetStageLaunch(stage);
              // The key stays while a create may have been accepted, so the next
              // send names it again rather than billing a second sandbox; so do
              // its times, for a send that takes up the run still on its way.
              if (
                stageCreates.get(stage)?.move !== undefined ||
                !stagedCreateNeedsFreshKey(stage)
              ) {
                return {
                  ...stage,
                  phase: "staged",
                  openTerminal: false,
                  failure: null,
                };
              }
              return {
                ...stage,
                phase: "staged",
                openTerminal: false,
                clientRequestId: null,
                startedAt: null,
                failure: null,
              };
            },
          ),
        })),
      requestRetry: async (surfaceKey, userId, action) => {
        if ((useAuthStore.getState().profile?.userId ?? null) !== userId)
          return null;
        const stage = get().bySurface[surfaceKey];
        if (
          stage === undefined ||
          !surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)
        )
          return null;
        const id = requestPendingStageRetry({
          name: persistKey(STORE_KEYS.stagedSandboxSend),
          surfaceKey,
          userId,
          clientRequestId: stage.clientRequestId,
          sendId: surfaceKey.slice(PENDING_SEND_SURFACE_PREFIX.length),
          action,
        });
        if (id !== null) await useStagedSandboxStore.persist.rehydrate();
        return id;
      },
      clearAll: () =>
        set((state) => {
          for (const stage of Object.values(state.bySurface))
            forgetStageLineage(stage);
          return {
            bySurface: persistedStages(state.bySurface),
            teardowns: state.teardowns + 1,
          };
        }),
    }),
    {
      ...stageOptions,
      storage: createJSONStorage(() => stageStorage),
      partialize: (state) => ({ bySurface: persistedStages(state.bySurface) }),
      merge: (persisted, current) => {
        const restored = (
          persisted as
            | Partial<Pick<StagedSandboxStoreState, "bySurface">>
            | undefined
        )?.bySurface;
        if (restored !== undefined) {
          for (const stage of Object.values(restored)) {
            if (stage?.step === "applying") savedApplying.add(stage);
          }
        }
        for (const [key, stage] of Object.entries(current.bySurface)) {
          if (
            durableKey(key) ||
            (restored !== undefined && Object.hasOwn(restored, key))
          )
            forgetStageLineage(stage);
        }
        return {
          ...current,
          bySurface: {
            // A cross-window reload must keep unsubmitted composer picks.
            ...Object.fromEntries(
              Object.entries(current.bySurface).filter(
                ([key]) => !durableKey(key),
              ),
            ),
            ...restored,
          },
        };
      },
    },
  ),
);

installCrossWindowRehydrate(
  useStagedSandboxStore,
  persistKey(STORE_KEYS.stagedSandboxSend),
);

/**
 * Called while the outgoing bearer is still live. A known awake sandbox can
 * be stopped in this call stack without delaying the identity change.
 */
export function retireStagedCreatesBeforeSignOut(): void {
  for (const stage of Object.values(
    useStagedSandboxStore.getState().bySurface,
  )) {
    void retireStageCreates(stage, { kind: "sign-out" });
  }
}

/** Attach cleanup at dispatch and keep the identity through an idempotent replay. */
export function trackStagedCreate(
  surfaceKey: string,
  clientRequestId: string,
  cleanup: StageCreateCleanup,
): ((created: ObservedStageCreate) => void) | undefined {
  const stage = readStagedSandbox(surfaceKey);
  if (stage?.clientRequestId !== clientRequestId) return;
  const creates: TrackedStageCreates = stageCreates.get(stage) ?? {
    ownerId: stage.ownerId,
  };
  const request =
    creates.request?.clientRequestId === clientRequestId
      ? creates.request
      : { clientRequestId, cleanup, observed: null };
  creates.request = request;
  stageCreates.set(stage, creates);
  return (created) => {
    request.observed = created;
  };
}

interface StagedSandboxMove {
  readonly releaseReturned: () => void;
  readonly current: () => boolean;
  readonly finish: (moved: boolean) => void;
}

/** A move has already captured the target and request key for the destination. */
export function stagedSandboxMoveInFlight(surfaceKey: string): boolean {
  const stage = readStagedSandbox(surfaceKey);
  return stage !== null && stageCreates.get(stage)?.move !== undefined;
}

/** Holds ownership until the destination's copy of the draft is confirmed. */
export function holdStagedSandboxMove(
  surfaceKey: string,
  stage: StagedSandbox,
): StagedSandboxMove | null {
  const creates: TrackedStageCreates = stageCreates.get(stage) ?? {
    ownerId: stage.ownerId,
  };
  if (creates.move !== undefined) return null;
  const move: NonNullable<TrackedStageCreates["move"]> = {
    stopOnFailure: undefined,
  };
  creates.move = move;
  stageCreates.set(stage, creates);
  const attached = (): boolean => {
    const active = readStagedSandbox(surfaceKey);
    return active !== null && stageCreates.get(active) === creates;
  };
  const current = (): boolean =>
    attached() &&
    readStagedSandbox(surfaceKey)?.clientRequestId === stage.clientRequestId;
  return {
    current,
    // Only the stage this hold took gets it back. A stage picked or closed
    // meanwhile is no longer this hold's to return.
    releaseReturned: () => {
      if (creates.move === move && current()) delete creates.move;
    },
    finish: (transferred) => {
      if (creates.move !== move) return;
      delete creates.move;
      if (!transferred) {
        void move.stopOnFailure?.();
        // An own-stage release may have stood down while the move was pending.
        for (const listener of handoffOwnerGoneListeners) listener(surfaceKey);
        return;
      }
      const active = readStagedSandbox(surfaceKey);
      if (
        active !== null &&
        active.clientRequestId === stage.clientRequestId &&
        stageCreates.get(active) === creates
      ) {
        stageCreates.delete(active);
        useStagedSandboxStore.getState().clear(surfaceKey);
      }
    },
  };
}

/** Publish the entire retry as the final write before dispatch. */
export function commitPendingStageStart(
  surfaceKey: string,
  clientRequestId: string,
): boolean {
  if (desktopUndeliveredSends()) return true;
  const { bySurface } = useStagedSandboxStore.getState();
  const stage = bySurface[surfaceKey];
  if (stage?.clientRequestId !== clientRequestId) return false;
  const prior = pendingRetries.get(stage);
  if (prior === undefined)
    return (
      unsavedWake(stage) || stagedCreateKeySaved(surfaceKey, clientRequestId)
    );
  pendingRetries.delete(stage);
  if (
    saveStart(
      { ...bySurface, [surfaceKey]: prior },
      bySurface,
      surfaceKey,
      clientRequestId,
    )
  )
    return true;
  pendingRetries.set(stage, prior);
  return false;
}

export function restorePendingStageRetry(
  surfaceKey: string,
  stage: StagedSandbox,
): StagedSandbox {
  const prior = pendingRetries.get(stage);
  if (prior === undefined) return stage;
  const { bySurface } = useStagedSandboxStore.getState();
  try {
    useStagedSandboxStore.setState({
      bySurface: { ...bySurface, [surfaceKey]: prior },
    });
  } catch {
    // The original failure is still the last complete attempt.
  }
  return prior;
}

/**
 * A write can be silently refused. Read back the pending stage's create
 * key before using it, including when another window changed the record.
 */
export function stagedCreateKeySaved(
  surfaceKey: string,
  clientRequestId: string | null,
): boolean {
  if (desktopUndeliveredSends()) {
    if (!surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)) return true;
    try {
      const raw = readUndeliveredSend(
        recordMapStorageKey(stageOptions.name, surfaceKey),
      );
      const stored: unknown = raw === null ? null : JSON.parse(raw);
      return (
        typeof stored === "object" &&
        stored !== null &&
        "clientRequestId" in stored &&
        stored.clientRequestId === clientRequestId
      );
    } catch {
      return false;
    }
  }
  return stageRecordSaved(
    useStagedSandboxStore.getState().bySurface,
    surfaceKey,
    clientRequestId,
  );
}

function stageRecordSaved(
  stages: Stages,
  surfaceKey: string,
  clientRequestId: string | null,
): boolean {
  const recordKey = durableKey(surfaceKey)
    ? surfaceKey
    : composerRecordKey(stages, clientRequestId);
  if (recordKey === undefined) return false;
  const stage = stages[recordKey];
  if (stage?.clientRequestId !== clientRequestId) return false;
  try {
    const key = recordMapStorageKey(stageOptions.name, recordKey);
    // A restored draft can already have this key. Verify this press's
    // stage, excluding the retry mailbox which lives in another record.
    const { retryRequest: _request, ...progress } = stage;
    const saved = desktopUndeliveredSends()
      ? readUndeliveredSend(key)
      : localStorage.getItem(key);
    return saved === JSON.stringify(progress);
  } catch {
    return false;
  }
}

/**
 * Keep the original create key when a pending send takes the stage.
 * Restoration must not replace a newer choice on either surface.
 */
export function handOverStagedSandbox(input: {
  readonly fromSurfaceKey: string;
  readonly toSurfaceKey: string;
  readonly userId: string | null;
  readonly stage: StagedSandbox;
  readonly current: () => boolean;
  readonly patch: Pick<
    StagedSandbox,
    "clientRequestId" | "ownerId" | "sendTaken" | "openTerminal"
  >;
  readonly restoreCurrent: (() => boolean) | null;
}): {
  readonly restore: () => boolean;
  readonly isCurrent: () => boolean;
  readonly canRestore: () => boolean;
  readonly complete: () => void;
  readonly uncertain: boolean;
} | null {
  const {
    fromSurfaceKey,
    toSurfaceKey,
    userId,
    stage,
    current,
    patch,
    restoreCurrent,
  } = input;
  const creates = stageCreates.get(stage);
  const launch = stage.chatLaunch ?? null;
  let launchToken: object | undefined;
  const source = useStagedSandboxStore.getState().bySurface;
  const key = composerRecordKey(
    source,
    reservedStarts.get(stage) ?? stage.clientRequestId,
  );
  const record = key === undefined ? undefined : source[key];
  // Written inside the store update: a holder, so a check before the update
  // does not narrow what is read after it.
  const handover: {
    adopted: StagedSandbox | null;
    adoptedMap: StagedSandboxStoreState["bySurface"] | null;
    lineage: StagedSandboxLineage | undefined;
  } = { adopted: null, adoptedMap: null, lineage: undefined };
  const isCurrent = (): boolean =>
    handover.adopted !== null &&
    useStagedSandboxStore.getState().bySurface[toSurfaceKey] ===
      handover.adopted;
  const canRestore = (): boolean => {
    const bySurface = useStagedSandboxStore.getState().bySurface;
    return (
      handover.adopted !== null &&
      bySurface === handover.adoptedMap &&
      bySurface[toSurfaceKey] === handover.adopted &&
      bySurface[fromSurfaceKey] === undefined
    );
  };
  const complete = (): void => {
    if (key === undefined || record === undefined) return;
    const state = useStagedSandboxStore.getState();
    const saved = state.bySurface[key];
    if (restoreCurrent !== null) {
      if (saved !== record || !canRestore()) return;
      // Only this retirement may advance the guarded handoff. Bind its map
      // before publication so a subscriber's newer pick still blocks undo.
      const next = { ...state.bySurface };
      delete next[key];
      handover.adoptedMap = next;
      forgetStageLineage(record);
      useStagedSandboxStore.setState({ bySurface: next });
      return;
    }
    if (
      saved === record ||
      (record.pressId !== undefined && saved?.pressId === record.pressId)
    )
      state.clear(key);
  };
  const restore = (): boolean => {
    const result = { restored: false };
    try {
      useStagedSandboxStore.setState((state) => {
        if (
          handover.adopted === null ||
          state.bySurface[toSurfaceKey] !== handover.adopted
        )
          return state;
        const sourceEmpty = state.bySurface[fromSurfaceKey] === undefined;
        const exact = state.bySurface === handover.adoptedMap && sourceEmpty;
        if (restoreCurrent !== null && (!exact || !restoreCurrent()))
          return state;
        const next = { ...state.bySurface };
        delete next[toSurfaceKey];
        // Without an owner check, a write to another surface does not cost the
        // stage its way back; a newer choice on the source still keeps it out.
        if (restoreCurrent === null ? sourceEmpty : exact) {
          if (creates !== undefined) stageCreates.set(stage, creates);
          // The stage comes back as the same selection, so whoever pressed Send
          // on it still holds it.
          if (handover.lineage !== undefined)
            stageLineages.set(stage, handover.lineage);
          if (launch !== null && launchToken !== undefined)
            launchTokens.set(launch, launchToken);
          next[fromSurfaceKey] = stage;
          if (
            restoreCurrent !== null &&
            key !== undefined &&
            record !== undefined
          )
            next[key] = record;
          result.restored = true;
        }
        return { bySurface: next };
      });
    } catch (error) {
      if (restoreCurrent !== null) throw error;
      // A full browser may still have published the original pick in memory.
    }
    return (
      result.restored &&
      readStagedSandbox(fromSurfaceKey) === stage &&
      readStagedSandbox(toSurfaceKey) === null
    );
  };
  try {
    useStagedSandboxStore.setState((state) => {
      if (
        state.bySurface[fromSurfaceKey] !== stage ||
        state.bySurface[toSurfaceKey] !== undefined ||
        stageCreates.get(stage)?.move !== undefined ||
        !current()
      )
        return state;
      handover.lineage = stageLineages.get(stage);
      if (launch !== null) launchToken = launchTokens.get(launch);
      forgetStageLineage(stage);
      stageCreates.delete(stage);
      handover.adopted = {
        ...stage,
        ...(patch.ownerId !== stage.ownerId ? { chatLaunch: null } : {}),
        ...patch,
        userId,
      };
      const next = { ...state.bySurface, [toSurfaceKey]: handover.adopted };
      delete next[fromSurfaceKey];
      handover.adoptedMap = next;
      return { bySurface: next };
    });
  } catch (error) {
    // A guarded write can throw after publishing. Keep its exact stage until
    // its caller has fresh source authority and an exact settlement witness.
    if (restoreCurrent !== null && handover.adopted !== null)
      return { restore, isCurrent, canRestore, complete, uncertain: true };
    restore();
    throw error;
  }
  return handover.adopted === null
    ? null
    : { restore, isCurrent, canRestore, complete, uncertain: false };
}

/** A terminal can open directly while the stage is still waiting on setup. */
export function markStagedSandboxInUse(
  surfaceKey: string,
  hostId: string,
): void {
  const stage = readStagedSandbox(surfaceKey);
  if (stage?.createdHostId !== hostId) return;
  stageCreates.delete(stage);
  useStagedSandboxStore.getState().report(surfaceKey, {
    handedOffSandboxId: stage.createdSandboxId,
  });
}

/**
 * Says when a draft that owns a handoff is gone for good, once its phase 2 is
 * no longer mounted: `onGone` runs then (at once when it already is), and the
 * returned function stops watching. A modal's or a picker's owner is gone as
 * it unmounts ({@link ownerGoneOnUnmount}); a start page's draft is gone when
 * it closes, not when its composer unmounts for a draft switch or eviction.
 */
export type HandoffOwnerWatch = (onGone: () => void) => () => void;

export const ownerGoneOnUnmount: HandoffOwnerWatch = (onGone) => {
  onGone();
  return () => undefined;
};

interface HandoffOwner {
  /** Its mounted phase 2s; a remount holds it again before the release acts. */
  mounted: number;
  /** Set while it is unmounted but not gone. */
  stopWatching: (() => void) | null;
  /** Mounted phase-2 claimants, removed with their owning effect. */
  claimants: Set<() => void>;
}

const handoffOwners = new Map<string, HandoffOwner>();

const handoffOwnerGoneListeners = new Set<(surfaceKey: string) => void>();

/**
 * Runs `listener` with the surface key each time a draft holding a stage is
 * gone ({@link holdHandoffOwner}), after the store has dropped its send. The
 * staged run listens: a stage no composer can draw is its to release.
 */
export function onHandoffOwnerGone(
  listener: (surfaceKey: string) => void,
): () => void {
  handoffOwnerGoneListeners.add(listener);
  return () => {
    handoffOwnerGoneListeners.delete(listener);
  };
}

function handoffOwnerKey(surfaceKey: string, ownerId: string | null): string {
  return `${surfaceKey}\u0000${ownerId ?? ""}`;
}

/**
 * Whether the draft that sent on a surface is still there to resubmit: its
 * phase 2 mounted, or unmounted but not gone.
 */
export function handoffOwnerLive(
  surfaceKey: string,
  ownerId: string | null,
): boolean {
  return handoffOwners.has(handoffOwnerKey(surfaceKey, ownerId));
}

/** Attach only while this exact owner has a mounted phase-2 consumer. */
export function attachHandoffOwnerClaimant(
  surfaceKey: string,
  ownerId: string | null,
  claimant: () => void,
): () => void {
  const owner = handoffOwners.get(handoffOwnerKey(surfaceKey, ownerId));
  if (owner === undefined) return () => undefined;
  owner.claimants.add(claimant);
  return () => {
    owner.claimants.delete(claimant);
  };
}

/** Ask one mounted owner to read its pending explicit Retry. */
export function wakeHandoffOwner(
  surfaceKey: string,
  ownerId: string | null,
): void {
  const owner = handoffOwners.get(handoffOwnerKey(surfaceKey, ownerId));
  owner?.claimants.values().next().value?.();
}

/**
 * Holds a draft's phase 2 mounted for a surface. Once none is mounted and the
 * draft is gone (`watch`), its send is abandoned, the draft kept: a handoff
 * still waiting on it is cleared (the sandbox stays awake), and a stage still
 * on its way, or stopped short, is left to the surface's next send or line
 * action to claim, with any terminal ask it carries. A landing draft's own
 * stage has no other surface to claim it, so the staged run releases it
 * ({@link onHandoffOwnerGone}).
 */
export function holdHandoffOwner(
  surfaceKey: string,
  ownerId: string | null,
  watch: HandoffOwnerWatch,
): () => void {
  const key = handoffOwnerKey(surfaceKey, ownerId);
  const owner = handoffOwners.get(key) ?? {
    mounted: 0,
    stopWatching: null,
    claimants: new Set<() => void>(),
  };
  handoffOwners.set(key, owner);
  owner.mounted += 1;
  owner.stopWatching?.();
  owner.stopWatching = null;
  const gone = (): void => {
    if (handoffOwners.get(key) !== owner || owner.mounted > 0) return;
    handoffOwners.delete(key);
    owner.stopWatching?.();
    owner.stopWatching = null;
    const stage = readStagedSandbox(surfaceKey);
    if (stage !== null && stage.sendTaken && stage.ownerId === ownerId) {
      if (stage.phase === "creating" || stage.phase === "staged") {
        useStagedSandboxStore.getState().report(surfaceKey, {
          sendTaken: false,
          ownerId: null,
          chatLaunch: null,
        });
      } else if (stage.failure === null) {
        useStagedSandboxStore.getState().clear(surfaceKey);
      }
    }
    for (const listener of handoffOwnerGoneListeners) listener(surfaceKey);
  };
  return () => {
    owner.mounted -= 1;
    if (owner.mounted > 0) return;
    // After the commit: a remount holds it again before this runs.
    queueMicrotask(() => {
      if (handoffOwners.get(key) !== owner || owner.mounted > 0) return;
      const stop = watch(gone);
      if (handoffOwners.get(key) === owner && owner.mounted === 0) {
        owner.stopWatching = stop;
      } else {
        stop();
      }
    });
  };
}

/** The stage a surface holds, or `null`. */
export function useStagedSandbox(surfaceKey: string): StagedSandbox | null {
  return useStagedSandboxStore((s) => s.bySurface[surfaceKey] ?? null);
}

export function readStagedSandbox(surfaceKey: string): StagedSandbox | null {
  return useStagedSandboxStore.getState().bySurface[surfaceKey] ?? null;
}

/** Whether main's stored text `raw` holds this stage, compared as stored; a Retry request is not stored. */
export function stagedSandboxRecordMatches(
  raw: string | null,
  stage: StagedSandbox,
): boolean {
  const { retryRequest: _retryRequest, ...stored } = stage;
  return storedJsonEquals(raw, stored);
}
