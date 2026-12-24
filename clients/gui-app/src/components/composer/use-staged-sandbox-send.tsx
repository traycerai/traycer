import { useWakeOfferToast } from "@/hooks/sandboxes/use-wake-offer-toast";
import { SandboxWakeOffer } from "@/components/sandboxes/sandbox-wake-offer";
import {
  usePaidStartGuard,
  type SandboxWakeGuard,
} from "@/hooks/sandboxes/use-sandbox-wake-guard";
import { stagedStartCost } from "@/lib/sandboxes/sandbox-wake-cost";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import {
  observeHostDirectory,
  observeHostRegistration,
  useSandboxSetupHeld,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import { stageTakingTerminal } from "@/lib/sandboxes/staged-terminal-target";
import { letGoOfPickedSandbox } from "@/lib/composer/composer-host-snapshot";
import type { WritePress } from "@/hooks/use-write-press";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import { StagedStopFailure } from "@/components/composer/staged-sandbox-stop-failure";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxSummary,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import {
  SandboxSetupLine,
  type SandboxSetupLineFacts,
} from "@/components/composer/sandbox-setup-line";
import { openStagedShapeSheet } from "@/components/composer/use-sandbox-staging";
import type { TerminalLaunchTarget } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { useFolderlessTerminalTarget } from "@/components/epic-canvas/sidebar/use-folderless-terminal-target";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useTeamBundleBalances } from "@/hooks/sandboxes/use-team-bundle-balances";
import {
  useSandboxRepairGuestConfigurationOnHost,
  useSandboxSettingsOperation,
  useSandboxRetryApplyingSupported,
  useSandboxGuestSetupRepairSupported,
  useSandboxRepairGuestSetupOnHost,
} from "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { hostQueryKeys } from "@/lib/query-keys";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { v4 as uuidv4 } from "uuid";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxGetReadiness } from "@/hooks/sandboxes/use-sandbox-get-readiness-query";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { teamCannotCoverAnHour } from "@/components/hosts/sandbox-create-model";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  priceClause,
  stageBalanceMc,
  stageNeedsCredits,
  stagePrice,
  stageProviderForShape,
  stageSmallestShape,
  type StageConfiguration,
  type StagePrice,
} from "@/lib/sandboxes/sandbox-stage-model";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useSandboxOperation,
  type SandboxRowOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { sandboxShapeLabel } from "@/lib/sandboxes/sandbox-strings";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import {
  runStagedSandbox,
  stagedWakeRefusalMessage,
  type StagedRunRequest,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  AuthService,
  LocalCredentialRemovalFact,
} from "@/lib/auth/auth-service";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";
import { readTerminalRequest } from "@/lib/sandboxes/pending-stage-storage";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  accountWriteLifetimeCurrent,
  captureStagedHandoffLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import {
  isTaskTerminalSurface,
  isWindowComposerSurfaceKey,
  stagedSandboxPinSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  attachHandoffOwnerClaimant,
  handoffOwnerLive,
  holdHandoffOwner,
  isTerminalRequestRetiring,
  wakeHandoffOwner,
  markStagedSandboxInUse,
  preparingDraft,
  retireTerminalRequest,
  stagedSandboxMoveInFlight,
  readStagedSandbox,
  stagedSandboxLineage,
  type StagedSandboxLineage,
  stagedCreateNeedsFreshKey,
  stagedSandboxRested,
  stagedWaitWithdrawal,
  useStagedSandbox,
  useStagedSandboxStore,
  type HandoffOwnerWatch,
  type StagedSandbox,
  type StagedChatLaunch,
} from "@/stores/composer/staged-sandbox-store";

/** A fallback label for older sends without a named stage. */
const FALLBACK_NAME_WORDS = 4;
/** The create's longest `displayName`. */
const FALLBACK_NAME_MAX_LENGTH = 191;

export function stagedSandboxFallbackName(text: string): string {
  const slug = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0)
    .slice(0, FALLBACK_NAME_WORDS)
    .join("-")
    .slice(0, FALLBACK_NAME_MAX_LENGTH)
    .replace(/-+$/, "");
  return slug.length === 0 ? "New sandbox" : slug;
}

export interface StagedSandboxSend {
  /** Prepare a quoted sandbox without capturing a message or opening a terminal. */
  readonly preparation: {
    readonly run: (fresh: boolean) => void;
    readonly costLine: string;
  } | null;
  /**
   * Called first by a terminal's start. `true` when the stage took it (phase
   * 1 started, or is already running): the surface starts nothing. `false`
   * when nothing is staged, or the stage is in its handoff and the surface's
   * own start should run. A plain terminal passes `null`. A Start Page send
   * without a host for its task passes the captured chat launch.
   */
  readonly intercept: (chatLaunch: StagedChatLaunch | null) => boolean;
  /**
   * Whether the press that ends now may start the stage. One that may not, as
   * its price is not known, says so in `line` for the next press to answer.
   */
  readonly admitsStart: () => boolean;
  /** For `SandboxSendBox`, around everything that may start the stage. */
  readonly startGuard: SandboxWakeGuard;
  /** The setup line, above the draft. */
  readonly line: ReactNode;
}

/** Starts phase 1 of a surface's stage: its create or wake, then the wait. */
export type StagedSandboxRunner = (
  surfaceKey: string,
  fresh: boolean,
  request: StagedRunRequest,
) => void;

/**
 * Runs `runStagedSandbox` with this window's account and host directory. The
 * run is owned by the store, so the caller may unmount while it goes on.
 */
export function useStagedSandboxRunner(): StagedSandboxRunner {
  const deps = useStagedSandboxRunDeps();
  return useCallback(
    (surfaceKey, fresh, request) => {
      if (deps === null) return;
      void runStagedSandbox(surfaceKey, fresh, request, deps);
    },
    [deps],
  );
}

function useStagedSandboxRunDeps(): StagedSandboxRunDeps | null {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  // Null outside a runner host's provider, where no shell keeps a fleet.
  const runnerHost = useRunnerHostOrNull();
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  // Read at the handoff, which may come long after the run began: a browser
  // tab's key rotates when the tab is duplicated.
  const windowSurfaceKey = useComposerSurfaceHostKey();
  const windowSurfaceKeyRef = useRef(windowSurfaceKey);
  useEffect(() => {
    windowSurfaceKeyRef.current = windowSurfaceKey;
  }, [windowSurfaceKey]);
  return useMemo(
    () =>
      binding === null
        ? null
        : {
            auth: binding.auth,
            directory: binding.directory,
            refreshFleet: () => {
              if (runnerHost !== null) requestFleetRefresh(runnerHost);
            },
            queryClient,
            userId,
            readSettings: async (hostId: string) => {
              observeHostDirectory(binding.directory);
              const entryBefore = binding.directory.findById(hostId) ?? null;
              if (
                entryBefore !== null &&
                dialableHostEndpoint(entryBefore) === null
              ) {
                return null;
              }
              const startedRegistration = observeHostRegistration(
                hostId,
                entryBefore,
              );
              const requestSettings = async () => {
                const entryAtSend = binding.directory.findById(hostId) ?? null;
                const sendRegistration = observeHostRegistration(
                  hostId,
                  entryAtSend,
                );
                if (
                  (entryAtSend !== null &&
                    dialableHostEndpoint(entryAtSend) === null) ||
                  sendRegistration.epoch !== startedRegistration.epoch ||
                  sendRegistration.signature !== startedRegistration.signature
                ) {
                  throw new Error("Host registration changed");
                }
                const client = resolveNamedHostClient(binding, hostId);
                if (client === null) throw new Error("Host unavailable");
                return client.request("environment.status", {});
              };
              const answer = await queryClient
                .fetchQuery(
                  queryOptions({
                    // A staged wake must not join a status read begun before it.
                    queryKey: [
                      ...hostQueryKeys.method<
                        HostRpcRegistry,
                        "environment.status"
                      >(hostId, "environment.status", {}),
                      "sandbox-settings",
                      uuidv4(),
                    ],
                    queryFn: requestSettings,
                    staleTime: 0,
                    gcTime: 0,
                    retry: false,
                  }),
                )
                .catch((error: unknown) =>
                  error instanceof HostRpcError &&
                  error.code === "E_HOST_UNSUPPORTED" &&
                  error.method === "environment.status"
                    ? ("unsupported" as const)
                    : null,
                );
              const entryAfter = binding.directory.findById(hostId) ?? null;
              const currentRegistration = observeHostRegistration(
                hostId,
                entryAfter,
              );
              if (
                entryBefore !== null &&
                dialableHostEndpoint(entryAfter) === null
              ) {
                return null;
              }
              if (
                currentRegistration.epoch !== startedRegistration.epoch ||
                currentRegistration.signature !== startedRegistration.signature
              ) {
                return null;
              }
              return answer;
            },
            wake: (hostId: string, gesture: SandboxVerbGesture) =>
              startSandboxWake(queryClient, binding, hostId, gesture),
            windowSurfaceKey: () => windowSurfaceKeyRef.current,
            now: Date.now,
            sleep: (ms: number) =>
              new Promise<void>((resolve) => {
                setTimeout(resolve, ms);
              }),
          },
    [binding, queryClient, runnerHost, userId],
  );
}

/** What became of an explicit terminal ask on a surface's stage. */
export type StagedTerminalAsk =
  /** The draft transfer already owns this stage. */
  | { readonly kind: "moving" }
  /** The stage took it: the terminal opens on the handoff. */
  | { readonly kind: "taken" }
  /** The stage's sandbox is awake already: open the terminal there now. */
  | { readonly kind: "awake"; readonly hostId: string }
  /** The stage cannot take it: the caller opens its terminal as it would. */
  | { readonly kind: "not-taken" };

/**
 * An explicit terminal ask on a surface's stage (a Settings row's Open
 * terminal, the landing panel's `+`) is a first action, as a send is: the
 * stage is marked to open a folderless terminal on its sandbox once it is
 * awake, and its create or wake starts when none is running. A run that
 * stopped short starts again as the line's Retry or Keep waiting would, under
 * the key the stage's rule names. A sandbox that is up with settings that did
 * not apply is awake: its terminal opens there now. While a stage holds the
 * surface the ask never falls through to the host the surface falls back to;
 * only a stage in its handoff (the surface is already on the sandbox) leaves
 * it to the caller.
 */
export function startStagedTerminal(
  surfaceKey: string,
  start: (fresh: boolean) => void,
): StagedTerminalAsk {
  const current = stageTakingTerminal(readStagedSandbox(surfaceKey));
  if (current === null) {
    return { kind: "not-taken" };
  }
  if (current.failure?.kind === "settings" && current.createdHostId !== null) {
    return { kind: "awake", hostId: current.createdHostId };
  }
  useStagedSandboxStore.getState().report(surfaceKey, { openTerminal: true });
  if (current.phase === "staged" || current.failure !== null) {
    start(stagedCreateNeedsFreshKey(current));
  }
  return { kind: "taken" };
}

/**
 * Whether pressing Open terminal on `surfaceKey` should anchor `stage` to the
 * active `draftId`. On the shared window surface, a pick moves to the draft
 * shown unless its key is still saved (and not being retired) under its prior
 * draft.
 */
function shouldAnchorLandingTerminalToDraft(
  surfaceKey: string,
  stage: StagedSandbox | null,
  draftId: string | null,
): boolean {
  if (
    draftId === null ||
    stage === null ||
    stage.phase === "handoff" ||
    stage.target.kind !== "new"
  )
    return false;
  if (stage.ownerId === null) return true;
  if (
    !isWindowComposerSurfaceKey(surfaceKey) ||
    stage.phase !== "staged" ||
    stage.sendTaken ||
    stage.ownerId === draftId
  )
    return false;
  const userId = signedInUserId();
  return !(
    stage.clientRequestId !== null &&
    readTerminalRequest(userId, stage.ownerId)?.clientRequestId ===
      stage.clientRequestId &&
    !isTerminalRequestRetiring(userId, stage.ownerId, stage.clientRequestId)
  );
}

/**
 * A terminal asked for on the landing composer's stage: the panel's `+` and
 * the staged block's `Open terminal instead`. The stage takes it as its first
 * action, and the start page's terminal panel opens it on the sandbox once it
 * is awake (`handOff`); a sandbox that is up already opens it there now. The
 * same credit checks as a send, and no agent sign-in.
 */
export function openLandingStagedTerminal(
  surfaceKey: string,
  windowSurfaceKey: string,
  runner: StagedSandboxRunner,
): StagedTerminalAsk {
  if (stagedSandboxMoveInFlight(surfaceKey)) return { kind: "moving" };
  const draftId = useLandingDraftStore.getState().activeDraftId;
  const stage = readStagedSandbox(surfaceKey);
  if (
    draftId !== null &&
    shouldAnchorLandingTerminalToDraft(surfaceKey, stage, draftId)
  ) {
    useStagedSandboxStore.getState().report(surfaceKey, { ownerId: draftId });
  }
  const ask = startStagedTerminal(surfaceKey, (fresh) =>
    runner(surfaceKey, fresh, {
      taskId: null,
      resume: false,
    }),
  );
  if (ask.kind === "awake") {
    // The terminal opens on the sandbox now: its saved request is done.
    retireTerminalRequest(surfaceKey, readStagedSandbox(surfaceKey));
    markStagedSandboxInUse(surfaceKey, ask.hostId);
    const pinKey = stagedSandboxPinSurfaceKey(surfaceKey, windowSurfaceKey);
    useSurfaceHostSelectionStore.getState().setSelection(pinKey, ask.hostId);
    useLandingPanelStore.getState().requestTerminal(pinKey, ask.hostId);
  }
  return ask;
}

/** {@link openLandingStagedTerminal} for the landing composer's staged block. */
export function useOpenLandingStagedTerminal(surfaceKey: string): () => void {
  const runner = useStagedSandboxRunner();
  const windowSurfaceKey = useComposerSurfaceHostKey();
  return useCallback(() => {
    openLandingStagedTerminal(surfaceKey, windowSurfaceKey, runner);
  }, [runner, surfaceKey, windowSurfaceKey]);
}

/**
 * The send side of a staged sandbox (a
 * two-phase handoff). Phase 1 creates or wakes the staged sandbox and waits
 * until it is ready, then pins the surface to it (`runStagedSandbox`); phase
 * 2 is {@link useStagedSandboxHandoff}'s.
 *
 * `surfaceKey` `null` stages nothing (a request that named its host).
 *
 * `terminal` opens a folderless terminal on the new host from the line, in
 * the surface's epic; `null` where the surface has no epic to open it in.
 */
export function useStagedSandboxSend(input: {
  readonly surfaceKey: string | null;
  readonly terminal: StagedSandboxTerminal<void> | null;
  /** The task the surface is in, which the create names; `null` on landing. */
  readonly taskId: string | null;
  /**
   * The draft this composer holds, where the surface's stage is shared by
   * several (landing): the handoff resubmits only the one that sent.
   */
  readonly ownerId: string | null;
  /**
   * Whether this composer holds the draft that sent, whichever owner sent
   * it: the modal's draft is the epic's, shared by its tabs. A landing draft
   * or the picker holds only its own, so a line action there takes over a
   * gone draft's boot without its send.
   */
  readonly claimsSend: boolean;
  /** Refresh a refused captured launch before retrying the handoff. */
  readonly retryHandoff?: () => Promise<void> | null;
  /** Capture the landing Retry click before any handoff preparation waits. */
  readonly captureRetryAuthority?: (
    ownerId: string | null,
  ) => StagedRetryAuthority | null;
  /** What the line calls taking the stage off, for this surface's host. */
  readonly chooseAnotherHostLabel: string;
}): StagedSandboxSend {
  const {
    surfaceKey,
    terminal,
    taskId,
    ownerId,
    claimsSend,
    retryHandoff,
    captureRetryAuthority,
    chooseAnotherHostLabel,
  } = input;
  const stage = useStagedSandbox(surfaceKey ?? "");
  const verb = useSandboxVerb(stage?.createdSandboxId ?? "");
  const runner = useStagedSandboxRunner();

  const run = useCallback(
    (fresh: boolean): void => {
      if (surfaceKey === null) return;
      runner(surfaceKey, fresh, {
        taskId,
        resume: false,
      });
    },
    [runner, surfaceKey, taskId],
  );
  // A line action on a stage whose sending draft is gone (its modal's tab or
  // its start page closed) is this composer's. The handoff resubmits the send
  // only where this composer holds the draft that sent (`claimsSend`); a
  // stage carrying a terminal ask and no send keeps to the terminal, and one
  // with nothing to resubmit ends on the awake sandbox, the surface pinned.
  const runFromLine = useCallback(
    (fresh: boolean): void => {
      if (surfaceKey === null) return;
      const current = readStagedSandbox(surfaceKey);
      if (current !== null && !handoffOwnerLive(surfaceKey, current.ownerId)) {
        useStagedSandboxStore.getState().report(surfaceKey, {
          ownerId,
          sendTaken:
            (current.sendTaken && (current.chatLaunch ?? null) === null) ||
            (claimsSend && !current.openTerminal && !preparingDraft(current)),
        });
      }
      run(fresh);
    },
    [claimsSend, ownerId, run, surfaceKey],
  );
  // The draft's resubmit on the ready sandbox, again. A draft that is gone
  // leaves nothing to send but where this composer holds it.
  const onSendAgain = useCallback((): void => {
    if (surfaceKey === null) return;
    const current = readStagedSandbox(surfaceKey);
    if (current === null) return;
    if (handoffOwnerLive(surfaceKey, current.ownerId)) {
      if (captureRetryAuthority !== undefined) {
        const authority = captureRetryAuthority(current.ownerId);
        if (authority !== null)
          beginStagedRetry(surfaceKey, current, authority);
        return;
      }
      const proceed = (): void => {
        if (
          readStagedSandbox(surfaceKey) !== current ||
          !handoffOwnerLive(surfaceKey, current.ownerId)
        ) {
          return;
        }
        useStagedSandboxStore.getState().report(surfaceKey, { failure: null });
      };
      const retry =
        current.ownerId === ownerId ? (retryHandoff?.() ?? null) : null;
      if (retry === null) proceed();
      else void retry.then(proceed, proceed);
    } else if (claimsSend) {
      useStagedSandboxStore
        .getState()
        .report(surfaceKey, { ownerId, failure: null });
    } else {
      useStagedSandboxStore.getState().clear(surfaceKey);
    }
  }, [captureRetryAuthority, claimsSend, ownerId, retryHandoff, surfaceKey]);
  const newHost = useNewHostActions(
    surfaceKey,
    stage?.createdHostId ?? null,
    terminal,
    runFromLine,
  );

  const intercept = useCallback(
    (chatLaunch: StagedChatLaunch | null): boolean => {
      if (surfaceKey === null) return false;
      const current = readStagedSandbox(surfaceKey);
      if (current === null) return false;
      if (stagedSandboxMoveInFlight(surfaceKey)) return true;
      if (current.phase === "handoff") {
        // The resubmit on the new host was refused: this send is the
        // person's own, on the host the surface is already pinned to. A
        // reserved Retry owns the failure, so this send takes nothing.
        if (current.failure !== null) {
          if (stagedHandoffRetryBusy(surfaceKey)) return true;
          useStagedSandboxStore.getState().clear(surfaceKey);
        }
        return false;
      }
      // A first action that stopped short leaves a stage like any other: the
      // send runs it again. The action it hands off is the owner's alone; one
      // in flight takes any other send and records nothing, and the chip says
      // it is busy. A boot with no send (a terminal ask started it, or the
      // draft that sent is gone) is handed off with this one.
      if (current.phase === "staged" || current.failure !== null) {
        useStagedSandboxStore
          .getState()
          .report(surfaceKey, { ownerId, chatLaunch, sendTaken: true });
        run(stagedCreateNeedsFreshKey(current));
      } else if (!current.sendTaken) {
        useStagedSandboxStore
          .getState()
          .report(surfaceKey, { ownerId, chatLaunch, sendTaken: true });
      }
      return true;
    },
    [ownerId, run, surfaceKey],
  );

  const facts = useSetupLineFacts(
    stage,
    surfaceKey !== null && stagedTerminalOnly(surfaceKey, stage),
  );
  // Only the owning draft can resume preparation without another gesture.
  useEffect(() => {
    if (
      facts?.setupHeld === "recovered" &&
      stage?.phase === "creating" &&
      stage.ownerId === ownerId &&
      preparingDraft(stage) &&
      surfaceKey !== null &&
      readStagedSandbox(surfaceKey) === stage
    )
      runner(surfaceKey, false, { taskId, resume: true });
  }, [facts?.setupHeld, ownerId, runner, stage, surfaceKey, taskId]);
  // A sandbox that rested on its own ends the wait with the draft kept, as
  // Cancel and keep the draft does: the next send wakes it.
  const rested =
    stage !== null &&
    stagedSandboxRested(stage, facts?.sandboxResting ?? false);
  useEffect(() => {
    if (surfaceKey !== null && rested)
      useStagedSandboxStore.getState().cancel(surfaceKey);
  }, [rested, surfaceKey]);

  const stop = useCallback((): void => {
    if (surfaceKey === null || stage === null) return;
    const clearCurrentStage = (): void => {
      const current = readStagedSandbox(surfaceKey);
      if (current?.clientRequestId !== stage.clientRequestId) return;
      retireTerminalRequest(surfaceKey, current);
      useStagedSandboxStore.getState().clear(surfaceKey);
    };
    if (stage.createdSandboxId === null) clearCurrentStage();
    else verb.mutate("stop", { onSuccess: clearCurrentStage });
  }, [stage, surfaceKey, verb]);

  const mounted = useLiveFlag(true);
  const line =
    surfaceKey === null || stage === null || facts === null ? null : (
      <>
        <SandboxSetupLine
          stage={stage}
          name={stage.target.name}
          facts={facts}
          priceBeside
          actions={{
            onKeepWaiting: () => runFromLine(false),
            onCancel: () => useStagedSandboxStore.getState().cancel(surfaceKey),
            onWaitCancelled: stagedWaitWithdrawal(
              surfaceKey,
              stage,
              facts.capacityWaitSummary,
              (current) => {
                if (mounted() && stagedTerminalOnly(surfaceKey, current))
                  useStagedSandboxStore.getState().cancel(surfaceKey);
              },
            ),
            onChooseAnotherHost: () => {
              letGoOfPickedSandbox(surfaceKey, null);
              void useStagedSandboxStore
                .getState()
                .pick(surfaceKey, null, null);
            },
            chooseAnotherHostLabel,
            onRetryCreation: () => runFromLine(true),
            onRetry: () => runFromLine(stagedCreateNeedsFreshKey(stage)),
            onSendAgain,
            onChangeShape: () => {
              useStagedSandboxStore.getState().cancel(surfaceKey);
              openStagedShapeSheet(surfaceKey);
            },
            onRetryApplying: newHost.onRetryApplying,
            onRepairSetup: newHost.onRepairSetup,
            repairSetupPending: newHost.repairSetupPending,
            applyingPending: newHost.applyingPending,
            applyingError: newHost.applyingError,
            onStop: stop,
            onOpenTerminal: terminalOpenButtonAction(newHost.onOpenTerminal),
          }}
        />
        <StagedStopFailure stage={stage} onRetry={stop} />
      </>
    );

  const { admitsStart, guard } = useStagedStartGuard(surfaceKey, facts);

  return {
    intercept,
    admitsStart,
    startGuard: guard,
    line: (
      <>
        {line}
        <SandboxWakeOffer offer={guard.offer} />
      </>
    ),
    preparation: facts?.canPrepare ? { run, costLine: facts.costLine } : null,
  };
}

/** {@link useStagedStartGuard} for a control with no setup line: a toast asks. */
export function useAdmitsStagedStart(surfaceKey: string): {
  readonly admitsStart: () => boolean;
  readonly guard: SandboxWakeGuard;
} {
  const facts = useStagedStartFacts(useStagedSandbox(surfaceKey));
  const { admitsStart, guard } = useStagedStartGuard(surfaceKey, facts);
  useWakeOfferToast(guard);
  return { admitsStart, guard };
}

/** {@link useSetupLineFacts}' price alone. `null` while there is no stage. */
function useStagedStartFacts(
  stage: StagedSandbox | null,
): Pick<SandboxSetupLineFacts, "startCost"> | null {
  const target = stage?.target ?? null;
  const sandboxId = stagedSandboxId(stage);
  const catalogue = useSandboxCatalogue(target?.kind === "new").data ?? null;
  const row = useSandboxList(sandboxId !== null).data?.sandboxes.find(
    (candidate) => candidate.id === sandboxId,
  );
  return useMemo(() => {
    if (target === null) return null;
    if (row?.state === "awake") return { startCost: null };
    let price: StagePrice | null = null;
    if (target.kind === "existing") {
      price = restingStagePrice(row);
    } else if (catalogue !== null) {
      price = stagePrice(catalogue, target.shape);
    }
    return {
      startCost: stagedStartCost(
        target,
        target.configuration,
        price,
        stagedCostLine(target.configuration, price),
      ),
    };
  }, [catalogue, row, target]);
}

function stagedCostLine(
  configuration: StageConfiguration,
  price: StagePrice | null,
): string {
  return priceClause({
    configuration,
    price,
    needsCredits: false,
    billingStarted: false,
    audience: "private",
    reachHost: null,
    unmovedComputer: null,
  }).text;
}

/** The sandbox a stage woke or created; `null` before a New one has its row. */
function stagedSandboxId(stage: StagedSandbox | null): string | null {
  return (
    stage?.createdSandboxId ??
    (stage?.target.kind === "existing" ? stage.target.sandboxId : null)
  );
}

/** A resting sandbox of the person's costs what its row says. */
function restingStagePrice(row: SandboxSummary | undefined): StagePrice | null {
  const price = row?.priceMcPerHour;
  return price === null || price === undefined
    ? null
    : {
        awakeMcPerHour: price.awakeMc,
        suspendedMcPerHour: price.suspendedMc,
        stoppedMcPerHour: price.stoppedMc,
        exact: true,
        offer: price.offer ?? null,
      };
}

/**
 * The guard on a press that starts a surface's stage. The surface shows the
 * stage's price, so only a price not known here asks for a second press.
 */
function useStagedStartGuard(
  surfaceKey: string | null,
  facts: Pick<SandboxSetupLineFacts, "startCost"> | null,
): {
  readonly admitsStart: () => boolean;
  readonly guard: SandboxWakeGuard;
} {
  const guard = usePaidStartGuard(facts?.startCost ?? null, true);
  const admitsStart = useCallback((): boolean => {
    const current = surfaceKey === null ? null : readStagedSandbox(surfaceKey);
    const starts =
      current !== null &&
      (current.phase === "staged" || current.failure !== null);
    return !starts || guard.admits();
  }, [guard, surfaceKey]);
  return { admitsStart, guard };
}

/**
 * Stop needs the row's word that the sandbox is awake. A listed row can still
 * read its resting state while a start or resume runs: the stage's boot step
 * says so first, and a pending verb does until a list answer newer than it
 * reads the row awake.
 */
function stopOffered(
  stage: StagedSandbox | null,
  row: SandboxSummary | undefined,
  listedAt: number,
  operation: SandboxRowOperation | null,
): boolean {
  const waking =
    (stage?.step === "booting" && stage.failure === null) ||
    (operation?.kind === "pending" &&
      (operation.verb === "start" || operation.verb === "resume") &&
      listedAt < operation.submittedAt);
  return row?.state === "awake" && !waking;
}

function stagedCapacityWaitSummary(
  stage: StagedSandbox | null,
  row: SandboxSummary | undefined,
  listFailed: boolean,
): SandboxSummary | undefined {
  if (
    stage?.phase !== "creating" ||
    stage.failure !== null ||
    listFailed ||
    row === undefined ||
    sandboxCapacityWait(row) === null
  )
    return undefined;
  const hostId =
    stage.createdHostId ??
    (stage.target.kind === "existing" ? stage.target.hostId : null);
  if (row.hostId !== hostId) return undefined;
  if (
    typeof stage.wakeOperationId === "string" &&
    stage.wakeOperationId !== row.wakeOperationId
  )
    return undefined;
  return row;
}

/**
 * A start on a composer surface that carries no message: the task's New
 * terminal picker's, or one a terminal ask started that no send took since.
 */
function stagedTerminalOnly(
  surfaceKey: string,
  stage: StagedSandbox | null,
): boolean {
  if (stage === null) return false;
  if (isTaskTerminalSurface(surfaceKey)) return true;
  return stage.openTerminal && !stage.sendTaken;
}

/**
 * The facts the setup line reads beyond its stage: the cost line, and for the
 * shape refusal the region, the shape and whether a smaller one is affordable.
 * `terminalOnly` is the surface's to say. `null` while there is no stage.
 */
export function useSetupLineFacts(
  stage: StagedSandbox | null,
  terminalOnly: boolean,
): (SandboxSetupLineFacts & { readonly canPrepare: boolean }) | null {
  const user = useAuthUser().data ?? null;
  const teamBalanceMc = useTeamBundleBalances();
  const catalogue = useSandboxCatalogue(stage !== null).data ?? null;
  const readinessLine = useSandboxGetStagedReadinessLine(stage);
  const sandboxList = useSandboxList();
  const sandboxes = sandboxList.data?.sandboxes;
  // Whether the stage's sandbox is awake: `null` until the list has its row.
  const stageSandboxId = stagedSandboxId(stage);
  const stageRow =
    stageSandboxId === null
      ? undefined
      : sandboxes?.find((candidate) => candidate.id === stageSandboxId);
  const setupHeld = useSandboxSetupHeld(stageRow, sandboxList, stage);
  const sandboxAwake =
    stageRow === undefined ? null : stageRow.state === "awake";
  const sandboxResting =
    stageRow?.state === "suspended" || stageRow?.state === "stopped";
  const sandboxWakeRefusalMessage = stagedWakeRefusalMessage(stage, stageRow);
  const capacityWaitSummary = stagedCapacityWaitSummary(
    stage,
    stageRow,
    sandboxList.isError,
  );
  const operation = useSandboxOperation(stageSandboxId ?? "");
  const sandboxStoppable = stopOffered(
    stage,
    stageRow,
    sandboxList.dataUpdatedAt,
    operation,
  );
  const existingPrice = useMemo<StagePrice | null>(
    () =>
      stage?.target.kind === "existing" ? restingStagePrice(stageRow) : null,
    [stage, stageRow],
  );
  return useMemo(() => {
    if (stage === null) return null;
    if (stage.target.kind === "existing" || catalogue === null) {
      const costLine = stagedCostLine(
        stage.target.configuration,
        existingPrice,
      );
      return {
        canPrepare: false,
        costLine,
        startCost: sandboxAwake
          ? null
          : stagedStartCost(
              stage.target,
              stage.target.configuration,
              existingPrice,
              costLine,
            ),
        regionLabel: "",
        shapeLabel: "",
        smallerShapeAffordable: false,
        sandboxAwake,
        setupHeld,
        sandboxStoppable,
        sandboxResting,
        sandboxWakeRefusalMessage,
        capacityWaitSummary,
        terminalOnly,
      };
    }
    const { shape, configuration } = stage.target;
    const price = stagePrice(catalogue, shape);
    const smallest = stageSmallestShape(catalogue, shape);
    const region =
      stageProviderForShape(catalogue, shape)?.regions.find(
        (candidate) => candidate.id === shape.region,
      ) ?? null;
    const costLine = stagedCostLine(configuration, price);
    return {
      canPrepare:
        configuration.kind === "personal" &&
        price !== null &&
        !stageNeedsCredits(
          stageBalanceMc(user, configuration, teamBalanceMc),
          price,
        ),
      costLine,
      startCost: sandboxAwake
        ? null
        : stagedStartCost(stage.target, configuration, price, costLine),
      readinessLine,
      // A region the catalogue does not name is left unsaid, never its id.
      regionLabel: region === null ? "" : region.label,
      shapeLabel: sandboxShapeLabel(shape.cpus, shape.memoryMb),
      // A larger staged shape has a smaller one the balance covers when it
      // covers the smallest's hour.
      smallerShapeAffordable:
        smallest !== null &&
        !smallest.isStaged &&
        !teamCannotCoverAnHour(
          stageBalanceMc(user, configuration, teamBalanceMc),
          smallest.awakeMcPerHour,
        ),
      sandboxAwake,
      setupHeld,
      sandboxStoppable,
      sandboxResting,
      sandboxWakeRefusalMessage,
      capacityWaitSummary,
      terminalOnly,
    };
  }, [
    catalogue,
    readinessLine,
    existingPrice,
    sandboxAwake,
    setupHeld,
    sandboxResting,
    sandboxStoppable,
    sandboxWakeRefusalMessage,
    capacityWaitSummary,
    stage,
    teamBalanceMc,
    terminalOnly,
    user,
  ]);
}

/** Readiness belongs only to a New target before it has a sandbox row. */
function useSandboxGetStagedReadinessLine(
  stage: StagedSandbox | null,
): string | null {
  const newTarget =
    stage?.target.kind === "new" && stage.createdSandboxId === null
      ? stage.target
      : null;
  const readiness = useSandboxGetReadiness(
    newTarget?.configuration ?? null,
    newTarget?.shape ?? null,
  );
  return readiness.isSuccess && !readiness.isFetching ? readiness.data : null;
}

/**
 * What a staged resubmit did: `true` its create went out, `false` it was
 * refused because the selected agent is unavailable, `"not-sent"` it can be
 * retried, or, while the send is still being prepared (its images read and
 * inlined), a promise of whether it reached its create.
 */
export type StagedResubmit = boolean | "not-sent" | Promise<boolean | "stale">;

/** The account evidence captured at the gesture that took a staged Send. */
export interface StagedSendScope {
  readonly auth: AuthService | null;
  readonly signIn: PressSignIn | null;
  readonly accountId: string | null;
  readonly lifetime: AccountWriteLifetime;
  readonly removal: LocalCredentialRemovalFact | null;
}

/** Recheck the original handoff ownership before an explicit Retry. */
export function stagedScopeRetryCurrent(
  scope: StagedSendScope,
  auth: AuthService | null,
  accountId: string | null,
): boolean {
  if (
    auth === null ||
    scope.auth !== auth ||
    accountId === null ||
    scope.accountId !== accountId ||
    scope.lifetime.accountId !== accountId ||
    !accountWriteLifetimeCurrent(scope.lifetime) ||
    signedInUserId() !== accountId ||
    !auth.isCommittedLocalIdentityAdmitted(accountId)
  )
    return false;
  const original = scope.removal;
  return (
    original !== null &&
    credentialEvidenceSettled(
      auth,
      original,
      auth.captureLocalCredentialRemoval(),
    )
  );
}

/** The captured credential evidence continues into `current`, with neither side pending, removed, revoked or unknown. */
function credentialEvidenceSettled(
  auth: AuthService,
  original: LocalCredentialRemovalFact,
  current: LocalCredentialRemovalFact | null,
): boolean {
  return (
    current !== null &&
    auth.localCredentialEvidenceContinues(original, current) &&
    original.pending === null &&
    current.pending === null &&
    credentialOutcomeKept(original) &&
    credentialOutcomeKept(current)
  );
}

function credentialOutcomeKept(fact: LocalCredentialRemovalFact): boolean {
  return (
    fact.outcome !== "removed" &&
    fact.outcome !== "revoked" &&
    fact.outcome !== "unknown"
  );
}

/** The original Retry click, kept through the owner's model and Send waits. */
export interface StagedRetryAuthority extends StagedSendScope {
  readonly press: WritePress;
  readonly current: () => boolean;
  /** The Retry click's own issue authority after its handoff transfers. */
  readonly issueCurrent: () => boolean;
}

interface RetryIntent {
  readonly kind: "retry";
  readonly ownerId: string | null;
  readonly failure: StagedSandbox["failure"];
  readonly authority: StagedRetryAuthority;
  readOwner: object | null;
  readyOwner: object | null;
}

/** One invocation owns an answer only while its handoff lineage is live. */
interface ResubmitInvocation extends StagedSendScope {
  readonly kind: "send";
  readonly retry: boolean;
  readonly ownerId: string | null;
  waitingFor: Promise<void> | null;
  owed: boolean;
  claimant: (() => void) | null;
}

interface UnissuedRetry {
  readonly kind: "unissued";
  readonly ownerId: string | null;
  readonly failure: StagedSandbox["failure"];
  readonly auth: AuthService;
  readonly accountId: string;
  readonly lifetime: AccountWriteLifetime;
  readonly removal: LocalCredentialRemovalFact;
}

// Weak keys let a detached stage disappear even if its old request never answers.
const resubmitsInFlight = new WeakMap<
  StagedSandboxLineage,
  ResubmitInvocation | RetryIntent | UnissuedRetry | "blocked"
>();

function unissuedRetryCurrent(previous: UnissuedRetry): boolean {
  const current = previous.auth.captureLocalCredentialRemoval();
  return (
    current !== null &&
    accountWriteLifetimeCurrent(previous.lifetime) &&
    previous.auth.localCredentialEvidenceContinues(previous.removal, current) &&
    previous.removal.pending === null &&
    current.pending === null &&
    previous.removal.outcome !== "removed" &&
    previous.removal.outcome !== "revoked" &&
    previous.removal.outcome !== "unknown" &&
    current.outcome !== "removed" &&
    current.outcome !== "revoked" &&
    current.outcome !== "unknown" &&
    previous.auth.isCommittedLocalIdentityAdmitted(previous.accountId)
  );
}

function beginStagedRetry(
  surfaceKey: string,
  stage: StagedSandbox,
  authority: StagedRetryAuthority,
): void {
  if (
    stage.phase !== "handoff" ||
    stage.failure === null ||
    !authority.current()
  )
    return;
  const lineage = stagedSandboxLineage(stage);
  const previous = resubmitsInFlight.get(lineage);
  if (previous !== undefined) {
    if (
      previous === "blocked" ||
      previous.kind !== "unissued" ||
      previous.ownerId !== stage.ownerId ||
      previous.failure !== stage.failure ||
      previous.auth !== authority.auth ||
      previous.accountId !== authority.accountId ||
      !accountWriteLifetimeCurrent(authority.lifetime) ||
      !unissuedRetryCurrent(previous) ||
      !handoffOwnerLive(surfaceKey, stage.ownerId)
    )
      return;
  }
  const retryAuthority: StagedRetryAuthority =
    previous !== undefined
      ? {
          ...authority,
          lifetime: previous.lifetime,
          removal: previous.removal,
          current: () =>
            authority.current() &&
            accountWriteLifetimeCurrent(authority.lifetime) &&
            unissuedRetryCurrent(previous),
        }
      : authority;
  const intent: RetryIntent = {
    kind: "retry",
    ownerId: stage.ownerId,
    failure: stage.failure,
    authority: retryAuthority,
    readOwner: null,
    readyOwner: null,
  };
  // A Send already waiting on this stage cannot revive after this Retry ends.
  lineage.retryEpoch = {};
  resubmitsInFlight.set(lineage, intent);
  wakeHandoffOwner(surfaceKey, stage.ownerId);
}

/** An explicit Retry owns this handoff until it either stops or dispatches. */
export function stagedHandoffRetryBusy(surfaceKey: string): boolean {
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null || stage.phase !== "handoff" || stage.failure === null)
    return false;
  const slot = resubmitsInFlight.get(stagedSandboxLineage(stage));
  return (
    slot !== undefined &&
    slot !== "blocked" &&
    (slot.kind === "retry" || (slot.kind === "send" && slot.retry))
  );
}

function sameResubmitLineage(
  surfaceKey: string,
  lineage: StagedSandboxLineage,
  invocation: ResubmitInvocation,
): boolean {
  const stage = readStagedSandbox(surfaceKey);
  return (
    resubmitsInFlight.get(lineage) === invocation &&
    stage !== null &&
    stage.phase === "handoff" &&
    stage.ownerId === invocation.ownerId &&
    stagedSandboxLineage(stage) === lineage
  );
}

function currentResubmit(
  surfaceKey: string,
  lineage: StagedSandboxLineage,
  invocation: ResubmitInvocation,
): boolean {
  return (
    sameResubmitLineage(surfaceKey, lineage, invocation) &&
    handoffOwnerLive(surfaceKey, invocation.ownerId)
  );
}

/** An invalid owner cannot cause the surviving old handoff to replay on remount. */
function blockResubmit(
  surfaceKey: string,
  lineage: StagedSandboxLineage,
  invocation: ResubmitInvocation,
): void {
  if (resubmitsInFlight.get(lineage) !== invocation) return;
  invocation.claimant = null;
  const stage = readStagedSandbox(surfaceKey);
  if (
    invocation.retry &&
    invocation.owed &&
    stage?.phase === "handoff" &&
    stage.failure !== null &&
    stage.ownerId === invocation.ownerId &&
    stagedSandboxLineage(stage) === lineage &&
    invocation.auth !== null &&
    invocation.accountId !== null &&
    invocation.removal !== null
  ) {
    resubmitsInFlight.set(lineage, {
      kind: "unissued",
      ownerId: invocation.ownerId,
      failure: stage.failure,
      auth: invocation.auth,
      accountId: invocation.accountId,
      lifetime: invocation.lifetime,
      removal: invocation.removal,
    });
  } else resubmitsInFlight.set(lineage, "blocked");
}

function retireResubmit(
  surfaceKey: string,
  lineage: StagedSandboxLineage,
  invocation: ResubmitInvocation,
): void {
  if (resubmitsInFlight.get(lineage) !== invocation) return;
  if (sameResubmitLineage(surfaceKey, lineage, invocation))
    blockResubmit(surfaceKey, lineage, invocation);
  else resubmitsInFlight.delete(lineage);
}

/** Resolve only the invocation that still owns this handoff. */
function settleResubmit(
  surfaceKey: string,
  lineage: StagedSandboxLineage,
  invocation: ResubmitInvocation,
  outcome: boolean | "not-sent",
): void {
  if (!currentResubmit(surfaceKey, lineage, invocation)) return;
  resubmitsInFlight.delete(lineage);
  if (outcome === true) {
    useStagedSandboxStore.getState().clear(surfaceKey);
  } else {
    useStagedSandboxStore.getState().report(surfaceKey, {
      failure:
        outcome === "not-sent" ? { kind: "not-sent" } : { kind: "no-provider" },
    });
  }
}

function credentialRemovedOrRevoked(
  fact: LocalCredentialRemovalFact | null,
): boolean {
  return fact?.outcome === "removed" || fact?.outcome === "revoked";
}

/**
 * What the credential evidence lets an owed Send do: wait out a pending
 * removal (waking its claimant once it settles), block on a removed, revoked,
 * broken or unknown credential, or go on to its account checks.
 */
function owedRemovalStep(
  invocation: ResubmitInvocation,
  auth: AuthService,
): "wait" | "block" | "continue" {
  const removal = invocation.removal;
  const currentRemoval = auth.captureLocalCredentialRemoval();
  if (
    credentialRemovedOrRevoked(removal) ||
    credentialRemovedOrRevoked(currentRemoval)
  )
    return "block";
  const pending = currentRemoval?.pending ?? removal?.pending ?? null;
  if (pending !== null) {
    if (invocation.waitingFor !== pending) {
      invocation.waitingFor = pending;
      // A held IPC cannot retain a detached draft or its auth objects.
      const weak = new WeakRef(invocation);
      void pending.then(() => {
        const current = weak.deref();
        if (current?.waitingFor !== pending) return;
        current.waitingFor = null;
        current.claimant?.();
      });
    }
    return "wait";
  }
  if (
    removal === null ||
    currentRemoval === null ||
    !auth.localCredentialEvidenceContinues(removal, currentRemoval) ||
    removal.outcome === "unknown" ||
    currentRemoval.outcome === "unknown"
  )
    return "block";
  return "continue";
}

/** Publish a stopped Send only after the same account re-enters this handoff. */
function settleOwedResubmit(
  surfaceKey: string,
  lineage: StagedSandboxLineage,
  invocation: ResubmitInvocation,
  auth: AuthService | null,
): void {
  if (!invocation.owed) return;
  if (!currentResubmit(surfaceKey, lineage, invocation)) {
    retireResubmit(surfaceKey, lineage, invocation);
    return;
  }
  if (
    auth === null ||
    invocation.auth === null ||
    auth !== invocation.auth ||
    invocation.accountId === null ||
    invocation.lifetime.accountId !== invocation.accountId ||
    !accountWriteLifetimeCurrent(invocation.lifetime)
  ) {
    blockResubmit(surfaceKey, lineage, invocation);
    return;
  }
  const removalStep = owedRemovalStep(invocation, auth);
  if (removalStep === "wait") return;
  if (removalStep === "block") {
    blockResubmit(surfaceKey, lineage, invocation);
    return;
  }
  if (!auth.isCommittedLocalIdentityAdmitted(invocation.accountId)) return;
  if (signedInUserId() !== invocation.accountId) {
    blockResubmit(surfaceKey, lineage, invocation);
    return;
  }
  settleResubmit(surfaceKey, lineage, invocation, "not-sent");
}

/** One run of the hand-off effect, for a live stage on its lineage. */
interface HandoffPass {
  readonly surfaceKey: string;
  readonly lineage: StagedSandboxLineage;
  readonly ownerId: string | null;
  readonly auth: AuthService | null;
  readonly live: { readonly current: HandoffLive };
  readonly hasLandingAdmission: boolean;
}

/** What this render says about the handoff's host and its Retry. */
interface HandoffFacts {
  readonly handoffReady: boolean;
  readonly retryReady: boolean;
  readonly handedOff: boolean;
  readonly canSubmit: boolean;
  readonly retryHandoff: (() => Promise<void> | null) | undefined;
}

interface HandoffLive {
  mounted: boolean;
  auth: AuthService | null;
}

/**
 * A run that ends here. `release` detaches the claim it left, if any;
 * `forget` drops the record of the last hand-off.
 */
interface HandoffStop {
  readonly kind: "stop";
  readonly release: (() => void) | undefined;
  readonly forget: boolean;
}

const HANDOFF_STOP: HandoffStop = {
  kind: "stop",
  release: undefined,
  forget: false,
};

function handoffClaim(release: () => void): HandoffStop {
  return { kind: "stop", release, forget: false };
}

/** Let the owner's claim settle an owed Send; the release detaches it. */
function attachResubmitClaimant(
  pass: HandoffPass,
  invocation: ResubmitInvocation,
): () => void {
  const claimant = (): void => {
    if (pass.live.current.mounted)
      settleOwedResubmit(
        pass.surfaceKey,
        pass.lineage,
        invocation,
        pass.live.current.auth,
      );
  };
  invocation.claimant = claimant;
  if (invocation.owed) claimant();
  return () => {
    if (invocation.claimant === claimant) invocation.claimant = null;
  };
}

/** Whether the handoff slot decides this run, and with which Retry, if any. */
function handoffGate(
  pass: HandoffPass,
  facts: HandoffFacts,
):
  | HandoffStop
  | {
      readonly kind: "go";
      readonly retryAuthority: StagedRetryAuthority | null;
    } {
  const pending = resubmitsInFlight.get(pass.lineage);
  if (pending === "blocked" || pending?.kind === "unissued")
    return HANDOFF_STOP;
  if (pending?.kind === "send") {
    return pass.hasLandingAdmission
      ? handoffClaim(attachResubmitClaimant(pass, pending))
      : HANDOFF_STOP;
  }
  if (pending?.kind === "retry") {
    const retryAuthority = readyRetryAuthority(pass, pending, facts);
    return retryAuthority === null
      ? HANDOFF_STOP
      : { kind: "go", retryAuthority };
  }
  if (!facts.handedOff)
    return { kind: "stop", release: undefined, forget: true };
  return facts.handoffReady
    ? { kind: "go", retryAuthority: null }
    : HANDOFF_STOP;
}

/** An explicit Retry still owns the live handoff it was pressed on. */
function retryIntentCurrent(pass: HandoffPass, pending: RetryIntent): boolean {
  const liveStage = readStagedSandbox(pass.surfaceKey);
  return (
    resubmitsInFlight.get(pass.lineage) === pending &&
    liveStage !== null &&
    liveStage.phase === "handoff" &&
    liveStage.ownerId === pending.ownerId &&
    liveStage.failure === pending.failure &&
    stagedSandboxLineage(liveStage) === pass.lineage &&
    handoffOwnerLive(pass.surfaceKey, pending.ownerId) &&
    pending.authority.current()
  );
}

/**
 * A Retry's authority once its owner's model read is ready on the prepared
 * host; `null` while it waits, or after it stopped.
 */
function readyRetryAuthority(
  pass: HandoffPass,
  pending: RetryIntent,
  facts: HandoffFacts,
): StagedRetryAuthority | null {
  const { surfaceKey, lineage, live } = pass;
  if (!retryIntentCurrent(pass, pending)) {
    if (resubmitsInFlight.get(lineage) === pending)
      resubmitsInFlight.delete(lineage);
    return null;
  }
  if (!facts.retryReady) return null;
  const readOwner = live.current;
  if (!readOwner.mounted) return null;
  if (pending.readyOwner !== readOwner && pending.readOwner !== readOwner) {
    pending.readOwner = readOwner;
    let work: Promise<void> | null;
    try {
      work = facts.retryHandoff?.() ?? null;
    } catch {
      work = null;
    }
    if (work !== null) {
      const ready = (): void => {
        if (
          pending.readOwner !== readOwner ||
          live.current !== readOwner ||
          !readOwner.mounted
        )
          return;
        if (!retryIntentCurrent(pass, pending)) {
          if (resubmitsInFlight.get(lineage) === pending)
            resubmitsInFlight.delete(lineage);
          return;
        }
        pending.readyOwner = readOwner;
        wakeHandoffOwner(surfaceKey, pending.ownerId);
      };
      void work.then(ready, ready);
      return null;
    }
    pending.readyOwner = readOwner;
  }
  return pending.readyOwner === readOwner && facts.canSubmit
    ? pending.authority
    : null;
}

/**
 * The account scope this resubmit sends under. A landing launch with no
 * scope blocks the handoff; one whose pressing sign-in already ended is owed
 * to that account's claim.
 */
function handoffLaunch(
  pass: HandoffPass,
  current: StagedSandbox,
  retryAuthority: StagedRetryAuthority | null,
  readLaunchScope:
    | ((launch: StagedChatLaunch) => StagedSendScope | null)
    | undefined,
):
  | HandoffStop
  | { readonly kind: "scope"; readonly scope: StagedSendScope | null } {
  const chatLaunch = current.chatLaunch ?? null;
  const launchScope =
    retryAuthority ??
    (chatLaunch === null ? null : (readLaunchScope?.(chatLaunch) ?? null));
  if (!pass.hasLandingAdmission) return { kind: "scope", scope: launchScope };
  if (chatLaunch !== null && launchScope === null) {
    resubmitsInFlight.set(pass.lineage, "blocked");
    return HANDOFF_STOP;
  }
  if (
    retryAuthority === null &&
    launchScope !== null &&
    launchScope.signIn !== null &&
    !launchScope.signIn.isCurrent()
  ) {
    const stopped: ResubmitInvocation = {
      kind: "send",
      retry: false,
      ownerId: pass.ownerId,
      auth: launchScope.auth,
      signIn: launchScope.signIn,
      accountId: launchScope.accountId,
      lifetime: launchScope.lifetime,
      removal: launchScope.removal,
      waitingFor: null,
      owed: true,
      claimant: null,
    };
    resubmitsInFlight.set(pass.lineage, stopped);
    return handoffClaim(attachResubmitClaimant(pass, stopped));
  }
  return { kind: "scope", scope: launchScope };
}

/** A modal prepares synchronously. A landing draft may still be binding its workspace. */
function finishDraftPreparation(
  surfaceKey: string,
  stage: StagedSandbox,
  prepared: boolean | void,
): void {
  if (prepared === false || readStagedSandbox(surfaceKey) !== stage) return;
  useStagedSandboxStore.getState().clear(surfaceKey);
}

/** Record the surface's preparation for the new host while its stage still owns this lineage. */
function recordHandoffPreparation(
  pass: HandoffPass,
  preparedHostId: string,
  workspacePrepared: boolean,
): boolean {
  if (pass.hasLandingAdmission && !workspacePrepared) return false;
  const prepared = readStagedSandbox(pass.surfaceKey);
  if (prepared === null || prepared.phase !== "handoff") return false;
  const preparation = stagedSandboxLineage(prepared).preparation;
  if (
    preparation !== pass.lineage.preparation ||
    prepared.ownerId !== pass.ownerId ||
    !handoffOwnerLive(pass.surfaceKey, pass.ownerId)
  )
    return false;
  preparation.preparedHostId = preparedHostId;
  return true;
}

/** Issue the surface's resubmit and settle it while it owns the lineage. */
function issueResubmit(
  pass: HandoffPass,
  launchScope: StagedSendScope | null,
  retryAuthority: StagedRetryAuthority | null,
  submit: (
    retry: StagedRetryAuthority | null,
    current: () => boolean,
    issueCurrent: () => boolean,
  ) => StagedResubmit,
): () => void {
  const { surfaceKey, lineage, live, hasLandingAdmission } = pass;
  const scope = launchScope ?? pressedSendScope(pass.auth);
  const invocation: ResubmitInvocation = {
    kind: "send",
    retry: retryAuthority !== null,
    ownerId: pass.ownerId,
    auth: scope.auth,
    signIn: scope.signIn,
    accountId: scope.accountId,
    lifetime: scope.lifetime,
    removal: scope.removal,
    waitingFor: null,
    owed: false,
    claimant: null,
  };
  // Claim before calling submit: it can synchronously re-enter the store.
  resubmitsInFlight.set(lineage, invocation);
  const detachClaimant = hasLandingAdmission
    ? attachResubmitClaimant(pass, invocation)
    : () => {};
  const settle = (outcome: boolean | "not-sent" | "stale"): void => {
    if (!currentResubmit(surfaceKey, lineage, invocation)) {
      retireResubmit(surfaceKey, lineage, invocation);
      return;
    }
    if (
      hasLandingAdmission &&
      (outcome === "stale" ||
        (outcome !== true &&
          invocation.signIn !== null &&
          !invocation.signIn.isCurrent()))
    ) {
      invocation.owed = true;
      invocation.claimant?.();
      return;
    }
    settleResubmit(
      surfaceKey,
      lineage,
      invocation,
      outcome === "stale" ? "not-sent" : outcome,
    );
  };
  let outcome: StagedResubmit;
  try {
    const issueCurrent = resubmitIssueCurrent(
      invocation,
      hasLandingAdmission,
      retryAuthority,
    );
    outcome = submit(
      retryAuthority,
      () =>
        currentResubmit(surfaceKey, lineage, invocation) &&
        (!hasLandingAdmission || live.current.auth === invocation.auth) &&
        issueCurrent(),
      issueCurrent,
    );
  } catch (error) {
    retireResubmit(surfaceKey, lineage, invocation);
    detachClaimant();
    throw error;
  }
  if (outcome instanceof Promise) {
    void outcome.then(
      (accepted) => {
        if (accepted === "stale") settle("stale");
        else settle(accepted ? true : "not-sent");
      },
      () => {
        if (hasLandingAdmission)
          retireResubmit(surfaceKey, lineage, invocation);
        else settle("not-sent");
      },
    );
  } else {
    settle(outcome);
  }
  return detachClaimant;
}

/** The account scope a resubmit with no launch scope captures now. */
function pressedSendScope(auth: AuthService | null): StagedSendScope {
  return {
    auth,
    signIn: auth === null ? null : pressSignIn(auth),
    accountId: signedInUserId(),
    lifetime: captureStagedHandoffLifetime(),
    removal: auth?.captureLocalCredentialRemoval() ?? null,
  };
}

/** The issue authority captured as the resubmit is handed to submit. */
function resubmitIssueCurrent(
  invocation: ResubmitInvocation,
  hasLandingAdmission: boolean,
  retryAuthority: StagedRetryAuthority | null,
): () => boolean {
  const issueSignIn = invocation.signIn;
  const issueAccountId = invocation.accountId;
  const issueAuth = invocation.auth;
  const issueFact = issueAuth?.captureLocalCredentialRemoval() ?? null;
  return (): boolean =>
    (!hasLandingAdmission ||
      (issueAuth !== null &&
        signedInUserId() === issueAccountId &&
        (issueAccountId === null ||
          (issueFact !== null &&
            issueAuth.localCredentialIssueCurrent(issueFact))))) &&
    (!hasLandingAdmission ||
      (retryAuthority === null
        ? accountWriteLifetimeCurrent(invocation.lifetime)
        : retryAuthority.issueCurrent())) &&
    (issueSignIn === null || issueSignIn.isCurrent());
}

/**
 * Phase 2 of a staged sandbox: once the surface's placement resolves to the
 * new host, the surface's own `submit` runs again, so the create, the by-hash
 * upload and the backstop run on the new host's client as for any host; the
 * stage clears once that create goes out, and holds the handoff while its
 * images are prepared. `prepareHandoff` runs once before that resubmit (the
 * landing composer resets its workspace to the new host's empty one). A
 * refusal on the line holds the resubmit until its Retry clears it.
 *
 * Mounted by whatever outlives the sending surface: the composer itself, or
 * a tab-level owner where the surface is a popover. A handoff whose sending
 * draft is gone before it resubmits is dropped (`holdHandoffOwner`), as
 * `watchOwner` says.
 */
export function useStagedSandboxHandoff(input: {
  readonly surfaceKey: string | null;
  readonly resolvedHostId: string | null;
  readonly canSubmit: boolean;
  readonly submit: (
    retry: StagedRetryAuthority | null,
    current: () => boolean,
    issueCurrent: () => boolean,
  ) => StagedResubmit;
  /** Existing landing authentication projection, used only to wake its claim. */
  readonly admissionWake?: object | null;
  readonly admissionStatus?: string;
  readonly admissionAuth?: AuthService | null;
  /** Original user gesture that installed this transient landing launch. */
  readonly readLaunchScope?: (
    launch: StagedChatLaunch,
  ) => StagedSendScope | null;
  /** The owning landing composer refreshes its own captured model. */
  readonly retryHandoff?: () => Promise<void> | null;
  /** Identity of that model read, stable while its availability changes. */
  readonly retryReadIdentity?: string;
  readonly prepareHandoff: (hostId: string) => void | boolean;
  readonly ownerId: string | null;
  /** When the draft is gone once this unmounts; stable across renders. */
  readonly watchOwner: HandoffOwnerWatch;
}): void {
  const {
    surfaceKey,
    resolvedHostId,
    canSubmit,
    submit,
    admissionWake,
    admissionStatus,
    admissionAuth,
    readLaunchScope,
    retryHandoff,
    retryReadIdentity,
    prepareHandoff,
    ownerId,
    watchOwner,
  } = input;
  const stage = useStagedSandbox(surfaceKey ?? "");
  const auth = admissionAuth ?? null;
  const hasLandingAdmission = admissionStatus !== undefined;
  const live = useRef<HandoffLive>({ mounted: false, auth });
  useLayoutEffect(() => {
    live.current = { mounted: true, auth };
    return () => {
      live.current.mounted = false;
    };
  }, [auth, ownerId, resolvedHostId, retryReadIdentity, surfaceKey]);
  useEffect(() => {
    if (surfaceKey === null) return;
    return holdHandoffOwner(surfaceKey, ownerId, watchOwner);
  }, [ownerId, surfaceKey, watchOwner]);
  const handedOffRef = useRef<StagedSandboxLineage | null>(null);
  const [preparations, markPrepared] = useReducer(
    (count: number) => count + 1,
    0,
  );
  useEffect(() => {
    if (surfaceKey === null || !hasLandingAdmission) return;
    return attachHandoffOwnerClaimant(surfaceKey, ownerId, markPrepared);
  }, [hasLandingAdmission, ownerId, surfaceKey]);
  const handoff =
    stage !== null && stage.phase === "handoff" && stage.ownerId === ownerId
      ? stage
      : null;
  const preparedHostId = handoff?.createdHostId ?? null;
  const handoffHostId =
    handoff !== null && handoff.failure === null ? handoff.createdHostId : null;
  const lineage = handoff === null ? null : stagedSandboxLineage(handoff);
  useEffect(() => {
    if (surfaceKey === null || preparedHostId === null || lineage === null) {
      handedOffRef.current = null;
      return;
    }
    const current = readStagedSandbox(surfaceKey);
    if (current === null || stagedSandboxLineage(current) !== lineage) return;
    const pass: HandoffPass = {
      surfaceKey,
      lineage,
      ownerId,
      auth,
      live,
      hasLandingAdmission,
    };
    const gate = handoffGate(pass, {
      handoffReady: resolvedHostId === handoffHostId,
      retryReady: resolvedHostId === preparedHostId,
      handedOff: handoffHostId !== null,
      canSubmit,
      retryHandoff,
    });
    if (gate.kind === "stop") {
      if (gate.forget) handedOffRef.current = null;
      return gate.release;
    }
    if (preparingDraft(current)) {
      // A draft start only prepares the workspace. Send remains explicit.
      finishDraftPreparation(
        surfaceKey,
        current,
        prepareHandoff(preparedHostId),
      );
      return;
    }
    const retryAuthority = gate.retryAuthority;
    const launch = handoffLaunch(
      pass,
      current,
      retryAuthority,
      readLaunchScope,
    );
    if (launch.kind === "stop") return launch.release;
    if (lineage.preparation.preparedHostId !== preparedHostId) {
      const workspacePrepared = prepareHandoff(preparedHostId) === true;
      if (recordHandoffPreparation(pass, preparedHostId, workspacePrepared))
        markPrepared();
      return;
    }
    if (
      retryAuthority === null &&
      (handedOffRef.current === lineage || !canSubmit)
    )
      return;
    handedOffRef.current = lineage;
    return issueResubmit(pass, launch.scope, retryAuthority, submit);
  }, [
    auth,
    admissionWake,
    admissionStatus,
    canSubmit,
    handoffHostId,
    hasLandingAdmission,
    lineage,
    ownerId,
    preparedHostId,
    preparations,
    prepareHandoff,
    readLaunchScope,
    resolvedHostId,
    retryHandoff,
    retryReadIdentity,
    submit,
    surfaceKey,
  ]);
}

/** Keep a terminal button unavailable until its action exists; a click is a user invocation. */
export function terminalOpenButtonAction(
  openTerminal: ((provenance: NestedFocusProvenance) => void) | null,
): (() => void) | null {
  return openTerminal === null ? null : () => openTerminal("user");
}

/** Where the surface opens a terminal on the new host, in its epic. */
export interface StagedSandboxTerminal<Result> {
  readonly epicId: string;
  readonly open: (
    target: TerminalLaunchTarget,
    provenance: NestedFocusProvenance,
  ) => Result;
}

/**
 * The repairs the created host's row admits. Settings are applied on an awake
 * sandbox only: a repair sent to one that is resting or gone can only fail,
 * and its failure says nothing of the settings.
 */
function newHostRepairs(
  row: SandboxSummary | undefined,
  retrySupported: boolean,
  guestRepairSupported: boolean,
): {
  readonly awake: boolean;
  readonly retry: boolean;
  readonly setup: boolean;
} {
  const awake = row?.state === "awake";
  return {
    awake,
    retry: awake && retrySupported,
    setup: awake && guestRepairSupported && row.guestConfigured === false,
  };
}

/**
 * The line's actions on the created host: `Retry applying` repairs the
 * settings there, then the wait resumes on the new verdict; `Open terminal`
 * opens a folderless one there once the host can.
 */
export function useNewHostActions<Result>(
  surfaceKey: string | null,
  createdHostId: string | null,
  terminal: StagedSandboxTerminal<Result> | null,
  run: (fresh: boolean) => void,
): {
  readonly onRetryApplying: (() => void) | null;
  readonly onRepairSetup: (() => void) | null;
  readonly repairSetupPending: boolean;
  readonly applyingPending: boolean;
  readonly applyingError: boolean;
  readonly onOpenTerminal:
    | ((provenance: NestedFocusProvenance) => Result)
    | null;
} {
  const repair = useSandboxRepairGuestConfigurationOnHost(createdHostId ?? "");
  const operation = useSandboxSettingsOperation(createdHostId ?? "");
  const retrySupported = useSandboxRetryApplyingSupported(createdHostId ?? "");
  const guestRepairSupported = useSandboxGuestSetupRepairSupported(
    createdHostId ?? "",
  );
  const guestRepair = useSandboxRepairGuestSetupOnHost(createdHostId ?? "");
  const row = useSandboxList().data?.sandboxes.find(
    (sandbox) => sandbox.hostId === createdHostId,
  );
  const terminalTarget = useFolderlessTerminalTarget(
    terminal === null ? "" : terminal.epicId,
    terminal === null ? null : createdHostId,
  );
  const offered = newHostRepairs(row, retrySupported, guestRepairSupported);
  return {
    applyingPending: operation === "pending",
    applyingError: offered.awake && operation === "failed",
    onRepairSetup: offered.setup ? () => guestRepair.mutate({}) : null,
    repairSetupPending: guestRepair.isPending,
    onRetryApplying: offered.retry
      ? () => {
          if (
            surfaceKey === null ||
            createdHostId === null ||
            operation === "pending"
          )
            return;
          const origin = readStagedSandbox(surfaceKey);
          if (origin === null) return;
          repair.mutate(
            {},
            {
              // The wait resumes only for the stage the repair was for: another
              // pick made meanwhile is created by its own send, never by this.
              onSuccess: (outcome) => {
                if (!outcome.settingsApplied) return;
                const current = readStagedSandbox(surfaceKey);
                if (
                  current === null ||
                  current.clientRequestId !== origin.clientRequestId ||
                  current.createdHostId !== createdHostId
                ) {
                  return;
                }
                run(false);
              },
            },
          );
        }
      : null,
    onOpenTerminal:
      terminal === null || terminalTarget === null
        ? null
        : (provenance) => {
            const opened = terminal.open(terminalTarget, provenance);
            if (
              opened !== false &&
              surfaceKey !== null &&
              createdHostId !== null
            ) {
              markStagedSandboxInUse(surfaceKey, createdHostId);
            }
            return opened;
          },
  };
}
