import type {
  SnapshotFetchError,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { DisplayedMove } from "@/stores/settings/move-activity";
import {
  useTaskComputerMove,
  useTaskMoveStatus,
  useTaskOutcome,
  TaskCanvasBlocked,
  useChatComputerMove,
} from "@/hooks/epic/use-task-computer-move";
import { useActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import {
  useExistingChatSessionHandle,
  useTileSessionAddress,
} from "@/lib/registries/chat-session-registry";
import { useFirstLanding } from "./first-landing-state";
import { FirstLandingWait } from "./first-landing";
import { FirstChatScope, TaskWait } from "./first-chat-wait";
import { FirstCanvasFallback } from "./first-canvas-fallback";
/**
 * Canvas-only since the sidebar hoist: the left sidebar is ONE app-level
 * instance mounted by the `/epics` layout route (`epic-sidebar-column.tsx`),
 * not part of each keep-alive pane. This shell renders the tile canvas for its
 * pane, so sidebar collapse/resize can never remount canvas content. The
 * canvas starts at the top of its column: how the task is syncing, and the
 * task's Usage and cleanup, are in the task panel's More menu.
 */
import { DashboardDraftedRequests } from "@/components/factory-dashboard/changes/dashboard-drafted-requests";
import { EpicUsageRequestDialog } from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { useCloseRealTabsWhenNotEditable } from "@/hooks/browser/use-close-real-tabs-when-not-editable";
import { useReopenReleasedDrafts } from "@/components/epic-canvas/hooks/use-reopen-released-drafts";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import {
  mayActivateTilePane,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import {
  use,
  useRef,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { isWebApp } from "@/lib/mobile-app";
import { OnActiveEpicSurface } from "@/components/epic-tabs/epic-surface-route";
import {
  EpicSurfaceArrivingContext,
  useEpicSurfaceActive,
} from "@/components/epic-tabs/epic-surface-route-context";
import { displayTaskStore } from "@/lib/perf/open-timing";
import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";
import { ChatStreamPrewarm } from "@/components/epic-canvas/chat-stream-prewarm";
import { WorkspaceFileIconSpriteSheet } from "@/components/epic-canvas/workspace-file/workspace-file-icons";
import { EpicConnectionToasts } from "@/components/epic-canvas/panels/epic-connection-toasts";
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";

import { EpicResourcesFallbackMount } from "@/providers/resources-stream-mount";
import { ChatGreetingWatcher } from "@/components/task-bots/chat-greeting-watcher";
import { WhatsNewBotWatcher } from "@/components/whats-new/whats-new-bot-watcher";
import { ChatMigrationRow } from "@/components/epic-canvas/chat-migration-row";
import { ChatMigrationProgressWindow } from "@/components/epic-canvas/chat-migration-progress-window";
import { CanvasColumn } from "@/components/epic-canvas/canvas-column";
import {
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
  type EpicSessionUnserved,
} from "@/lib/registries/epic-session-registry";
import { Button } from "@/components/ui/button";
import { TaskMoveHiddenBar } from "@/components/task-move/task-move-moving";
import { TaskMoveSetupStrip } from "@/components/task-move/task-move-setup-strip";
import {
  POOL_HOST_ID,
  POOL_HOST_LABEL,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { HostUpdateAction } from "@/components/settings/host-scope/host-update-required-action";
import {
  ClientUpdateAction,
  ClientUpdateRequiredAction,
} from "@/components/host/client-update-required-action";
import {
  createEditorFocusScope,
  type EditorFocusScope,
} from "./renderers/editor-focus-handover";
import { EditorFocusScopeContext } from "./renderers/editor-focus-scope-context";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import {
  CLIENT_UPDATE_SKEW_COPY,
  HOST_UPDATE_SKEW_COPY,
} from "@/lib/host/version-skew-copy";
import { useIsDoorCoverDrawn } from "@/stores/host/drawn-door-cover-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  selectShowsInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useTabOpeningSendIds } from "@/components/epic-canvas/hooks/use-tab-openings";

interface EpicShellProps {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * Mounted by `/task/$epicId/$tabId`. A full permission revoke or remote delete
 * is handled app-level by `EpicAccessCoordinator`, which force-closes the tab
 * (and redirects an active tab to the epic list) - so this shell no longer
 * renders an in-place access-lost banner.
 */
export function EpicShell(props: EpicShellProps) {
  const { epicId, tabId } = props;
  const sessionReady = useMaybeOpenEpicHandle() !== null;
  const presentation = use(EpicSessionPresentationContext);
  const move = useTaskMoveStatus();
  const { refused, retired, failure, successor, readOnly, blockAll } =
    useMovedTaskResult(move, presentation);
  // A restart can take the entire canvas out through the session gate.
  const press = useSavedTabPress(tabId);
  const [editorFocusScope] = useState(createEditorFocusScope);
  useEffect(() => editorFocusScope.clear, [editorFocusScope]);
  const snapshotLoaded = useMaybeEpicStore(
    (state) => state.snapshotLoaded,
    false,
  );
  const snapshotFailed = useMaybeEpicStore(
    (state) => state.snapshotFetchError !== null,
    false,
  );
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const hasActiveHandoff = useInitialChatHandoffStore((state) =>
    selectShowsInitialChatHandoff(state, epicId, userId),
  );
  const firstChatId = useNewTaskHandoff(epicId)?.chatId ?? null;
  const holdsOpening = useTabOpeningSendIds(tabId).length > 0;
  // A restored layout may also contain other tiles. Those readers need their session.
  const openingFirstChat = useEpicCanvasStore((state) => {
    if (sessionReady || (firstChatId === null && !holdsOpening)) return false;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined || canvas.root === null) return true;
    const root = canvas.root;
    if (
      root.kind !== "pane" ||
      root.tabInstanceIds.length !== 1 ||
      root.activeTabId === null
    )
      return false;
    const tile = canvas.tilesByInstanceId[root.activeTabId];
    if (tile?.type === "chat-opening") return holdsOpening;
    return tile?.type === "chat" && tile.id === firstChatId;
  });
  const openingHostId = useOpeningLocalHost(sessionReady, presentation);
  const prewarms = !snapshotFailed && failure === null && !hasActiveHandoff;
  const mayWaitForSavedChat =
    move === null &&
    prewarms &&
    successor === null &&
    firstChatId === null &&
    !holdsOpening;

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-testid="epic-shell"
      {...press}
      data-epic-shell-root="true"
      data-epic-id={epicId}
      data-session-ready={sessionReady ? "true" : "false"}
    >
      <FirstChatScope
        epicId={epicId}
        tabId={tabId}
        enabled={mayWaitForSavedChat}
      >
        <WorkspaceFileIconSpriteSheet />
        {prewarms ? (
          <EpicShellPrewarm
            epicId={epicId}
            tabId={tabId}
            sessionReady={sessionReady}
            snapshotLoaded={snapshotLoaded}
            openingHostId={openingHostId}
          />
        ) : null}
        {/* A first open or a move can keep trying past its deadline. Keep the
          editor reachable beside the delay and recovery actions. A failure
          overlays the mounted body so Retry preserves every tile's draft,
          editor state and scroll position. The full-bleed fallback handles
          an ordinary open that has no session body to preserve. */}
        {sessionReady || (openingFirstChat && failure === null) ? (
          <>
            <EpicShellSessionBody
              refused={refused}
              retired={retired}
              editorFocusScope={editorFocusScope}
              epicId={epicId}
              tabId={tabId}
              readOnly={readOnly}
              blockAll={blockAll}
              sessionReady={sessionReady}
            />
            <EpicRepointOverlays successor={successor} failure={failure} />
          </>
        ) : (
          <EpicShellFallback
            tabId={tabId}
            awaitingServer={
              presentation?.kind === "establishing" &&
              presentation.targetHostId === null
            }
            failure={failure}
            successor={successor}
          />
        )}
        <DisplayedTaskStore tabId={tabId} />
      </FirstChatScope>
    </div>
  );
}

/** Names this task's store as the one on display while its surface is active. */
function DisplayedTaskStore(props: { readonly tabId: string }): null {
  const { tabId } = props;
  const active = useEpicSurfaceActive();
  const handle = useMaybeOpenEpicHandle();
  useLayoutEffect(() => {
    if (active && handle !== null) return displayTaskStore(tabId, handle.store);
  }, [active, handle, tabId]);
  return null;
}

/** A focused task may receive its snapshot before its route commits. Start
 * its local chat while the address is arriving or the prewarm window closes. */
function EpicShellPrewarm(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionReady: boolean;
  readonly snapshotLoaded: boolean;
  readonly openingHostId: string | null;
}) {
  const { sessionReady, openingHostId } = props;
  const active = useEpicSurfaceActive();
  const arriving = use(EpicSurfaceArrivingContext);
  if (!sessionReady && !((active || arriving) && openingHostId !== null))
    return null;
  return (
    <ChatStreamPrewarm
      epicId={props.epicId}
      tabId={props.tabId}
      snapshotLoaded={props.snapshotLoaded}
      openingHostId={openingHostId}
    />
  );
}

function useOpeningLocalHost(
  sessionReady: boolean,
  presentation: EpicSessionPresentation | null,
) {
  const desktopOwnershipClaimed =
    presentation?.desktopOwnershipClaimed === true;
  const targetHostId = presentation?.targetHostId ?? null;
  const openingHost = useHostDirectoryEntry(
    !sessionReady && desktopOwnershipClaimed ? targetHostId : null,
  );
  return openingHost?.kind === "local" ? targetHostId : null;
}

interface MovedTask {
  readonly handle: OpenEpicStoreHandle | null;
  readonly userId: string | undefined;
  readonly attempt: string;
  readonly previous: SnapshotFetchError | null;
  readonly previousPresentation: EpicSessionPresentation | null;
  readonly committed: boolean;
}

function useMovedTaskResult(
  move: DisplayedMove | null,
  presentation: EpicSessionPresentation | null,
) {
  const handle = useMaybeOpenEpicHandle();
  const userId = useAuthStore((state) => state.contextMetadata?.userId);
  const error = useMaybeEpicStore((state) => state.snapshotFetchError, null);
  const outcome = useTaskOutcome();

  const [last, setLast] = useState<MovedTask | null>(null);
  const current =
    last?.handle === handle && last.userId === userId ? last : null;
  let result = current;
  if (!move) {
    if (
      !current?.committed ||
      (outcome?.answer === "ready" &&
        current.previousPresentation !== presentation)
    )
      result = null;
  } else if (current?.attempt !== move.attemptId) {
    result = {
      handle,
      userId,
      attempt: move.attemptId,
      previous: error,
      previousPresentation: presentation,
      committed: move.committed,
    };
  } else if (move.committed && !current.committed) {
    result = { ...current, committed: true };
  }
  if (result !== last) setLast(result);
  return epicShellPresentation(
    presentation,
    move,
    result,
    outcome?.answer === "refused",
  );
}

// The old handoff can still say ready or carry a refusal from before the
// move. Retry belongs to the current session and the computer that moved.
function unansweredTask(
  move: DisplayedMove,
  presentation: EpicSessionPresentation | null,
): Extract<EpicSessionPresentation, { kind: "failed" }> | null {
  if (!move.silent || !presentation) return null;
  return {
    kind: "failed",
    targetHostId: move.hostId,
    originalHostId: null,
    retry: presentation.retry,
    openOnOriginalHost: presentation.openOnOriginalHost,
  };
}

function epicShellPresentation(
  presentation: EpicSessionPresentation | null,
  move: DisplayedMove | null,
  result: MovedTask | null,
  refused: boolean,
) {
  const retired = result?.committed ? result.previous : null;
  const obsolete = presentation === result?.previousPresentation;
  if (move)
    return {
      refused,
      retired,
      failure: unansweredTask(move, presentation),
      successor: null,
      readOnly: true,
      blockAll: true,
    };
  const failed =
    !refused && !obsolete && presentation?.kind === "failed"
      ? presentation
      : null;
  const waitsForSuccessor = failed?.successorPending === true;
  return {
    refused,
    retired,
    failure: waitsForSuccessor ? null : failed,
    blockAll: failed !== null && !waitsForSuccessor,
    successor: waitsForSuccessor ? failed : null,
    readOnly: failed !== null || presentation?.kind === "establishing",
  };
}

function EpicRepointOverlays(props: {
  readonly successor: Extract<
    EpicSessionPresentation,
    { kind: "failed" }
  > | null;
  readonly failure: Extract<EpicSessionPresentation, { kind: "failed" }> | null;
}) {
  const { failure, successor } = props;
  if (failure !== null) {
    return (
      /*
       * ⚠ `z-50` is a MEASURED floor, not a default. The canvas subtree
       * carries positioned elements up to `z-40` and `tile-canvas.tsx`
       * establishes no `isolate` boundary between them and this shell,
       * so they share a stacking context with this overlay and anything
       * at or below `z-40` would otherwise paint OVER the failure card.
       *
       * No test on this branch can see that: jsdom has no layout or
       * paint engine, so a card rendered completely behind a tile
       * satisfies every assertion in the suite below. Recorded here
       * because the arms are green either way, and raise this if the
       * canvas ever grows a higher layer.
       */
      <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/70 p-6">
        <EpicRepointFailureCard presentation={failure} />
      </div>
    );
  }
  return successor === null ? null : (
    <EpicStillConnecting presentation={successor} />
  );
}

function ComputerMoveLine({
  tabId,
  epicId,
}: {
  readonly tabId: string;
  readonly epicId: string;
}) {
  const move = useTaskComputerMove();
  const tile = useActiveTileRef(tabId);
  const chat = tile?.type === "chat" ? tile : null;
  const selected = useTileSessionAddress(chat?.instanceId ?? "");
  const session = useExistingChatSessionHandle(
    epicId,
    selected ?? chat?.id ?? "",
    chat?.hostId ?? null,
  );
  const chatMove = useChatComputerMove(chat?.hostId ?? null, session);
  const shown = move ?? chatMove;
  if (!shown || shown.silent) return null;
  const label = shown.destinationLabel;
  return (
    <div role="status" className="px-3 py-1.5 text-ui-sm text-muted-foreground">
      {label ? `Moving to ${label}…` : "Moving…"}
    </div>
  );
}

function EpicShellSessionBody(
  props: EpicShellProps & {
    readonly readOnly: boolean;
    readonly blockAll: boolean;
    readonly sessionReady: boolean;
    readonly editorFocusScope: EditorFocusScope;
    readonly refused: boolean;
    readonly retired: SnapshotFetchError | null;
  },
) {
  const snapshotLoaded = useEpicSnapshotLoaded();
  const error = useEpicSnapshotFetchError();
  const snapshotFetchError = error === props.retired ? null : error;
  const snapshotContextValue = useMemo(
    () => ({ snapshotLoaded, snapshotFetchError }),
    [snapshotLoaded, snapshotFetchError],
  );

  return (
    <SnapshotLoadingProvider value={snapshotContextValue}>
      {props.sessionReady ? <EpicShellServices {...props} /> : null}
      <CanvasColumn
        top={
          props.sessionReady ? (
            <>
              {props.refused ? null : (
                <ComputerMoveLine epicId={props.epicId} tabId={props.tabId} />
              )}
              <TaskMoveHiddenBar epicId={props.epicId} />
              <TaskMoveSetupStrip epicId={props.epicId} />
              <ChatMigrationRow />
            </>
          ) : null
        }
        canvas={
          <div
            // `h-full min-h-0` is load-bearing, not decoration: `TileCanvas`
            // sizes itself with `h-full`, so every element between it and
            // `CanvasColumn`'s `min-h-0 flex-1` slot must carry a definite
            // height forward. A wrapper left at `height: auto` gives that
            // percentage nothing to resolve against, and the canvas collapses
            // to its tab strip (~36px) with the tile body at 0.
            className="h-full min-h-0"
            data-epic-repoint-read-only={props.readOnly ? "true" : "false"}
            inert={props.blockAll}
          >
            <EditorFocusScopeContext.Provider value={props.editorFocusScope}>
              {props.refused ? (
                <div
                  role="status"
                  className="flex h-full items-center justify-center text-ui-sm text-muted-foreground"
                >
                  You no longer have access to this task.
                </div>
              ) : (
                <TaskCanvasBlocked value={props.blockAll}>
                  <TileCanvas epicId={props.epicId} tabId={props.tabId} />
                </TaskCanvasBlocked>
              )}
            </EditorFocusScopeContext.Provider>
          </div>
        }
      />
    </SnapshotLoadingProvider>
  );
}

/** Its own component, so that only the website subscribes to what it reads. */
function ReopenReleasedDrafts(props: EpicShellProps) {
  const active = useEpicSurfaceActive();
  useReopenReleasedDrafts({ ...props, active });
  return null;
}

function EpicShellServices(props: EpicShellProps) {
  useCloseRealTabsWhenNotEditable(props.epicId);
  return (
    <>
      {isWebApp() ? <ReopenReleasedDrafts {...props} /> : null}
      <OnActiveEpicSurface>
        <EpicConnectionToasts epicId={props.epicId} />
        <ChatMigrationProgressWindow />
        {/* The task's one Usage dialog for a sandbox's request. The task's
            own Usage opens from its menu. */}
        <EpicUsageRequestDialog epicId={props.epicId} viewTabId={props.tabId} />
      </OnActiveEpicSurface>
      <DashboardDraftedRequests epicId={props.epicId} />
      {/* This epic's resource chips lease its stream themselves, so the pane
          opens one only to feed an old host's global fallback while a global
          monitor is up. */}
      <EpicResourcesFallbackMount epicId={props.epicId} />
      <ChatGreetingWatcher epicId={props.epicId} />
      <WhatsNewBotWatcher epicId={props.epicId} />
    </>
  );
}

function EpicShellFallback(props: {
  readonly tabId: string;
  readonly awaitingServer: boolean;
  readonly failure: Extract<EpicSessionPresentation, { kind: "failed" }> | null;
  readonly successor: Extract<
    EpicSessionPresentation,
    { kind: "failed" }
  > | null;
}) {
  const { failure, successor } = props;
  const landing = useFirstLanding();
  const active = useEpicSurfaceActive();
  // Once the saved tabs have appeared, closing the last one must not
  // take the task back to its first loading line.
  const hasTabs = useEpicCanvasStore((state) => {
    const canvas = state.canvasByTabId[props.tabId];
    return !!canvas?.root && Object.keys(canvas.tilesByInstanceId).length > 0;
  });
  const [hadTabs, setHadTabs] = useState(hasTabs);
  if (hasTabs && !hadTabs) setHadTabs(true);
  if (failure !== null)
    return <EpicRepointFailure presentation={failure} tabId={props.tabId} />;
  const fallback = landing ? <FirstLandingWait /> : <FirstCanvasFallback />;
  return (
    <>
      <CanvasColumn
        top={null}
        canvas={
          <div
            className="canvas-token-scope relative h-full min-h-0 w-full overflow-hidden bg-canvas text-canvas-foreground"
            data-testid="tile-canvas-loading"
          >
            {!landing &&
            active &&
            props.awaitingServer &&
            !hadTabs &&
            !hasTabs ? (
              <div className="flex h-full items-center justify-center">
                <TaskWait />
              </div>
            ) : (
              fallback
            )}
          </div>
        }
      />
      {successor === null ? null : (
        <EpicStillConnecting presentation={successor} />
      )}
    </>
  );
}

/**
 * The full-bleed presentation, for the gate's FALLBACK arm only - there is no
 * session handle there, so the card is legitimately the whole content. The
 * resolved arm overlays {@link EpicRepointFailureCard} on a mounted body
 * instead; see the comment at that call site.
 */
function EpicRepointFailure(props: {
  readonly presentation: EpicSessionPresentation;
  readonly tabId: string;
}) {
  const phone = useIsMobileViewport();
  const { tabId } = props;
  // A press during startup can predate the drawer itself. Do not carry that
  // request past the error card and open it over a later successful Retry.
  useLayoutEffect(() => {
    if (phone) useMobileTaskPanelStore.getState().setOpen(tabId, false);
  }, [phone, tabId]);
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <EpicRepointFailureCard presentation={props.presentation} />
    </div>
  );
}

/**
 * The card itself, carrying the `epic-repoint-failure` test id so "the failure
 * is being shown" is ONE query whichever arm rendered it - a second id per arm
 * is how a test comes to assert the copy appeared while missing that the
 * canvas behind it did not survive.
 */
function EpicRepointFailureCard(props: {
  readonly presentation: EpicSessionPresentation;
}) {
  const targetHostId = props.presentation.targetHostId;
  const targetEntry = useHostDirectoryEntry(targetHostId);
  const windowHostId = useSelectionAuthorityStore(
    (state) => state.effectiveHostId ?? state.targetHostId,
  );
  const windowCoverDrawn = useIsDoorCoverDrawn(
    targetHostId === windowHostId ? targetHostId : null,
  );
  if (
    props.presentation.kind === "failed" &&
    props.presentation.unserved !== undefined
  ) {
    return (
      <EpicUnservedCard
        presentation={props.presentation}
        unserved={props.presentation.unserved}
      />
    );
  }
  const clientUpdate =
    props.presentation.kind === "failed"
      ? props.presentation.clientUpdate
      : undefined;
  if (
    clientUpdate === undefined &&
    targetHostId !== null &&
    targetEntry !== null &&
    hostDirectoryEntryNeedsUpdate(targetEntry, MINIMUM_HOST_VERSION)
  ) {
    // The window's own older-host cover already says this for its host.
    if (windowCoverDrawn) return null;
    return (
      <EpicOlderHostCard
        hostId={targetHostId}
        presentation={props.presentation}
      />
    );
  }
  let action = null;
  if (clientUpdate !== undefined) {
    action =
      clientUpdate === "no-floor" ? (
        <ClientUpdateAction />
      ) : (
        <ClientUpdateRequiredAction requirement={clientUpdate} />
      );
  }
  const hostLabel = repointTargetLabel(
    targetHostId,
    targetEntry?.label ?? null,
  );
  return (
    <div
      data-testid="epic-repoint-failure"
      className="pointer-events-auto flex min-w-0 max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <p className="text-ui-sm font-medium wrap-anywhere">
        {clientUpdate === undefined
          ? `Couldn't load this task from ${hostLabel}.`
          : CLIENT_UPDATE_SKEW_COPY.title}
      </p>
      {action === null ? null : (
        <div className="flex flex-wrap gap-2">{action}</div>
      )}
      <RepointActions presentation={props.presentation} />
    </div>
  );
}

/**
 * What the failure card and the delay line call the server an attempt is
 * for: the cloud by its name, a computer by the name the person gave it,
 * never by its id.
 */
function repointTargetLabel(
  targetHostId: string | null,
  directoryLabel: string | null,
): string {
  if (targetHostId === POOL_HOST_ID) return POOL_HOST_LABEL;
  if (targetHostId === null) return UNNAMED_HOST_LABEL;
  return hostNameFromLabel(directoryLabel, targetHostId);
}

/**
 * The delay line of an attempt that is only slow: what is on screen stays
 * usable, and the attempt finishes by itself when the server answers.
 */
function EpicStillConnecting(props: {
  readonly presentation: EpicSessionPresentation;
}) {
  const { presentation } = props;
  const targetEntry = useHostDirectoryEntry(presentation.targetHostId);
  const retryAtCapacity =
    presentation.kind === "failed" && presentation.retryAtCapacity === true;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-1">
      <span role="status" className="text-ui-sm">
        {retryAtCapacity
          ? `Two attempts are still connecting to ${POOL_HOST_LABEL}.`
          : `Still connecting to ${repointTargetLabel(
              presentation.targetHostId,
              targetEntry?.label ?? null,
            )}…`}
      </span>
      <RepointActions presentation={presentation} />
    </div>
  );
}

function RepointActions(props: {
  readonly presentation: EpicSessionPresentation;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        variant={
          props.presentation.kind === "failed" &&
          props.presentation.clientUpdate !== undefined
            ? "outline"
            : "default"
        }
        disabled={
          props.presentation.kind === "failed" &&
          props.presentation.retryAtCapacity
        }
        onClick={props.presentation.retry}
      >
        Retry
      </Button>
      {props.presentation.originalHostId !== null ? (
        <Button
          size="sm"
          variant="outline"
          onClick={props.presentation.openOnOriginalHost}
        >
          Open on original host
        </Button>
      ) : null}
    </div>
  );
}

/**
 * No Retry on `update-app` and `computer`: Traycer cloud cannot open the task,
 * and the card names what will. Those clear by themselves.
 */
function EpicUnservedCard(props: {
  readonly presentation: EpicSessionPresentation;
  readonly unserved: EpicSessionUnserved;
}) {
  const { presentation, unserved } = props;
  const originalHostId = presentation.originalHostId;
  const updatesApp = unserved === "update-app";
  const computers =
    presentation.kind === "failed"
      ? (presentation.unservedComputers ?? [])
      : [];
  if (unserved === "no-access") return <TaskNoAccessCard />;
  if (unserved === "looking" || unserved === "not-found")
    return (
      <div
        data-testid="epic-repoint-failure"
        className="pointer-events-auto flex min-w-0 max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
      >
        <p role="status" className="text-ui-sm font-medium">
          {unserved === "looking"
            ? "Looking for this task on your computers."
            : "Could not find this task."}
        </p>
        {computers.length > 0 ? (
          <p className="text-ui-sm text-muted-foreground wrap-anywhere">
            It may be on a computer that is off: {computers.join(", ")}.
          </p>
        ) : null}
        {unserved === "not-found" ? (
          <RepointActions presentation={presentation} />
        ) : null}
      </div>
    );
  return (
    <div
      data-testid="epic-repoint-failure"
      className="pointer-events-auto flex min-w-0 max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <p className="text-ui-sm font-medium">
        {updatesApp
          ? "Update to open this task."
          : "Opens when its computer is back."}
      </p>
      {computers.length > 0 ? (
        <p className="text-ui-sm text-muted-foreground wrap-anywhere">
          {computers.join(", ")}
        </p>
      ) : null}
      {updatesApp || originalHostId !== null ? (
        <div className="flex flex-wrap gap-2">
          {updatesApp ? <ClientUpdateAction /> : null}
          {originalHostId !== null ? (
            <Button
              size="sm"
              variant="outline"
              onClick={props.presentation.openOnOriginalHost}
            >
              Open on original host
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The same words for a task that does not exist, so the page never says which do. */
function TaskNoAccessCard() {
  const email = useAuthStore((state) => state.profile?.email ?? null);
  const { openHistory } = useSystemTabModalActions();
  return (
    <div
      data-testid="epic-repoint-failure"
      className="pointer-events-auto flex min-w-0 max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <p role="status" className="text-ui-sm font-medium">
        You do not have access to this task.
      </p>
      <p className="text-ui-sm text-muted-foreground wrap-anywhere">
        Ask the person who sent you the link to share it with {email ?? "you"}.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={openHistory}>
          See your tasks
        </Button>
      </div>
    </div>
  );
}

/** No Retry: rising above the floor rebuilds the session by itself. */
function EpicOlderHostCard(props: {
  readonly hostId: string;
  readonly presentation: EpicSessionPresentation;
}) {
  const originalHostId = props.presentation.originalHostId;
  return (
    <div
      data-testid="epic-repoint-failure"
      className="pointer-events-auto flex min-w-0 max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <p className="text-ui-sm font-medium">{HOST_UPDATE_SKEW_COPY.title}</p>
      <div className="flex flex-wrap gap-2">
        <HostUpdateAction
          key={props.hostId}
          hostId={props.hostId}
          testId="epic-host-update"
        />
        {originalHostId !== null && originalHostId !== props.hostId ? (
          <Button
            size="sm"
            variant="outline"
            onClick={props.presentation.openOnOriginalHost}
          >
            Open on original host
          </Button>
        ) : null}
      </div>
    </div>
  );
}

// A replacement strip can mount between pointerdown and pointerup. Browsers
// then omit the click. Transfer only a stationary press on the very same
// control, in this shell, when the original control has been removed.
function useSavedTabPress(tabId: string) {
  // A pane claims the pointer before its tab takes focus and handles the
  // click. A refused save must consume all three, even if the strip remounts.
  const refused = useRef(false);
  function consumeRefusedClick(event: MouseEvent<HTMLDivElement>) {
    if (!refused.current || event.detail === 0) return;
    refused.current = false;
    event.preventDefault();
    event.stopPropagation();
  }
  const press = useRef<{
    node: HTMLElement;
    pointer: number;
    x: number;
    y: number;
    id: string;
    close: boolean;
  } | null>(null);
  return {
    onClickCapture: consumeRefusedClick,
    onAuxClickCapture: consumeRefusedClick,
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      press.current = null;
      refused.current = false;
      if (!(event.target instanceof Element)) return;
      const group =
        event.target.closest<HTMLElement>("[data-group-id]")?.dataset.groupId;
      if (group && !mayActivateTilePane(tabId, group)) {
        refused.current = true;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.button !== 0) return;
      const node = event.target.closest<HTMLElement>("[data-saved-tab]");
      const id = node?.dataset.tabId;
      if (node && id)
        press.current = {
          node,
          id,
          pointer: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          close: !!event.target.closest("button"),
        };
    },
    onPointerCancelCapture() {
      refused.current = false;
      press.current = null;
    },
    onPointerUpCapture(event: PointerEvent<HTMLDivElement>) {
      const down = press.current;
      press.current = null;
      if (
        !down ||
        down.pointer !== event.pointerId ||
        down.node.isConnected ||
        Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4 ||
        !(event.target instanceof Element)
      )
        return;
      const node = event.target.closest<HTMLElement>("[data-tab-id]");
      const close = event.target.closest("button");
      if (node?.dataset.tabId === down.id && down.close === !!close)
        (close ?? node).click();
    },
  };
}
