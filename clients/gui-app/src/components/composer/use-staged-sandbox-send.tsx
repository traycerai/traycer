import { unprovedVerb } from "@/lib/sandboxes/sandbox-row-lines";
import {
  isSandboxAtRest,
  wakeVerbFor,
  type SandboxWakeVerb,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { stageTakingTerminal } from "@/lib/sandboxes/staged-terminal-target";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import { StagedStopFailure } from "@/components/composer/staged-sandbox-stop-failure";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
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
  stagePrice,
  stageProviderForShape,
  stageSmallestShape,
  type StagePrice,
} from "@/lib/sandboxes/sandbox-stage-model";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useSandboxOperation,
  type SandboxRowOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { sandboxShapeLabel } from "@/lib/sandboxes/sandbox-strings";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { desktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import {
  notifySandboxDraftSaveFailed,
  saveSandboxDraft,
} from "@/lib/sandboxes/pending-stage-storage";
import {
  runStagedSandbox,
  stagedWakeRefusalMessage,
  type StagedRunRequest,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useLandingDraftStore,
  withLandingDraftWrite,
} from "@/stores/home/landing-draft-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import {
  stagedSandboxPinSurfaceKey,
  landingDraftIdOfOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  handoffOwnerLive,
  holdHandoffOwner,
  markStagedSandboxInUse,
  savedComposerCreate,
  openPressReady,
  selectedTerminalStage,
  sameSavedPick,
  stagedSandboxMoveInFlight,
  readStagedSandbox,
  stagedCreateNeedsFreshKey,
  takeComposerStage,
  stagedSandboxRested,
  useStagedSandbox,
  useStagedSandboxStore,
  type HandoffOwnerWatch,
  type StagedSandbox,
  type StagedSandboxTarget,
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
  /**
   * Called first by a terminal's start. `true` when the stage took it (phase
   * 1 started, or is already running): the surface starts nothing. `false`
   * when nothing is staged, or the stage is in its handoff and the surface's
   * own start should run. A plain terminal passes `null`. A Start Page send
   * without a host for its task passes the captured chat launch.
   */
  readonly intercept: (chatLaunch: StagedChatLaunch | null) => boolean;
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
              const requestSettings = async () => {
                const client = resolveNamedHostClient(binding, hostId);
                if (client === null) throw new Error("Host unavailable");
                return client.request("environment.status", {});
              };
              return queryClient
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
            },
            wake: (
              hostId: string,
              gesture: SandboxVerbGesture,
              signal: AbortSignal,
            ) =>
              startSandboxWake(
                { client: queryClient, signal: signal },
                binding,
                hostId,
                gesture,
              ),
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
  | { readonly kind: "refused" }
  /** The draft transfer already owns this stage. */
  | { readonly kind: "moving" }
  /** The stage took it: the terminal opens on the handoff. */
  | { readonly kind: "taken" }
  /** The stage's sandbox is awake already: open the terminal there now. */
  | { readonly kind: "awake"; readonly hostId: string }
  /** The stage cannot take it: the caller opens its terminal as it would. */
  | { readonly kind: "not-taken" };

/** The composer's own Open always protects its draft. */
export function startStagedTerminal(
  surfaceKey: string,
  start: (fresh: boolean) => void,
): StagedTerminalAsk {
  return startSelectedTerminal(surfaceKey, "composer", start);
}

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
function startSelectedTerminal(
  surfaceKey: string,
  from: "settings" | "composer",
  start: (fresh: boolean) => void,
): StagedTerminalAsk {
  const shown = stageTakingTerminal(selectedTerminalStage(surfaceKey));
  if (shown === null) return { kind: "not-taken" };
  if (!openPressReady(shown.target)) return { kind: "refused" };
  const current = stageTakingTerminal(selectedTerminalStage(surfaceKey));
  if (current === null) return { kind: "not-taken" };
  if (current.failure?.kind === "settings" && current.createdHostId !== null) {
    if (current.openTerminal)
      useStagedSandboxStore
        .getState()
        .report(surfaceKey, { openTerminal: false });
    return { kind: "awake", hostId: current.createdHostId };
  }
  const fresh = stagedCreateNeedsFreshKey(current);
  if (!takeSelectedTerminal(surfaceKey, current, fresh, from))
    return { kind: "refused" };
  if (current.phase === "staged" || current.failure !== null) start(fresh);
  return { kind: "taken" };
}

function takeSelectedTerminal(
  surfaceKey: string,
  current: StagedSandbox,
  fresh: boolean,
  from: "settings" | "composer",
): boolean {
  // Settings' Open a tab can already have selected this resting sandbox.
  if (
    from === "settings" &&
    current.target.kind === "existing" &&
    current.ownerId === null &&
    !current.sendTaken
  )
    return takeComposerStage(surfaceKey, current, fresh, "settings-open");
  const draftId =
    current.ownerId ??
    landingDraftIdOfOwnSurfaceKey(surfaceKey) ??
    useLandingDraftStore.getState().activeDraftId;
  return (
    saveLandingComposerDraft(draftId) &&
    takeComposerStage(surfaceKey, current, fresh, {
      openTerminal: true,
      ownerId:
        current.ownerId ?? (current.target.kind === "new" ? draftId : null),
    })
  );
}

function saveLandingComposerDraft(draftId: string | null): boolean {
  if (draftId === null || desktopUndeliveredSends()) return true;
  try {
    return withLandingDraftWrite(draftId, () => {
      draftRuntimeRegistry.flush(draftId);
      const state = useLandingDraftStore.getState();
      return (
        !state.drafts.some((row) => row.id === draftId) ||
        saveSandboxDraft(
          state,
          useLandingDraftStore.persist,
          { landingDraftId: draftId },
          "press",
        )
      );
    });
  } catch {
    notifySandboxDraftSaveFailed();
    return false;
  }
}

/** Settings can join a live pick, resume a saved Open or pick another row. */
export function startPickedTerminal(
  surfaceKey: string,
  target: StagedSandboxTarget | "selected",
  start: (fresh: boolean) => void,
): StagedTerminalAsk {
  if (target === "selected")
    return startSelectedTerminal(surfaceKey, "settings", start);
  if (!openPressReady(target)) return { kind: "refused" };
  const saved =
    readStagedSandbox(surfaceKey) === null
      ? savedComposerCreate(surfaceKey, null)
      : null;
  const resume =
    saved?.openTerminal === true && sameSavedPick(saved.target, target);
  if (
    !takeComposerStage(
      surfaceKey,
      resume ? saved : target,
      !resume,
      "settings-open",
    )
  )
    return { kind: "refused" };
  start(!resume);
  return { kind: "taken" };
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
  const ask = startStagedTerminal(surfaceKey, (fresh) =>
    runner(surfaceKey, fresh, {
      taskId: null,
      resume: false,
      press: true,
    }),
  );
  if (ask.kind === "awake") {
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
  readonly terminal: StagedSandboxTerminal | null;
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
        press: true,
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
      if (current === null) return;
      const ownerLive = handoffOwnerLive(surfaceKey, current.ownerId);
      const nextOwner = ownerLive ? current.ownerId : ownerId;
      if (taskId === null && !saveLandingComposerDraft(nextOwner)) return;
      if (
        !takeComposerStage(
          surfaceKey,
          current,
          fresh,
          ownerLive
            ? {}
            : {
                ownerId,
                sendTaken:
                  (current.sendTaken &&
                    (current.chatLaunch ?? null) === null) ||
                  (claimsSend && !current.openTerminal),
              },
        )
      )
        return;
      run(fresh);
    },
    [claimsSend, ownerId, run, surfaceKey, taskId],
  );
  // The draft's resubmit on the ready sandbox, again. A draft that is gone
  // leaves nothing to send but where this composer holds it.
  const onSendAgain = useCallback((): void => {
    if (surfaceKey === null) return;
    const current = readStagedSandbox(surfaceKey);
    if (current === null) return;
    if (handoffOwnerLive(surfaceKey, current.ownerId)) {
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
  }, [claimsSend, ownerId, retryHandoff, surfaceKey]);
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
        // person's own, on the host the surface is already pinned to.
        if (current.failure !== null) {
          useStagedSandboxStore.getState().clear(surfaceKey);
        }
        return false;
      }
      // A first action that stopped short leaves a stage like any other: the
      // send runs it again. The action it hands off is the owner's alone; one
      // in flight takes any other send and records nothing, and the chip says
      // it is busy. A boot with no send (a terminal ask started it, or the
      // draft that sent is gone) is handed off with this one.
      const start = current.phase === "staged" || current.failure !== null;
      if (!start && current.sendTaken) return true;
      if (taskId === null && !saveLandingComposerDraft(ownerId)) return true;
      const fresh = stagedCreateNeedsFreshKey(current);
      if (
        takeComposerStage(surfaceKey, current, fresh, {
          ownerId,
          chatLaunch,
          sendTaken: true,
        }) &&
        start
      )
        run(fresh);
      return true;
    },
    [ownerId, run, surfaceKey, taskId],
  );

  const facts = useSetupLineFacts(stage);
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
      if (
        readStagedSandbox(surfaceKey)?.clientRequestId === stage.clientRequestId
      )
        useStagedSandboxStore.getState().clear(surfaceKey);
    };
    if (stage.createdSandboxId === null) clearCurrentStage();
    else verb.mutate("stop", { onSuccess: clearCurrentStage });
  }, [stage, surfaceKey, verb]);

  const line =
    surfaceKey === null || stage === null || facts === null ? null : (
      <StagedStopFailure stage={stage} onRetry={stop}>
        <SandboxSetupLine
          stage={stage}
          name={stage.target.name}
          facts={facts}
          actions={{
            onKeepWaiting: () => runFromLine(false),
            onCancel: () => useStagedSandboxStore.getState().cancel(surfaceKey),
            onChooseAnotherHost: () => {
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
      </StagedStopFailure>
    );

  return { intercept, line };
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
  return (
    row?.state === "awake" && !waking && unprovedVerb(operation) !== "stop"
  );
}

/**
 * The facts the setup line reads beyond its stage: the cost line, and for the
 * shape refusal the region, the shape and whether a smaller one is affordable.
 * `null` while there is no stage.
 */
export function useSetupLineFacts(
  stage: StagedSandbox | null,
): SandboxSetupLineFacts | null {
  const user = useAuthUser().data ?? null;
  const teamBalanceMc = useTeamBundleBalances();
  const catalogue = useSandboxCatalogue(stage !== null).data ?? null;
  const readinessLine = useSandboxGetStagedReadinessLine(stage);
  const sandboxList = useSandboxList();
  const sandboxes = sandboxList.data?.sandboxes;
  // Whether the stage's sandbox is awake: `null` until the list has its row.
  const stageSandboxId =
    stage?.createdSandboxId ??
    (stage?.target.kind === "existing" ? stage.target.sandboxId : null);
  const stageRow =
    stageSandboxId === null
      ? undefined
      : sandboxes?.find((candidate) => candidate.id === stageSandboxId);
  const sandboxAwake =
    stageRow === undefined ? null : stageRow.state === "awake";
  const sandboxResting = isSandboxAtRest(stageRow?.state ?? null);
  const sandboxWakeVerb = liveWakeVerb(stageRow);
  const sandboxWakeRefusalMessage = stagedWakeRefusalMessage(stage, stageRow);
  const operation = useSandboxOperation(stageRow ?? stageSandboxId ?? "");
  const sandboxStoppable = stopOffered(
    stage,
    stageRow,
    sandboxList.dataUpdatedAt,
    operation,
  );
  // A resting sandbox of the person's costs what its row says.
  const existingPrice = useMemo<StagePrice | null>(() => {
    if (stage === null || stage.target.kind !== "existing") return null;
    const sandboxId = stage.target.sandboxId;
    const row = sandboxes?.find((candidate) => candidate.id === sandboxId);
    return row === undefined || row.priceMcPerHour === null
      ? null
      : {
          awakeMcPerHour: row.priceMcPerHour.awakeMc,
          suspendedMcPerHour: row.priceMcPerHour.suspendedMc,
          stoppedMcPerHour: row.priceMcPerHour.stoppedMc,
          exact: true,
          offer: row.priceMcPerHour.offer ?? null,
        };
  }, [sandboxes, stage]);
  return useMemo(() => {
    if (stage === null) return null;
    if (stage.target.kind === "existing" || catalogue === null) {
      return {
        costLine: priceClause({
          configuration: stage.target.configuration,
          price: existingPrice,
          needsCredits: false,
          billingStarted: false,
          audience: "private",
          reachHost: null,
          unmovedComputer: null,
        }).text,
        regionLabel: "",
        shapeLabel: "",
        smallerShapeAffordable: false,
        sandboxAwake,
        sandboxStoppable,
        sandboxResting,
        sandboxWakeRefusalMessage,
        sandboxWakeVerb,
      };
    }
    const { shape, configuration } = stage.target;
    const price = stagePrice(catalogue, shape);
    const smallest = stageSmallestShape(catalogue, shape);
    const region =
      stageProviderForShape(catalogue, shape)?.regions.find(
        (candidate) => candidate.id === shape.region,
      ) ?? null;
    return {
      costLine: priceClause({
        configuration,
        price,
        needsCredits: false,
        billingStarted: false,
        audience: "private",
        reachHost: null,
        unmovedComputer: null,
      }).text,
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
      sandboxStoppable,
      sandboxResting,
      sandboxWakeRefusalMessage,
      sandboxWakeVerb,
    };
  }, [
    catalogue,
    readinessLine,
    existingPrice,
    sandboxAwake,
    sandboxResting,
    sandboxStoppable,
    sandboxWakeRefusalMessage,
    sandboxWakeVerb,
    stage,
    teamBalanceMc,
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
export type StagedResubmit = boolean | "not-sent" | Promise<boolean>;

/**
 * The handoff each surface's resubmit is still being prepared for, so the
 * sending draft's composer mounted again meanwhile (a draft switch and back)
 * waits for it rather than sending it a second time.
 */
const resubmitsInFlight = new Map<string, string>();

function handoffIdentity(stage: StagedSandbox): string {
  return [stage.clientRequestId, stage.createdHostId, stage.ownerId].join(
    "\u0000",
  );
}

/**
 * A prepared resubmit's answer, for the handoff it was made for only: one
 * cleared or replaced meanwhile is not this send's. Sent, the stage ends;
 * stopped short, the line says so and Retry makes it again.
 */
function settleResubmit(
  surfaceKey: string,
  handedOff: string,
  accepted: boolean,
): void {
  if (resubmitsInFlight.get(surfaceKey) === handedOff) {
    resubmitsInFlight.delete(surfaceKey);
  }
  const current = readStagedSandbox(surfaceKey);
  if (
    current === null ||
    current.phase !== "handoff" ||
    handoffIdentity(current) !== handedOff
  ) {
    return;
  }
  if (accepted) {
    useStagedSandboxStore.getState().clear(surfaceKey);
    return;
  }
  useStagedSandboxStore
    .getState()
    .report(surfaceKey, { failure: { kind: "not-sent" } });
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
  readonly submit: () => StagedResubmit;
  readonly prepareHandoff: (hostId: string) => void;
  readonly ownerId: string | null;
  /** When the draft is gone once this unmounts; stable across renders. */
  readonly watchOwner: HandoffOwnerWatch;
}): void {
  const {
    surfaceKey,
    resolvedHostId,
    canSubmit,
    submit,
    prepareHandoff,
    ownerId,
    watchOwner,
  } = input;
  const stage = useStagedSandbox(surfaceKey ?? "");
  useEffect(() => {
    if (surfaceKey === null) return;
    return holdHandoffOwner(surfaceKey, ownerId, watchOwner);
  }, [ownerId, surfaceKey, watchOwner]);
  // Once per handoff.
  const handedOffRef = useRef<string | null>(null);
  const preparedRef = useRef<string | null>(null);
  // Counts preparations, so the effect runs again on the render that holds
  // the prepared draft (a timestamp can repeat within a millisecond).
  const [preparations, markPrepared] = useReducer(
    (count: number) => count + 1,
    0,
  );
  const handoff =
    stage !== null && stage.phase === "handoff" && stage.ownerId === ownerId
      ? stage
      : null;
  const preparedHostId = handoff?.createdHostId ?? null;
  const handoffHostId =
    handoff !== null && handoff.failure === null ? handoff.createdHostId : null;
  const handoffId = handoff === null ? null : handoffIdentity(handoff);
  useEffect(() => {
    if (surfaceKey === null || preparedHostId === null || handoffId === null) {
      // No handoff now: a later one to the same host runs again.
      preparedRef.current = null;
      handedOffRef.current = null;
      return;
    }
    if (handoffHostId === null) {
      // Refused: Retry clears the refusal and the resubmit runs again.
      handedOffRef.current = null;
      return;
    }
    if (resolvedHostId !== handoffHostId) return;
    const key = `${surfaceKey}\u0000${handoffHostId}`;
    if (preparedRef.current !== key) {
      preparedRef.current = key;
      prepareHandoff(handoffHostId);
      // A render with the prepared draft, whatever `prepareHandoff` changed,
      // so the resubmit below reads it.
      markPrepared();
      return;
    }
    if (handedOffRef.current === key || !canSubmit) return;
    if (resubmitsInFlight.get(surfaceKey) === handoffId) return;
    handedOffRef.current = key;
    const outcome = submit();
    if (outcome === true) {
      useStagedSandboxStore.getState().clear(surfaceKey);
      return;
    }
    if (outcome === "not-sent") {
      settleResubmit(surfaceKey, handoffId, false);
      return;
    }
    if (outcome === false) {
      // Refused on the new host (no agent it can run): the sandbox stays
      // awake, the draft stays, and the line says why with what to do next.
      useStagedSandboxStore
        .getState()
        .report(surfaceKey, { failure: { kind: "no-provider" } });
      return;
    }
    resubmitsInFlight.set(surfaceKey, handoffId);
    void outcome
      .catch(() => false)
      .then((accepted) => {
        settleResubmit(surfaceKey, handoffId, accepted);
      });
  }, [
    canSubmit,
    handoffHostId,
    handoffId,
    preparedHostId,
    preparations,
    prepareHandoff,
    resolvedHostId,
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
export interface StagedSandboxTerminal {
  readonly epicId: string;
  readonly open: (
    target: TerminalLaunchTarget,
    provenance: NestedFocusProvenance,
  ) => void;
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
export function useNewHostActions(
  surfaceKey: string | null,
  createdHostId: string | null,
  terminal: StagedSandboxTerminal | null,
  run: (fresh: boolean) => void,
): {
  readonly onRetryApplying: (() => void) | null;
  readonly onRepairSetup: (() => void) | null;
  readonly repairSetupPending: boolean;
  readonly applyingPending: boolean;
  readonly applyingError: boolean;
  readonly onOpenTerminal: ((provenance: NestedFocusProvenance) => void) | null;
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
            if (surfaceKey !== null && createdHostId !== null) {
              markStagedSandboxInUse(surfaceKey, createdHostId);
            }
            terminal.open(terminalTarget, provenance);
          },
  };
}

/** The verb a wake of this row sends, or the one its move is under. */
function liveWakeVerb(row: SandboxSummary | undefined): SandboxWakeVerb | null {
  const state = row?.state ?? null;
  if (state === "resuming") return "resume";
  if (state === "starting") return "start";
  return wakeVerbFor(state);
}
