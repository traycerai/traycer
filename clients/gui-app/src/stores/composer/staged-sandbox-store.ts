import { isWebApp } from "@/lib/mobile-app";
import type { SendPreview } from "@traycer/protocol/environment/environment-operations";
import type { EnvironmentBinding } from "@traycer/protocol/environment/multi-environment";
import { jsonValuesEqual, storedJsonEquals } from "@/lib/json-values-equal";
import {
  sameCreatePayer,
  type StoredReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import type { StagedCreateOrigin } from "@/lib/sandboxes/returned-sandbox-target";
import { readDefaultTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  isTaskTerminalSurface,
  isWindowComposerSurfaceKey,
  newBotTaskOfStage,
  landingDraftIdOfOwnSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import type {
  SandboxRateLimit,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxSettingsSteps } from "@traycer/protocol/host/sandbox-settings";
import type { PendingStageRetryAction } from "@/lib/sandboxes/pending-sandbox-send-transition";
import type { RunHistoryOverride } from "./composer-toolbar-store";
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
import { accountContextsEqual } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createPendingStageStorage,
  readTerminalRequest,
  releaseTerminalRequestLive,
  requestPendingStageRetry,
  swapTerminalRequest,
  swapTerminalRequestIf,
  type PendingStageRetryRequest,
} from "@/lib/sandboxes/pending-stage-storage";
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
 * A stage belongs to the draft in front of the person, so it lives in memory
 * only: a reload or a restart starts with nothing staged. The one exception is
 * a send already handed to its task ({@link PENDING_SEND_SURFACE_PREFIX}): its
 * stage is persisted, so a reload observes the same create, under the same
 * key, and never makes a second sandbox. A terminal opened on a draft or a
 * task tab keeps only its create request, saved apart from the stages
 * ({@link saveTerminalRequest}); its draft or tab stages that again.
 */
export type StagedSandboxTarget =
  | {
      readonly kind: "new";
      readonly environmentId?: string;
      readonly configuration: StageConfiguration;
      readonly shape: StageShape;
      readonly name: string;
      /** The class's wake string, or `null` for a class this build does not know. */
      readonly wakeString: string | null;
      /**
       * Who the person chose to pay for this sandbox of their own. Absent
       * while they left it to the default.
       */
      readonly account?: AccountContext;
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

/** The setup line's step: the last one reported, and since when. */
export type StagedSandboxStep =
  | "creating"
  | "booting"
  | "applying"
  | "delivering";

/** Failed after the create was accepted, or the wake failed. */
interface StagedSandboxFailedDetail {
  readonly kind: "failed";
  readonly code: string;
  readonly step: StagedSandboxStep;
  /** The server's failure code for a wake it refused; absent otherwise. */
  readonly failureCode?: string;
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
  | { readonly kind: "refused"; readonly message: string }
  | StagedSandboxFailedDetail
  /** Awake, but the configuration's settings did not apply. */
  | {
      readonly kind: "settings";
      readonly code: string;
      readonly steps?: SandboxSettingsSteps | null;
    }
  /** The budget ran out with the sandbox still on its way. */
  | { readonly kind: "timed-out"; readonly step: StagedSandboxStep }
  /** A cancelled wake or a return to rest ends the wait until the next gesture. */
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
  readonly historyOverride: RunHistoryOverride | undefined;
}

export interface StagedSandbox extends StagedCreateOrigin {
  readonly sandboxPreview?: SendPreview;
  readonly sandboxBinding?: EnvironmentBinding;
  /** Preparation before Send only places the draft and its workspace. */
  readonly draftStart?: boolean;
  /** Account that owns a persisted pending-send stage. */
  readonly userId?: string | null;
  /** The original create bound and this driver's post-preflight clock; absent on legacy stages. */
  readonly createAttempt?: {
    readonly budgetMs: number;
    readonly startedAt: number;
  } | null;
  /** The create's latest quota wait, refreshed by accepted and polled rows. */
  readonly rateLimit?: SandboxRateLimit | null;
  /** A reloaded send must not follow a replacement Start or Resume. */
  readonly wakeOperationId?: string | null;
  /** A same-account window asks the exclusive owner to retry this stage. */
  readonly retryRequest?: PendingStageRetryRequest;
  /** Only the owner acknowledges a mailbox request after executing its retry. */
  readonly retryHandledId?: string;
  readonly target: StagedSandboxTarget;
  readonly phase: StagedSandboxPhase;
  /**
   * The create's idempotency key, one per send: minted when a send starts
   * and reused by every repeat of that send (Keep waiting, Retry), so the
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
  /**
   * Who pays for the created sandbox, as its create answered, which need not
   * be who the create named. Its listed row says so from then on.
   */
  readonly createdAccount?: AccountContext;
  /**
   * Who a press was shown would pay, for the key its run makes. It can wait
   * for a check, and the default can change before that ends.
   */
  readonly pressedAccount?: AccountContext;
  /**
   * The account the Traycer chat this sandbox is for names. It pays for the
   * sandbox too unless the person chose another for that, and follows the chat
   * while it is being written.
   */
  readonly chatAccount?: AccountContext;
  /** When the first action ran (epoch ms); `null` while staged. */
  readonly startedAt: number | null;
  readonly step: StagedSandboxStep;
  /** When `step` was last reported (epoch ms). */
  readonly stepAt: number | null;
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
    case "unverified":
    case "failed":
    case "settings":
    case "timed-out":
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

/** The account the stage's create named; `null` before it has a key. */
export function stagedCreateAccount(
  stage: StagedSandbox,
): AccountContext | null {
  return stage.clientRequestId === null
    ? null
    : (stage.createAccount ?? { type: "PERSONAL" });
}

/** Who the person chose to pay for the new sandbox; `null` for no choice. */
export function chosenCreateAccount(
  target: StagedSandboxTarget,
): AccountContext | null {
  return target.kind === "new" ? (target.account ?? null) : null;
}

/**
 * Who a key made now names: who a waiting press was shown, else the person's
 * choice for this sandbox, else its chat's account. `null` leaves it to the
 * default.
 */
export function freshCreateAccount(
  stage: StagedSandbox,
): AccountContext | null {
  return (
    stage.pressedAccount ??
    chosenCreateAccount(stage.target) ??
    stage.chatAccount ??
    null
  );
}

/**
 * The account its next create names: the one its key went out with, else
 * {@link freshCreateAccount}.
 */
export function nextCreateAccount(stage: StagedSandbox): AccountContext | null {
  return stagedCreateNeedsFreshKey(stage)
    ? freshCreateAccount(stage)
    : stagedCreateAccount(stage);
}

/**
 * Who pays for the stage's sandbox of the person's own: its row's account,
 * else its create's. `null` leaves it to the default.
 */
export function stagePayer(
  stage: StagedSandbox,
  listedAccount: AccountContext | null,
): AccountContext | null {
  if (listedAccount !== null) return listedAccount;
  return stage.target.kind === "existing"
    ? { type: "PERSONAL" }
    : (stage.createdAccount ??
        stagedCreateAccount(stage) ??
        freshCreateAccount(stage));
}

/** Who a press on the stage is shown will pay; read as the press is made. */
export function pressedCreateAccount(stage: StagedSandbox): AccountContext {
  return nextCreateAccount(stage) ?? readDefaultTraycerAccount();
}

/**
 * The stage's sandbox rested on its own while its delivery waited: it had
 * woken (the settings step is reported only once its row reads awake, and a
 * handoff only once it is ready) and is listed suspended or stopped now.
 * Nobody asked for that rest, so nothing wakes it and the delivery is over.
 * A send, Keep waiting or Retry starts the wait again from its first step, so
 * its own wake never reads as one; a reload's run is nobody's gesture, so what
 * it finds at rest counts whatever the step. Settings that didn't apply keep their own
 * line, which says the sandbox's state.
 */
export function stagedSandboxRested(
  stage: StagedSandbox,
  resting: boolean,
): boolean {
  if (!resting || stage.failure?.kind === "settings") return false;
  if (stage.phase === "handoff" || stage.failure?.kind === "rested")
    return true;
  return (
    stage.phase === "creating" &&
    (stage.step === "applying" || stage.step === "delivering")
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
  /**
   * What each composer's Traycer chat names as its account, for a sandbox not
   * staged yet. Absent where the chat names none.
   */
  readonly chatAccounts: Readonly<Partial<Record<string, AccountContext>>>;
  /** The account the Traycer chat written on a surface names now. */
  readonly setChatAccount: (
    surfaceKey: string,
    account: AccountContext | null,
  ) => void;
  /** Stages a pick, replacing whatever the surface had staged. */
  readonly stage: (surfaceKey: string, target: StagedSandboxTarget) => void;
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
  /** The running create names its checked target in place. */
  readonly setTarget: (surfaceKey: string, target: StagedSandboxTarget) => void;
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
        | "createTaskId"
        | "createAccount"
        | "pressedAccount"
        | "createdAccount"
        | "keptCreateRequestId"
        | "ownerId"
        | "createdSandboxId"
        | "createdHostId"
        | "sandboxPreview"
        | "sandboxBinding"
        | "startedAt"
        | "step"
        | "stepAt"
        | "failure"
        | "rateLimit"
        | "wakeOperationId"
        | "chatLaunch"
        | "openTerminal"
        | "draftStart"
        | "sendTaken"
        | "handedOffSandboxId"
        | "retryHandledId"
        | "createAttempt"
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
  retired?: StageCreateRetirement;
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
  draftSendChecks: number;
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

/**
 * The running create can normalize its own older target's name; that rename
 * keeps the stage's Send claim. Returns the launch whose claim it keeps.
 */
function launchKeptByRename(
  stage: StagedSandbox | undefined,
  target: StagedSandboxTarget,
): StagedChatLaunch | null {
  if (stage?.phase !== "creating") return null;
  const previous = stage.target;
  if (previous.kind !== "new" || target.kind !== "new") return null;
  const trimmed = previous.name.trim();
  const naming =
    previous.configuration === target.configuration &&
    previous.shape === target.shape &&
    previous.wakeString === target.wakeString &&
    previous.account === target.account &&
    previous.name !== target.name &&
    (trimmed === ""
      ? /^sandbox-[a-z0-9]{4}$/.test(target.name)
      : target.name === trimmed);
  return naming ? (stage.chatLaunch ?? null) : null;
}

/** A first answer fills both ids without replacing the attempt a press took. */
function draftCreateReported(a: StagedSandbox, b: StagedSandbox): boolean {
  return (
    preparingDraft(a) &&
    preparingDraft(b) &&
    a.phase === "creating" &&
    a.clientRequestId !== null &&
    a.createdSandboxId === null &&
    a.createdHostId === null &&
    b.createdSandboxId !== null &&
    b.createdHostId !== null
  );
}

/** Ordinary reports keep the claim; a different selection or send does not. */
function sameStagedSandboxLineage(a: StagedSandbox, b: StagedSandbox): boolean {
  return (
    a.phase === b.phase &&
    a.target === b.target &&
    a.ownerId === b.ownerId &&
    a.clientRequestId === b.clientRequestId &&
    a.createTaskId === b.createTaskId &&
    ((a.createdSandboxId === b.createdSandboxId &&
      a.createdHostId === b.createdHostId) ||
      draftCreateReported(a, b)) &&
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
    draftSendChecks: 0,
  };
  stageLineages.set(stage, lineage);
  return lineage;
}

/** A ready draft must not detach while Send is checking that same attempt. */
export async function withDraftSendCheck<T>(
  stage: StagedSandbox,
  submit: () => T | Promise<T>,
): Promise<T> {
  if (!preparingDraft(stage) || stage.phase !== "creating") return submit();
  const lineage = stagedSandboxLineage(stage);
  lineage.draftSendChecks += 1;
  try {
    return await submit();
  } finally {
    lineage.draftSendChecks -= 1;
  }
}

/** Accept progress only within the same uninterrupted pre-Send attempt. */
export function captureStagedSend(
  surfaceKey: string,
  pressed: StagedSandbox,
): () => boolean {
  const lineage =
    preparingDraft(pressed) &&
    pressed.phase === "creating" &&
    pressed.failure === null
      ? stagedSandboxLineage(pressed)
      : null;
  const attempt = wakeAttempts.get(surfaceKey);
  return () => {
    const live = readStagedSandbox(surfaceKey);
    return lineage === null
      ? live === pressed
      : live !== null &&
          preparingDraft(live) &&
          live.failure === null &&
          stagedSandboxLineage(live) === lineage &&
          wakeAttempts.get(surfaceKey) === attempt;
  };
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
  if (
    request?.observed === null &&
    preparingDraft(stage) &&
    reason.kind !== "sign-out" &&
    stage.keptCreateRequestId !== request.clientRequestId
  )
    request.retired = reason;
  await stop?.();
}

function withStage(
  bySurface: StagedSandboxStoreState["bySurface"],
  surfaceKey: string,
  update: (stage: StagedSandbox) => StagedSandbox,
): StagedSandboxStoreState["bySurface"] {
  const stage = bySurface[surfaceKey];
  if (stage === undefined) return bySurface;
  const next = update(stage);
  if (next !== stage) {
    if (
      (stage.chatLaunch ?? null) !== null &&
      (next.chatLaunch !== stage.chatLaunch ||
        next.ownerId !== stage.ownerId ||
        next.target !== stage.target ||
        !next.sendTaken)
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
              draftSendChecks: 0,
            },
      );
    }
  }
  const creates = stageCreates.get(stage);
  if (creates !== undefined && next.phase !== "handoff") {
    if (next.ownerId !== null) creates.ownerId = next.ownerId;
    stageCreates.set(next, creates);
  }
  return { ...bySurface, [surfaceKey]: next };
}

function createKeyForStart(stage: StagedSandbox, fresh: boolean): string {
  if (!fresh && stage.clientRequestId !== null) return stage.clientRequestId;
  return stage.sandboxPreview?.operation.operationId ?? uuidv4();
}

/** Keep what a create was sent with only as long as the key it describes. */
function stageForCreateKey(
  stage: StagedSandbox,
  surfaceKey: string,
  key: string,
): StagedSandbox {
  const { pressedAccount, ...current } = stage;
  if (stage.clientRequestId === key) return current;
  return {
    ...withoutCreateOrigin(current),
    ...(preparingDraft(stage)
      ? { createTaskId: newBotTaskOfStage(surfaceKey) }
      : {}),
    ...newCreateAccount(stage, pressedAccount),
  };
}

function withoutCreateOrigin(stage: StagedSandbox): StagedSandbox {
  const {
    createTaskId: _task,
    createAccount: _account,
    createdAccount: _created,
    ...rest
  } = stage;
  return rest;
}

/** Who a key minted now asks to pay. A team's sandbox is its team's to pay. */
function newCreateAccount(
  stage: StagedSandbox,
  pressed: AccountContext | undefined,
): Pick<StagedCreateOrigin, "createAccount"> {
  const { target } = stage;
  return target.kind === "new" && target.configuration.kind === "personal"
    ? {
        createAccount:
          pressed ?? freshCreateAccount(stage) ?? readDefaultTraycerAccount(),
      }
    : {};
}

function sameChatAccount(
  held: AccountContext | undefined,
  account: AccountContext | null,
): boolean {
  return held === undefined || account === null
    ? held === undefined && account === null
    : accountContextsEqual(held, account);
}

function freshStage(
  target: StagedSandboxTarget,
  chatAccount: AccountContext | undefined,
): StagedSandbox {
  return {
    target,
    ...(chatAccount === undefined ? {} : { chatAccount }),
    createAttempt: null,
    phase: "staged",
    clientRequestId: null,
    ownerId: null,
    createdSandboxId: null,
    createdHostId: null,
    startedAt: null,
    step: "creating",
    stepAt: null,
    failure: null,
    openTerminal: false,
    sendTaken: false,
    handedOffSandboxId: null,
  };
}

/**
 * The surface key of a send handed to its task (`pending-sandbox-sends`):
 * the only stages that are persisted.
 */
export { PENDING_SEND_SURFACE_PREFIX };

function persistedStages(
  bySurface: StagedSandboxStoreState["bySurface"],
): StagedSandboxStoreState["bySurface"] {
  return Object.fromEntries(
    Object.entries(bySurface).filter(([key]) =>
      key.startsWith(PENDING_SEND_SURFACE_PREFIX),
    ),
  );
}

/**
 * The request a surface's last press saved itself: the only one its Cancel
 * removes. It ends with that stage: a stage put in its place, cleared or
 * torn down takes the mark with it, so a restored key reads as held.
 */
const installedTerminalRequests = new Map<
  string,
  {
    readonly userId: string;
    readonly anchor: string;
    readonly request: StoredReturnedSandbox;
  }
>();

const retiringTerminalRequests = new Map<string, number>();

function retiringTerminalRequestKey(
  userId: string,
  anchor: string,
  clientRequestId: string | null,
): string {
  return `${userId}\u0000${anchor}\u0000${clientRequestId ?? ""}`;
}

/** Whether a Cancel on this window is already retiring `userId`'s saved request on `anchor`. */
export function isTerminalRequestRetiring(
  userId: string | null,
  anchor: string,
  clientRequestId: string,
): boolean {
  if (userId === null) return false;
  return (
    (retiringTerminalRequests.get(
      retiringTerminalRequestKey(userId, anchor, clientRequestId),
    ) ?? 0) > 0
  );
}

interface RememberedTerminalRequestAnchor {
  readonly clientRequestId: string;
  readonly anchor: string;
}

/**
 * The saved-request anchor a stage's key belongs to, kept in memory so a
 * cross-draft Send takeover (`report({ ownerId: draft2, sendTaken: true })`)
 * or handover (`pending-send:*`) still verifies and retires the original
 * draft's saved request.
 */
const terminalRequestAnchors = new Map<
  string,
  RememberedTerminalRequestAnchor
>();

export function rememberTerminalRequestAnchor(
  surfaceKey: string,
  clientRequestId: string,
  anchor: string,
): void {
  terminalRequestAnchors.set(surfaceKey, { clientRequestId, anchor });
}

export function forgetTerminalRequestAnchor(
  surfaceKey: string,
  clientRequestId: string | null,
  anchor: string | null,
): void {
  const current = terminalRequestAnchors.get(surfaceKey);
  if (current === undefined) return;
  if (
    (clientRequestId === null || current.clientRequestId === clientRequestId) &&
    (anchor === null || current.anchor === anchor)
  )
    terminalRequestAnchors.delete(surfaceKey);
}

function savedAnchorBacked(entry: RememberedTerminalRequestAnchor): boolean {
  const userId = signedInUserId();
  return (
    userId !== null &&
    readTerminalRequest(userId, entry.anchor)?.clientRequestId ===
      entry.clientRequestId &&
    !isTerminalRequestRetiring(userId, entry.anchor, entry.clientRequestId)
  );
}

function activeOwnerSavedAnchor(
  stage: StagedSandbox,
): RememberedTerminalRequestAnchor | undefined {
  if (stage.ownerId === null || stage.clientRequestId === null)
    return undefined;
  const candidate: RememberedTerminalRequestAnchor = {
    clientRequestId: stage.clientRequestId,
    anchor: stage.ownerId,
  };
  return savedAnchorBacked(candidate) ? candidate : undefined;
}

function rememberOwnerAnchorBeforeChange(
  surfaceKey: string,
  stage: StagedSandbox,
  nextOwnerId: string | null | undefined,
): void {
  if (nextOwnerId === undefined || nextOwnerId === stage.ownerId) return;
  const remembered = terminalRequestAnchors.get(surfaceKey);
  if (
    remembered !== undefined &&
    stage.phase !== "creating" &&
    !savedAnchorBacked(remembered)
  )
    terminalRequestAnchors.delete(surfaceKey);
  if (stage.ownerId === null || stage.clientRequestId === null) return;
  if (
    terminalRequestAnchors.get(surfaceKey)?.clientRequestId ===
    stage.clientRequestId
  )
    return;
  const saved = activeOwnerSavedAnchor(stage);
  if (saved !== undefined) terminalRequestAnchors.set(surfaceKey, saved);
}

function anchorForHandover(
  fromSurfaceKey: string,
  stage: StagedSandbox,
): RememberedTerminalRequestAnchor | undefined {
  if (stage.clientRequestId === null) return undefined;
  const remembered = terminalRequestAnchors.get(fromSurfaceKey);
  if (
    remembered !== undefined &&
    remembered.clientRequestId === stage.clientRequestId
  )
    return remembered;
  return activeOwnerSavedAnchor(stage);
}

let surfaceVersionSeq = 0;
let clearAllSurfaceVersion = 0;
const surfaceVersions = new Map<string, number>();

function bumpSurfaceVersion(surfaceKey: string): void {
  surfaceVersionSeq += 1;
  surfaceVersions.set(surfaceKey, surfaceVersionSeq);
}

/**
 * Monotonic per-surface version incremented on `stage`, `clear`, `cancel`,
 * handover and `clearAll`, so awaiting terminal-request calls notice when the
 * stage moved under them.
 */
export function stagedSurfaceVersion(surfaceKey: string): number {
  return surfaceVersions.get(surfaceKey) ?? clearAllSurfaceVersion;
}

// A Retry can reuse the create key. Give each non-resumed run a distinct
// identity, even before it has received a wake operation from a fresh read.
const wakeAttempts = new Map<string, { readonly retry: boolean }>();

/**
 * A cached row may still show the previous wait when a Retry begins. Its
 * server Cancel is valid for that wait, but it cannot withdraw the Retry.
 * Capture ownership when drawing the action and recheck it on settlement.
 */
export function stagedWaitWithdrawal(
  surfaceKey: string,
  stage: StagedSandbox,
  summary: SandboxSummary | undefined,
  withdraw: (current: StagedSandbox) => void,
): (() => void) | null {
  const operationId = summary?.capacityWait?.operationId;
  if (operationId === undefined) return null;
  const attempt = wakeAttempts.get(surfaceKey);
  if (stage.wakeOperationId !== operationId && attempt?.retry !== false)
    return null;
  const version = stagedSurfaceVersion(surfaceKey);
  return () => {
    const current = readStagedSandbox(surfaceKey);
    if (
      current?.clientRequestId !== stage.clientRequestId ||
      stagedSurfaceVersion(surfaceKey) !== version ||
      wakeAttempts.get(surfaceKey) !== attempt ||
      (typeof current.wakeOperationId === "string" &&
        current.wakeOperationId !== operationId)
    )
      return;
    withdraw(current);
  };
}

export const useStagedSandboxStore = create<StagedSandboxStoreState>()(
  persist(
    (set, get) => ({
      bySurface: {},
      teardowns: 0,
      chatAccounts: {},
      stage: (surfaceKey, target) =>
        set((state) => {
          forgetStageLineage(state.bySurface[surfaceKey]);
          installedTerminalRequests.delete(surfaceKey);
          terminalRequestAnchors.delete(surfaceKey);
          bumpSurfaceVersion(surfaceKey);
          wakeAttempts.delete(surfaceKey);
          return {
            bySurface: {
              ...state.bySurface,
              [surfaceKey]: freshStage(target, state.chatAccounts[surfaceKey]),
            },
          };
        }),
      setChatAccount: (surfaceKey, account) =>
        set((state) => {
          const stage = state.bySurface[surfaceKey];
          if (
            sameChatAccount(state.chatAccounts[surfaceKey], account) &&
            (stage === undefined || sameChatAccount(stage.chatAccount, account))
          )
            return state;
          const { [surfaceKey]: _replaced, ...others } = state.chatAccounts;
          return {
            chatAccounts:
              account === null ? others : { ...others, [surfaceKey]: account },
            bySurface: withStage(state.bySurface, surfaceKey, (current) => {
              const { chatAccount: _previous, ...rest } = current;
              return account === null
                ? rest
                : { ...rest, chatAccount: account };
            }),
          };
        }),
      clear: (surfaceKey) =>
        set((state) => {
          if (state.bySurface[surfaceKey] === undefined) return state;
          forgetStageLineage(state.bySurface[surfaceKey]);
          installedTerminalRequests.delete(surfaceKey);
          terminalRequestAnchors.delete(surfaceKey);
          bumpSurfaceVersion(surfaceKey);
          wakeAttempts.delete(surfaceKey);
          const next = { ...state.bySurface };
          delete next[surfaceKey];
          return { bySurface: next };
        }),
      pick: (surfaceKey, target, pickedHostId) => {
        const stage = get().bySurface[surfaceKey];
        retireTerminalRequest(surfaceKey, stage ?? null);
        if (target === null) get().clear(surfaceKey);
        else get().stage(surfaceKey, target);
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
        retireTerminalRequest(surfaceKey, stage);
        get().clear(surfaceKey);
        void retireStageCreates(stage, { kind: "close" });
        return stage.target;
      },
      setTarget: (surfaceKey, target) =>
        set((state) => {
          const launch = launchKeptByRename(
            state.bySurface[surfaceKey],
            target,
          );
          const token = launch === null ? undefined : launchTokens.get(launch);
          const bySurface = withStage(
            state.bySurface,
            surfaceKey,
            (current) => ({
              ...current,
              target,
            }),
          );
          if (launch !== null && token !== undefined)
            launchTokens.set(launch, token);
          return { bySurface };
        }),
      begin: (surfaceKey, fresh, now, resume) => {
        const stage = get().bySurface[surfaceKey];
        if (stage === undefined) return null;
        const creates = stageCreates.get(stage);
        if (creates?.move !== undefined) return null;
        const clientRequestId = createKeyForStart(stage, fresh);
        const resumed = resume && !fresh && stage.startedAt !== null;
        const before = get().bySurface;
        try {
          set((state) => {
            if (!resumed)
              wakeAttempts.set(surfaceKey, {
                retry: !fresh && stage.clientRequestId !== null,
              });
            return {
              bySurface: withStage(state.bySurface, surfaceKey, (current) => ({
                ...stageForCreateKey(current, surfaceKey, clientRequestId),
                phase: "creating",
                clientRequestId,
                createdSandboxId: fresh ? null : current.createdSandboxId,
                createdHostId: fresh ? null : current.createdHostId,
                sandboxBinding: undefined,
                createAttempt: fresh ? null : (current.createAttempt ?? null),
                rateLimit: fresh ? null : (current.rateLimit ?? null),
                wakeOperationId: resumed
                  ? (current.wakeOperationId ?? null)
                  : null,
                startedAt: resumed ? current.startedAt : now,
                step: resumed ? current.step : "creating",
                stepAt: resumed ? current.stepAt : now,
                failure: null,
              })),
            };
          });
        } catch (error) {
          // On the desktop a create key main did not save is never used.
          if (!desktopUndeliveredSends()) throw error;
          return null;
        }
        if (!stagedCreateKeySaved(surfaceKey, clientRequestId)) {
          // Nobody creates it, so it is not shown as being created.
          if (isWebApp()) set({ bySurface: before });
          return null;
        }
        if (creates !== undefined && clientRequestId !== stage.clientRequestId)
          delete creates.request;
        if (
          terminalRequestAnchors.get(surfaceKey)?.clientRequestId !==
          clientRequestId
        )
          terminalRequestAnchors.delete(surfaceKey);
        return clientRequestId;
      },
      rejoin: (surfaceKey) =>
        set((state) => ({
          bySurface: withStage(state.bySurface, surfaceKey, (stage) => ({
            ...stage,
            phase: "creating",
          })),
        })),
      report: (surfaceKey, patch) =>
        set((state) => ({
          bySurface: withStage(state.bySurface, surfaceKey, (stage) => {
            rememberOwnerAnchorBeforeChange(surfaceKey, stage, patch.ownerId);
            return {
              ...stage,
              ...(patch.ownerId !== undefined && patch.ownerId !== stage.ownerId
                ? { chatLaunch: null }
                : {}),
              ...patch,
            };
          }),
        })),
      cancel: (surfaceKey) => {
        bumpSurfaceVersion(surfaceKey);
        wakeAttempts.delete(surfaceKey);
        cancelInstalledTerminalRequest(
          surfaceKey,
          get().bySurface[surfaceKey] ?? null,
        );
        const remembered = terminalRequestAnchors.get(surfaceKey);
        if (remembered !== undefined && !savedAnchorBacked(remembered))
          terminalRequestAnchors.delete(surfaceKey);
        const unused = get().bySurface[surfaceKey];
        if (
          unused !== undefined &&
          preparingDraft(unused) &&
          unused.phase === "creating" &&
          unused.keptCreateRequestId !== unused.clientRequestId &&
          stageCreates.get(unused)?.move === undefined
        ) {
          // Cancel releases this unused create. A subsequent Send must not
          // revive the key whose late answer is about to be stopped.
          get().stage(surfaceKey, unused.target);
          void retireStageCreates(unused, { kind: "close" });
          return;
        }
        set((state) => ({
          bySurface: withStage(state.bySurface, surfaceKey, (stage) => {
            forgetStageLaunch(stage);
            const { pressedAccount: _pressed, ...unpressed } = stage;
            // The key stays while a create may have been accepted, so the next
            // send names it again rather than billing a second sandbox; so do
            // its times, for a send that takes up the run still on its way.
            if (
              stageCreates.get(stage)?.move !== undefined ||
              !stagedCreateNeedsFreshKey(stage)
            ) {
              return { ...unpressed, phase: "staged", failure: null };
            }
            return {
              ...withoutCreateOrigin(unpressed),
              phase: "staged",
              clientRequestId: null,
              createAttempt: null,
              startedAt: null,
              stepAt: null,
              failure: null,
            };
          }),
        }));
      },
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
          pressedAccount: pressedCreateAccount(stage),
        });
        if (id !== null) await useStagedSandboxStore.persist.rehydrate();
        return id;
      },
      clearAll: () =>
        set((state) => {
          for (const stage of Object.values(state.bySurface))
            forgetStageLineage(stage);
          installedTerminalRequests.clear();
          terminalRequestAnchors.clear();
          surfaceVersionSeq += 1;
          clearAllSurfaceVersion = surfaceVersionSeq;
          surfaceVersions.clear();
          wakeAttempts.clear();
          return {
            bySurface: persistedStages(state.bySurface),
            teardowns: state.teardowns + 1,
          };
        }),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.stagedSandboxSend)),
      storage: createJSONStorage(createPendingStageStorage),
      partialize: (state) => ({ bySurface: persistedStages(state.bySurface) }),
      merge: (persisted, current) => {
        const restored = (
          persisted as
            | Partial<Pick<StagedSandboxStoreState, "bySurface">>
            | undefined
        )?.bySurface;
        for (const [key, stage] of Object.entries(current.bySurface)) {
          if (
            key.startsWith(PENDING_SEND_SURFACE_PREFIX) ||
            (restored !== undefined && Object.hasOwn(restored, key))
          )
            forgetStageLineage(stage);
        }
        return {
          ...current,
          bySurface: {
            // A different window writes only pending sends. Its snapshot must
            // never erase this window's unsubmitted composer picks.
            ...Object.fromEntries(
              Object.entries(current.bySurface).filter(
                ([key]) => !key.startsWith(PENDING_SEND_SURFACE_PREFIX),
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
  const request: TrackedStageCreate =
    creates.request?.clientRequestId === clientRequestId
      ? creates.request
      : { clientRequestId, cleanup, observed: null };
  creates.request = request;
  stageCreates.set(stage, creates);
  return (created) => {
    request.observed = created;
    if (request.retired !== undefined) {
      const stop = request.cleanup(request.retired, created);
      delete request.retired;
      void stop?.();
    }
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

/**
 * Whether a pending send's stage holds `clientRequestId` on disk. A write that
 * another desktop window's change or the website's full storage refused is not
 * an error, so the create key is read back before any create may name it. A
 * composer's own stage is never persisted.
 */
export function stagedCreateKeySaved(
  surfaceKey: string,
  clientRequestId: string,
): boolean {
  const desktop = desktopUndeliveredSends();
  if (
    !(desktop || isWebApp()) ||
    !surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)
  )
    return true;
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.stagedSandboxSend),
    surfaceKey,
  );
  try {
    const raw = desktop
      ? readUndeliveredSend(key)
      : window.localStorage.getItem(key);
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
    | "clientRequestId"
    | "ownerId"
    | "sendTaken"
    | "openTerminal"
    | "sandboxPreview"
  >;
  /** {@link pressedCreateAccount}, where the press waited before this. */
  readonly pressedAccount?: AccountContext;
  readonly restoreCurrent: (() => boolean) | null;
}): {
  readonly restore: () => boolean;
  readonly isCurrent: () => boolean;
  readonly canRestore: () => boolean;
  readonly uncertain: boolean;
} | null {
  const {
    fromSurfaceKey,
    toSurfaceKey,
    userId,
    stage,
    current,
    patch,
    pressedAccount,
    restoreCurrent,
  } = input;
  const creates = stageCreates.get(stage);
  const launch = stage.chatLaunch ?? null;
  let launchToken: object | undefined;
  // Written inside the store update: a holder, so a check before the update
  // does not narrow what is read after it.
  const handover: {
    adopted: StagedSandbox | null;
    adoptedMap: StagedSandboxStoreState["bySurface"] | null;
    lineage: StagedSandboxLineage | undefined;
    anchor: RememberedTerminalRequestAnchor | undefined;
  } = {
    adopted: null,
    adoptedMap: null,
    lineage: undefined,
    anchor: undefined,
  };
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
  const restore = (): boolean => {
    const result = { restored: false };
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
      terminalRequestAnchors.delete(toSurfaceKey);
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
        if (handover.anchor !== undefined)
          terminalRequestAnchors.set(fromSurfaceKey, handover.anchor);
        next[fromSurfaceKey] = stage;
        result.restored = true;
      }
      return { bySurface: next };
    });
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
      handover.anchor = anchorForHandover(fromSurfaceKey, stage);
      if (launch !== null) launchToken = launchTokens.get(launch);
      forgetStageLineage(stage);
      installedTerminalRequests.delete(fromSurfaceKey);
      terminalRequestAnchors.delete(fromSurfaceKey);
      if (handover.anchor !== undefined)
        terminalRequestAnchors.set(toSurfaceKey, handover.anchor);
      bumpSurfaceVersion(fromSurfaceKey);
      wakeAttempts.delete(fromSurfaceKey);
      wakeAttempts.delete(toSurfaceKey);
      stageCreates.delete(stage);
      handover.adopted = {
        ...stage,
        ...(patch.ownerId !== stage.ownerId ? { chatLaunch: null } : {}),
        ...patch,
        ...(patch.clientRequestId === stage.clientRequestId
          ? { pressedAccount }
          : newCreateAccount(stage, pressedAccount)),
        ...(stage.draftStart === true ? { draftStart: false } : {}),
        userId,
      };
      const next = { ...state.bySurface, [toSurfaceKey]: handover.adopted };
      delete next[fromSurfaceKey];
      handover.adoptedMap = next;
      return { bySurface: next };
    });
    if (
      isWebApp() &&
      isCurrent() &&
      patch.clientRequestId !== null &&
      !stagedCreateKeySaved(toSurfaceKey, patch.clientRequestId)
    )
      throw new Error("The sandbox request could not be saved");
  } catch (error) {
    // A guarded write can throw after publishing. Keep its exact stage until
    // its caller has fresh source authority and an exact settlement witness.
    if (restoreCurrent !== null && handover.adopted !== null)
      return { restore, isCurrent, canRestore, uncertain: true };
    if (desktopUndeliveredSends() || isWebApp()) restore();
    throw error;
  }
  return handover.adopted === null
    ? null
    : { restore, isCurrent, canRestore, uncertain: false };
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
    if (stage !== null && stage.ownerId === ownerId && preparingDraft(stage)) {
      if (stage.phase === "handoff")
        useStagedSandboxStore.getState().clear(surfaceKey);
      else if (stage.phase === "creating")
        useStagedSandboxStore.getState().cancel(surfaceKey);
    }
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

/** A later explicit terminal or send takes over the existing create. */
export function preparingDraft(stage: StagedSandbox): boolean {
  return stage.draftStart === true && !stage.sendTaken && !stage.openTerminal;
}

// A window can carry several successive draft starts. Only the one the
// person cancelled may treat a late reply as a deliberate withdrawal.
const lastCancel = new WeakMap<StagedSandboxLineage["preparation"], symbol>();

export function captureStageCancellation(
  stage: StagedSandbox | null,
): () => boolean {
  if (!stage) return () => false;
  const { preparation } = stagedSandboxLineage(stage);
  const before = lastCancel.get(preparation);
  return () => lastCancel.get(preparation) !== before;
}

/**
 * Cancel, as a control the person pressed. The app's own releases call
 * `cancel`, so a Send they end still says it was not sent.
 */
export function cancelStagedSandboxByPerson(surfaceKey: string): void {
  const stage = readStagedSandbox(surfaceKey);
  if (stage) lastCancel.set(stagedSandboxLineage(stage).preparation, Symbol());
  useStagedSandboxStore.getState().cancel(surfaceKey);
}

/** The stage a surface holds, or `null`. */
export function useStagedSandbox(surfaceKey: string): StagedSandbox | null {
  return useStagedSandboxStore((s) => s.bySurface[surfaceKey] ?? null);
}

/** The account the Traycer chat written on a surface names, if it names one. */
export function useChatAccountOnSurface(
  surfaceKey: string,
): AccountContext | null {
  return useStagedSandboxStore((s) => {
    const stage = s.bySurface[surfaceKey];
    return (
      (stage === undefined ? s.chatAccounts[surfaceKey] : stage.chatAccount) ??
      null
    );
  });
}

/** Whether a sandbox is picked on this surface, so its send runs there. */
export function useSandboxPicked(surfaceKey: string | null): boolean {
  return useStagedSandboxStore(
    (s) => surfaceKey !== null && s.bySurface[surfaceKey] !== undefined,
  );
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

function stageSurfaceAnchor(
  surfaceKey: string,
  stage: StagedSandbox,
): string | null {
  if (stage.target.kind !== "new") return null;
  if (isTaskTerminalSurface(surfaceKey)) return surfaceKey;
  const startPage =
    isWindowComposerSurfaceKey(surfaceKey) ||
    landingDraftIdOfOwnSurfaceKey(surfaceKey) !== null;
  return startPage ? stage.ownerId : null;
}

/**
 * The draft or task tab whose saved terminal request (`readTerminalRequest`)
 * `stage` may hold and must retire on handoff, replacement, close or failure.
 * Still resolves after a terminal-first stage takes a Send (`sendTaken: true`);
 * retirement verifies the saved key matches `stage.clientRequestId`.
 */
export function terminalRequestRetireAnchor(
  surfaceKey: string,
  stage: StagedSandbox,
): string | null {
  if (stage.target.kind !== "new") return null;
  const remembered = terminalRequestAnchors.get(surfaceKey);
  if (
    remembered !== undefined &&
    remembered.clientRequestId === stage.clientRequestId
  )
    return remembered.anchor;
  return stageSurfaceAnchor(surfaceKey, stage);
}

/**
 * The draft or task tab whose saved terminal request (`readTerminalRequest`)
 * a stage's run keeps: a task tab's terminal picker, or a terminal a draft
 * opened alone on the Start Page. `null` for a send, an existing sandbox, or
 * a Start Page with no draft.
 */
export function terminalRequestAnchor(
  surfaceKey: string,
  stage: StagedSandbox,
): string | null {
  const anchor = stageSurfaceAnchor(surfaceKey, stage);
  if (anchor === null || isTaskTerminalSurface(surfaceKey)) return anchor;
  return stage.openTerminal && !stage.sendTaken ? anchor : null;
}

/** A terminal press on a draft or a task tab, by the account signed in. */
export interface TerminalPress {
  readonly surfaceKey: string;
  readonly anchor: string;
  readonly userId: string | null;
}

/** Whether a saved create is paid as the press on `stage` was shown. */
function savedForPayerShown(
  saved: StoredReturnedSandbox,
  stage: StagedSandbox,
): boolean {
  if (stage.target.configuration.kind === "team") return true;
  const createAccount = stage.pressedAccount ?? pressedCreateAccount(stage);
  return sameCreatePayer(saved, { createAccount });
}

/**
 * Before a terminal press keys its run. A pick with no key takes up the
 * request saved for its exact target, whichever window or session saved it.
 * One that somebody else pays for than the press was shown is only put on the
 * stage (`shown`), for another press to run. A saved request this stage did
 * not make, or whose key another account pays under, is not this press's to
 * replace, and the press makes nothing.
 */
export function admitTerminalPress(
  press: TerminalPress,
  stage: StagedSandbox,
): "admitted" | "adopted" | "shown" | "declined" {
  if (press.userId === null) return "declined";
  const saved = readTerminalRequest(press.userId, press.anchor);
  if (saved === null) return "admitted";
  if (saved.clientRequestId === stage.clientRequestId)
    return sameCreatePayer(saved, stage) ? "admitted" : "declined";
  if (
    stage.clientRequestId !== null ||
    saved.clientRequestId === null ||
    !jsonValuesEqual(saved.target, stage.target)
  )
    return "declined";
  // An earlier press's failure can ask for a fresh key. It says nothing of this
  // one, whose own account pays.
  useStagedSandboxStore.getState().report(press.surfaceKey, {
    clientRequestId: saved.clientRequestId,
    keptCreateRequestId: saved.clientRequestId,
    createAccount: saved.createAccount,
    failure: null,
  });
  return savedForPayerShown(saved, stage) ? "adopted" : "shown";
}

export type SaveTerminalRequestOutcome =
  | "saved"
  | "stale"
  | "conflict"
  | "refused"
  | "unproven";

function clearInstalledTerminalRequest(
  surfaceKey: string,
  request: StoredReturnedSandbox,
): void {
  if (installedTerminalRequests.get(surfaceKey)?.request === request)
    installedTerminalRequests.delete(surfaceKey);
}

function classifyFailedTerminalSave(
  userId: string,
  anchor: string,
  clientRequestId: string,
  beforeClientRequestId: string | null,
): "unproven" | "conflict" | "refused" {
  const after = readTerminalRequest(userId, anchor);
  if (after?.clientRequestId === clientRequestId) return "unproven";
  return after !== null && after.clientRequestId !== beforeClientRequestId
    ? "conflict"
    : "refused";
}

/**
 * Before a run joins, wakes or creates: the saved request is the run's key,
 * saved now if none is, or if it is this stage's own earlier key. Resolves
 * with whether it holds, went stale, conflicted, was refused, or may have
 * landed unconfirmed (`unproven`).
 */
export async function saveTerminalRequest(input: {
  readonly press: TerminalPress;
  readonly before: StagedSandbox;
  readonly clientRequestId: string;
  readonly isCurrent: () => boolean;
  readonly releaseLive: () => Promise<void>;
}): Promise<SaveTerminalRequestOutcome> {
  const { press, before, clientRequestId, isCurrent, releaseLive } = input;
  const { surfaceKey, anchor, userId } = press;
  if (!isCurrent()) return "stale";
  if (userId === null) return "refused";
  const saved = readTerminalRequest(userId, anchor);
  const createAccount = readStagedSandbox(surfaceKey)?.createAccount;
  if (saved?.clientRequestId === clientRequestId) {
    if (!sameCreatePayer(saved, { createAccount })) return "conflict";
    rememberTerminalRequestAnchor(surfaceKey, clientRequestId, anchor);
    return "saved";
  }
  if (saved !== null && saved.clientRequestId !== before.clientRequestId)
    return "conflict";
  const request: StoredReturnedSandbox = {
    target: before.target,
    clientRequestId,
    ...(createAccount === undefined ? {} : { createAccount }),
    userId,
  };
  // Marked first: a Cancel while the write waits for its lock removes it.
  installedTerminalRequests.set(surfaceKey, { userId, anchor, request });
  const written = await swapTerminalRequestIf({
    userId,
    anchor,
    expected: saved,
    next: request,
    allow: isCurrent,
  });
  if (written) {
    if (isCurrent()) {
      rememberTerminalRequestAnchor(surfaceKey, clientRequestId, anchor);
      return "saved";
    }
    clearInstalledTerminalRequest(surfaceKey, request);
    await releaseLive();
    void swapTerminalRequest(userId, anchor, request, null);
    return "stale";
  }
  clearInstalledTerminalRequest(surfaceKey, request);
  if (!isCurrent()) return "stale";
  return classifyFailedTerminalSave(
    userId,
    anchor,
    clientRequestId,
    before.clientRequestId,
  );
}

/**
 * A handoff, a replacement, a close or a definite failure ends the saved
 * request `stage` ran, and no other.
 */
export function retireTerminalRequest(
  surfaceKey: string,
  stage: StagedSandbox | null,
): void {
  installedTerminalRequests.delete(surfaceKey);
  const anchor =
    stage === null ? null : terminalRequestRetireAnchor(surfaceKey, stage);
  terminalRequestAnchors.delete(surfaceKey);
  const userId = signedInUserId();
  const saved = anchor === null ? null : readTerminalRequest(userId, anchor);
  if (
    anchor === null ||
    userId === null ||
    saved === null ||
    saved.clientRequestId !== stage?.clientRequestId
  )
    return;
  // This surface's own run lets go first; another window's live run keeps it.
  void releaseTerminalRequestLive(surfaceKey, null).then(() =>
    swapTerminalRequest(userId, anchor, saved, null),
  );
}

/** Cancel removes only a request this press saved; one held before it stays. */
function cancelInstalledTerminalRequest(
  surfaceKey: string,
  stage: StagedSandbox | null,
): void {
  const installed = installedTerminalRequests.get(surfaceKey);
  if (
    installed === undefined ||
    installed.request.clientRequestId !== stage?.clientRequestId
  )
    return;
  installedTerminalRequests.delete(surfaceKey);
  terminalRequestAnchors.delete(surfaceKey);
  const retiringKey = retiringTerminalRequestKey(
    installed.userId,
    installed.anchor,
    installed.request.clientRequestId,
  );
  retiringTerminalRequests.set(
    retiringKey,
    (retiringTerminalRequests.get(retiringKey) ?? 0) + 1,
  );
  void releaseTerminalRequestLive(surfaceKey, null)
    .then(() =>
      swapTerminalRequest(
        installed.userId,
        installed.anchor,
        installed.request,
        null,
      ),
    )
    .finally(() => {
      const remaining = (retiringTerminalRequests.get(retiringKey) ?? 1) - 1;
      if (remaining <= 0) retiringTerminalRequests.delete(retiringKey);
      else retiringTerminalRequests.set(retiringKey, remaining);
    });
}
