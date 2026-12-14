import { v4 as uuidv4 } from "uuid";
import { appLogger } from "@/lib/logger";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { desktopDraftImages } from "@/lib/composer/draft-images-bridge";
import { landingImagePartition } from "@/lib/composer/landing-image-store";
import {
  type AccountWriteLifetime,
  accountPreferencesServedByMainProcess,
  accountWriteLifetimeCurrent,
  boundAccountPreferences,
  captureAccountWriteLifetime,
  currentDesktopClearRevision,
  desktopWriteAdmission,
  installedAccountPreferences,
  subscribeAccountPreferences,
  subscribeAccountPreferencesReset,
  subscribeAppliedClear,
} from "@/lib/persist/preference-storage";
import {
  allocateLandingDraftId,
  desktopLandingSends,
} from "@/lib/persist/landing-sends-port";
import type {
  DesktopMarkedDraftMove,
  DesktopMarkedDraftMoveRequest,
  DesktopOpenDraftInNewWindowResult,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { draftHasIngestingImages } from "@/lib/composer/landing-image-move";
import {
  selectLandingDraftRunSelection,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  draftRuntimeRegistry,
  type DraftRuntime,
} from "@/stores/home/draft-runtime-registry";
import {
  applyMarkedDraftTransfer,
  flushLandingDraftProjection,
  landingDraftsUseDesktopProjection,
  projectLandingDraftForDesktop,
  receiveLandingDraftMove,
  useLandingDraftStore,
  type GuardedLandingDraftWriteWitness,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

/** The lifetime and preallocated recovery identity of one marked move. */
export interface MarkedDraftMoveScope {
  readonly request: DesktopMarkedDraftMoveRequest;
  readonly signal: AbortSignal;
  readonly windowId: string;
  readonly admissionId: number;
  readonly runtime: DraftRuntime;
  readonly accountId: string;
  readonly accountCurrentCheap: () => boolean;
  readonly accountCurrent: () => boolean;
  readonly sourceCurrent: () => boolean;
  readonly end: () => void;
}

function uniqueDraft(draftId: string): LandingDraftTab | null {
  const matches = useLandingDraftStore
    .getState()
    .drafts.filter((draft) => draft.id === draftId);
  return matches.length === 1 ? matches[0] : null;
}

/** The account and admission a marked move is allocated under. */
interface MarkedMoveAccount {
  readonly lifetime: AccountWriteLifetime;
  readonly owner: string;
  readonly writeAdmissionId: number;
  readonly clearRevision: number;
}

function markedMoveAccount(): MarkedMoveAccount | null {
  if (!accountPreferencesServedByMainProcess() || !desktopLandingSends())
    return null;
  const lifetime = captureAccountWriteLifetime();
  const admission = desktopWriteAdmission();
  const owner = lifetime.accountId;
  const clearRevision = lifetime.clearRevision;
  if (
    owner === null ||
    admission === null ||
    !Number.isSafeInteger(clearRevision) ||
    clearRevision < 0
  )
    return null;
  return {
    lifetime,
    owner,
    writeAdmissionId: admission.writeAdmissionId ?? admission.admissionId,
    clearRevision,
  };
}

/** Main still serves the account's preferences under the same admission and Clear. */
function admissionStillCurrent(account: MarkedMoveAccount): boolean {
  const current = desktopWriteAdmission();
  return (
    accountPreferencesServedByMainProcess() &&
    desktopLandingSends() &&
    accountWriteLifetimeCurrent(account.lifetime) &&
    current?.accountId === account.owner &&
    (current.writeAdmissionId ?? current.admissionId) ===
      account.writeAdmissionId &&
    (current.clearRevision ?? 0) === account.clearRevision
  );
}

/** The signed-in account still owns the bound and installed preferences. */
function accountStillOwns(owner: string): boolean {
  const auth = useAuthStore.getState();
  return (
    admitsLocalPlane(auth.status) &&
    (auth.contextMetadata?.userId ?? null) === owner &&
    boundAccountPreferences()?.accountId === owner &&
    installedAccountPreferences() === owner
  );
}

/** The open, marked draft `owner` may move, or `null`. */
function markedMoveSource(
  draftId: string,
  owner: string,
): LandingDraftTab | null {
  const source = uniqueDraft(draftId);
  if (source === null || source.closed || source.intro === undefined)
    return null;
  return source.intro.accountId === null || source.intro.accountId === owner
    ? source
    : null;
}

/** A fresh recovery ID, allocated while the source is still exactly `source`. */
function allocateRecoveryDraftId(
  source: LandingDraftTab,
  sourceCurrent: () => boolean,
): string | null {
  const unchanged = (): boolean =>
    sourceCurrent() && uniqueDraft(source.id) === source;
  if (!unchanged()) return null;
  let recoveryDraftId: string;
  try {
    recoveryDraftId = allocateLandingDraftId();
  } catch {
    return null;
  }
  return unchanged() &&
    recoveryDraftId !== source.id &&
    recoveryDraftId !== (source.runSettingsKey ?? source.id)
    ? recoveryDraftId
    : null;
}

/** Allocate through main while the original source and account still own the move. */
export function beginMarkedDraftMove(
  draftId: string,
  windowId: string,
): MarkedDraftMoveScope | null {
  const account = markedMoveAccount();
  if (account === null || !windowId) return null;
  const { owner, clearRevision } = account;
  const source = markedMoveSource(draftId, owner);
  if (source === null) return null;
  const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
  if (runtime === null) return null;
  const ownershipEpoch = source.ownershipEpoch ?? null;
  let active = true;
  const accountCurrentCheap = (): boolean =>
    active && admissionStillCurrent(account) && accountStillOwns(owner);
  const accountCurrent = (): boolean => {
    try {
      if (
        !accountCurrentCheap() ||
        currentDesktopClearRevision() !== clearRevision
      )
        return false;
      return accountCurrentCheap();
    } catch {
      return false;
    }
  };
  const sourceCurrent = (): boolean => {
    if (
      !landingDraftsUseDesktopProjection() ||
      !accountCurrent() ||
      !draftRuntimeRegistry.isCurrentRuntime(runtime)
    )
      return false;
    const current = uniqueDraft(draftId);
    return (
      current !== null &&
      current.intro !== undefined &&
      (current.intro.accountId === null || current.intro.accountId === owner) &&
      (current.ownershipEpoch ?? null) === ownershipEpoch
    );
  };
  const recoveryDraftId = allocateRecoveryDraftId(source, sourceCurrent);
  if (recoveryDraftId === null || !sourceCurrent() || !runtime.holdForMove())
    return null;
  const request: DesktopMarkedDraftMoveRequest = {
    attemptId: uuidv4(),
    recoveryDraftId,
    ownershipEpoch,
    clearRevision,
  };
  // An IPC can lose its reply. This ownership ends with the original account,
  // registry or document, independently of the request's promise.
  const generation = draftRuntimeRegistry.operationLifetime();
  const lifetimeEnd = new AbortController();
  const unsubscribers: Array<() => void> = [];
  const end = (): void => {
    if (!active) return;
    active = false;
    lifetimeEnd.abort();
    generation.removeEventListener("abort", end);
    window.removeEventListener("pagehide", end);
    for (const unsubscribe of unsubscribers) unsubscribe();
    draftRuntimeRegistry.releaseMove(runtime);
  };
  const check = (): void => {
    if (!accountCurrentCheap()) end();
  };
  try {
    generation.addEventListener("abort", end, { once: true });
    window.addEventListener("pagehide", end, { once: true });
    unsubscribers.push(subscribeAccountPreferences(check));
    unsubscribers.push(subscribeAccountPreferencesReset(end));
    unsubscribers.push(subscribeAppliedClear(check));
    unsubscribers.push(useAuthStore.subscribe(check));
    if (!generation.aborted && sourceCurrent())
      return {
        request,
        windowId,
        signal: lifetimeEnd.signal,
        admissionId: account.writeAdmissionId,
        runtime,
        accountId: owner,
        accountCurrentCheap,
        accountCurrent,
        sourceCurrent,
        end,
      };
  } catch (error: unknown) {
    end();
    throw error;
  }
  end();
  return null;
}

type FinishMove = NonNullable<DesktopWindowsBridge["finishMarkedDraftMove"]>;
type RequestMove = NonNullable<
  DesktopWindowsBridge["requestOpenDraftInNewWindow"]
>;

// A paste can start after the move's initial drain. The closed copy owns the
// exact inline snapshot while its own write runs, even if the editor detaches.
async function saveTransferredImages(
  scope: MarkedDraftMoveScope,
  recovery: LandingDraftTab,
): Promise<LandingDraftTab | null> {
  const images = desktopDraftImages();
  if (images === null) return null;
  const current = (): boolean =>
    scope.accountCurrentCheap() &&
    desktopDraftImages() === images &&
    landingImagePartition() === scope.windowId &&
    landingDraftsUseDesktopProjection() &&
    !draftRuntimeRegistry.hasRuntime(recovery.id);
  const exact = (): boolean =>
    scope.accountCurrent() &&
    current() &&
    uniqueDraft(recovery.id) === recovery;
  const [
    { prepareLandingHandoffImages },
    { importImagesUnder },
    { getImageBytes, startImageWriteUnder },
  ] = await Promise.all([
    import("@/lib/drafts/unrecorded-prompt-handoff"),
    import("@/lib/composer/landing-image-import"),
    import("@/lib/composer/landing-image-store"),
  ]);
  if (!exact()) return null;
  const prepared = await prepareLandingHandoffImages(
    recovery.content,
    async (hash) => (exact() ? ((await getImageBytes(hash)) ?? null) : null),
  );
  if (prepared.dropped !== 0 || !exact()) return null;
  const write = startImageWriteUnder(scope.request.clearRevision);
  try {
    const imported = await importImagesUnder(prepared.input, {
      put: async (bytes) => {
        if (!exact()) throw new Error("Draft changed during image import");
        return write.put(bytes);
      },
      end: () => write.end(),
    });
    if (imported === null) return null;
    try {
      if (!exact() || draftHasIngestingImages(imported.content)) return null;
      const witness: GuardedLandingDraftWriteWitness = { row: null };
      const saved = useLandingDraftStore.getState().writeDraftForConsume(
        recovery,
        {
          kind: "document",
          content: imported.content,
          selection: recovery.selection,
        },
        current,
        witness,
      );
      return saved && current() ? witness.row : null;
    } finally {
      imported.reservation.release();
    }
  } finally {
    write.end();
  }
}

// Run synchronously through the source replacement so that even a rollback
// notice delivered before the request returns sees a fresh editor identity.
async function settleForwardMove(
  scope: MarkedDraftMoveScope,
  receipt: DesktopMarkedDraftMove,
  finish: FinishMove,
): Promise<boolean> {
  if (!scope.sourceCurrent() || receipt.witnessId.length === 0) return false;
  const { runtime, request } = scope;
  const row = uniqueDraft(runtime.draftId);
  if (row === null || (row.runSettingsKey ?? row.id) !== receipt.runSettingsKey)
    return false;
  const snapshot = runtime.store.getState();
  const projected = projectLandingDraftForDesktop({
    ...row,
    content: snapshot.content,
    selection: snapshot.selection,
  });
  const pendingImage = draftHasIngestingImages(snapshot.content);
  const edited =
    pendingImage || !jsonValuesEqual(projected.deviceOnly, receipt.deviceOnly);
  const pick = selectLandingDraftRunSelection(
    useComposerRunSettingsStore.getState(),
    receipt.runSettingsKey,
  );
  const runSelection =
    pick === null
      ? null
      : {
          settings: { ...pick.settings },
          followsDefault: pick.followsDefault,
        };
  const applied = applyMarkedDraftTransfer({
    row,
    runtime,
    snapshot,
    accountId: scope.accountId,
    recoveryId: edited ? request.recoveryDraftId : null,
    current: scope.accountCurrentCheap,
  });
  if (applied === null) return false;
  if (applied.recovery === null) return true;
  const recovery = pendingImage
    ? await saveTransferredImages(scope, applied.recovery)
    : applied.recovery;
  if (recovery === null) return false;
  const exactRecovery = (): boolean =>
    scope.accountCurrent() &&
    landingDraftsUseDesktopProjection() &&
    uniqueDraft(recovery.id) === recovery;
  if (!exactRecovery()) return false;
  await flushLandingDraftProjection();
  if (!exactRecovery()) return false;
  const saved = await finish(request.attemptId, {
    witnessId: receipt.witnessId,
    draft: projectLandingDraftForDesktop(recovery),
    runSelection,
  });
  return saved && exactRecovery();
}

type RolledBackAnswer = Extract<
  DesktopOpenDraftInNewWindowResult,
  { readonly result: "rolled-back" }
>;

/** What one marked move has observed. Its notices and answer arrive in either order. */
interface MarkedMoveProgress {
  witnessed: string | null;
  disposed: boolean;
  restore: { readonly epoch: string; readonly apply: () => void } | null;
  readonly settled: PromiseWithResolvers<boolean>;
}

/** Main's pre-transfer refusal, valid only for this request and before any witness. */
function notTransferredOutcome(
  request: DesktopMarkedDraftMoveRequest,
  progress: MarkedMoveProgress,
  notTransferredAttemptId: string | undefined,
): "held" | "refused" {
  if (
    progress.witnessed !== null ||
    notTransferredAttemptId !== request.attemptId
  )
    return "held";
  // Main already released the unwitnessed attempt. A failed cleanup
  // round trip must never obscure the affirmative pre-transfer verdict.
  progress.disposed = true;
  return "refused";
}

/** Apply a restore notice that arrived before the forward transfer, only for `epoch`. */
function applyDelayedRestore(
  progress: MarkedMoveProgress,
  draftId: string,
  epoch: string,
): boolean {
  const delayed = progress.restore;
  if (delayed === null) return true;
  if (delayed.epoch !== epoch || uniqueDraft(draftId) !== null) return false;
  delayed.apply();
  return true;
}

/** Main undid the forward transfer under a fresh epoch: the forward move must settle first. */
async function rolledBackOutcome(
  scope: MarkedDraftMoveScope,
  progress: MarkedMoveProgress,
  answer: RolledBackAnswer,
  receive: (receipt: DesktopMarkedDraftMove) => void,
): Promise<"held" | "rolled-back"> {
  const { request, runtime } = scope;
  if (
    answer.windowId !== scope.windowId ||
    !answer.ownershipEpoch ||
    answer.ownershipEpoch === request.ownershipEpoch ||
    answer.landingDraftMove.attemptId !== request.attemptId ||
    !scope.accountCurrent()
  )
    return "held";
  receive(answer.landingDraftMove);
  if (
    progress.witnessed !== answer.landingDraftMove.witnessId ||
    !runtime.sourceWasTransferred() ||
    !applyDelayedRestore(progress, runtime.draftId, answer.ownershipEpoch)
  )
    return "held";
  const restored = uniqueDraft(runtime.draftId);
  if (restored !== null && restored.ownershipEpoch !== answer.ownershipEpoch)
    return "held";
  return (await untilAborted(progress.settled.promise, scope.signal))
    ? "rolled-back"
    : "held";
}

/** Dispose an unused proof once the request may have reached main. */
async function releaseMoveProof(
  scope: MarkedDraftMoveScope,
  progress: MarkedMoveProgress,
  finish: FinishMove,
  requested: boolean,
): Promise<void> {
  if (progress.witnessed !== null && !scope.signal.aborted)
    await untilAborted(progress.settled.promise, scope.signal);
  if (!requested || progress.disposed || !scope.accountCurrent()) return;
  try {
    await untilAborted(finish(scope.request.attemptId, null), scope.signal);
  } catch {
    // Disposing an unused proof is independent of the move verdict.
    if (!scope.signal.aborted)
      appLogger.warn("Could not release a draft move receipt", {});
  }
}

/** `rolledBack` receives the restored epoch only on main's affirmative rollback. */
export async function requestMarkedDraftMove(
  scope: MarkedDraftMoveScope,
  requestMove: RequestMove,
  finish: FinishMove,
  rolledBack: ((ownershipEpoch: string) => void) | null,
): Promise<"moved" | "refused" | "held" | "rolled-back"> {
  const { request, runtime } = scope;
  const progress: MarkedMoveProgress = {
    witnessed: null,
    disposed: false,
    restore: null,
    settled: Promise.withResolvers<boolean>(),
  };
  const receive = (receipt: DesktopMarkedDraftMove): void => {
    if (
      progress.witnessed !== null ||
      receipt.attemptId !== request.attemptId ||
      scope.signal.aborted
    )
      return;
    progress.witnessed = receipt.witnessId;
    void settleForwardMove(scope, receipt, (attemptId, completion) => {
      progress.disposed = true;
      return finish(attemptId, completion);
    }).then(progress.settled.resolve, () => progress.settled.resolve(false));
  };
  const stop = receiveLandingDraftMove(runtime.draftId, {
    forward: receive,
    delayRestore: (epoch, apply) => {
      if (
        runtime.sourceWasTransferred() ||
        !scope.accountCurrentCheap() ||
        !draftRuntimeRegistry.isCurrentRuntime(runtime)
      )
        return false;
      progress.restore = { epoch, apply };
      return true;
    },
  });
  if (stop === null) return "refused";
  let requested = false;
  scope.signal.addEventListener("abort", stop, { once: true });
  try {
    if (!scope.sourceCurrent()) return "refused";
    requested = true;
    const answer = await untilAborted(
      requestMove(runtime.draftId, scope.admissionId, request),
      scope.signal,
    );
    if (answer.result === "not-found")
      return notTransferredOutcome(
        request,
        progress,
        answer.notTransferredAttemptId,
      );
    if (answer.result === "rolled-back") {
      if (
        (await rolledBackOutcome(scope, progress, answer, receive)) ===
          "held" ||
        !scope.accountCurrent()
      )
        return "held";
      rolledBack?.(answer.ownershipEpoch);
      return "rolled-back";
    }
    if (answer.landingDraftMove !== undefined) receive(answer.landingDraftMove);
    return progress.witnessed !== null &&
      (await untilAborted(progress.settled.promise, scope.signal)) &&
      scope.accountCurrent()
      ? "moved"
      : "held";
  } finally {
    scope.signal.removeEventListener("abort", stop);
    stop();
    await releaseMoveProof(scope, progress, finish, requested);
  }
}
