/**
 * Canvas-only since the sidebar hoist: the left sidebar is ONE app-level
 * instance mounted by the `/epics` layout route (`epic-sidebar-column.tsx`),
 * not part of each keep-alive pane. This shell renders the tile canvas for its
 * pane, so sidebar collapse/resize can never remount canvas content. The
 * canvas starts at the top of its column: how the task is syncing, and the
 * task's Usage and cleanup, are in the task panel's More menu.
 */
import { EpicUsageRequestDialog } from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { useCloseRealTabsWhenNotEditable } from "@/hooks/browser/use-close-real-tabs-when-not-editable";
import { use, useEffect, useMemo, useState, type ReactNode } from "react";
import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";
import { ChatStreamPrewarm } from "@/components/epic-canvas/chat-stream-prewarm";
import { WorkspaceFileIconSpriteSheet } from "@/components/epic-canvas/workspace-file/workspace-file-icons";
import { EpicConnectionToasts } from "@/components/epic-canvas/panels/epic-connection-toasts";
import { CanvasSkeleton } from "@/components/epic-canvas/skeletons/canvas-skeleton";
import { HostReadinessControllerContext } from "@/components/layout/host-readiness-controller-context";
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  RestoredChatComposerFallbackSlot,
  RestoredChatComposerOwner,
} from "@/components/chat/composer/restored-chat-composer";
import {
  SelectedRestoredChatDraftContext,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import { EpicResourcesFallbackMount } from "@/providers/resources-stream-mount";
import { ChatGreetingWatcher } from "@/components/task-bots/chat-greeting-watcher";
import { ChatMigrationRow } from "@/components/epic-canvas/chat-migration-row";
import { ChatMigrationProgressWindow } from "@/components/epic-canvas/chat-migration-progress-window";
import { CanvasColumn } from "@/components/epic-canvas/canvas-column";
import { useResumedFactoryLanding } from "@/components/task-bots/factory-landing";
import {
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { Button } from "@/components/ui/button";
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
  createEditorFocusScope,
  type EditorFocusScope,
} from "./renderers/editor-focus-handover";
import { EditorFocusScopeContext } from "./renderers/editor-focus-scope-context";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { HOST_UPDATE_SKEW_COPY } from "@/lib/host/version-skew-copy";
import { useIsDoorCoverDrawn } from "@/stores/host/drawn-door-cover-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  selectHasActiveInitialChatHandoffForEpic,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

interface EpicShellProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly active: boolean;
}

/**
 * Mounted by `/epics/$epicId/$tabId`. A full permission revoke or remote delete
 * is handled app-level by `EpicAccessCoordinator`, which force-closes the tab
 * (and redirects an active tab to the epic list) - so this shell no longer
 * renders an in-place access-lost banner.
 */
export function EpicShell(props: EpicShellProps) {
  const { epicId, tabId, active } = props;
  const sessionReady = useMaybeOpenEpicHandle() !== null;
  const presentation = use(EpicSessionPresentationContext);
  const selectedRestore = use(SelectedRestoredChatDraftContext);
  const restored =
    selectedRestore?.tile.epicId === epicId &&
    selectedRestore.tile.viewTabId === tabId
      ? selectedRestore
      : null;
  const { failure, successor, readOnly, localSelectionGap } =
    useEpicShellPresentation(
      sessionReady,
      presentation,
      active ? restored : null,
    );
  // A restart can take the entire canvas out through the session gate.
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
  const hasActiveHandoff = useInitialChatHandoffStore((state) =>
    selectHasActiveInitialChatHandoffForEpic(state, epicId),
  );
  const canOpen = !snapshotFailed && failure === null;
  const startup = useRestoredLaunchSurfaces({
    epicId,
    tabId,
    active,
    presentation,
    sessionReady,
    snapshotLoaded,
    canPresentDraft: !snapshotFailed && (failure === null || localSelectionGap),
    restored,
  });
  const showPrewarm =
    canOpen &&
    !hasActiveHandoff &&
    (sessionReady || (active && startup.openingHostId !== null));

  const surface = (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-testid="epic-shell"
      data-epic-shell-root="true"
      data-epic-id={epicId}
      data-session-ready={sessionReady ? "true" : "false"}
    >
      <WorkspaceFileIconSpriteSheet />
      {showPrewarm ? (
        <ChatStreamPrewarm
          epicId={epicId}
          tabId={tabId}
          snapshotLoaded={snapshotLoaded}
          openingHostId={startup.openingHostId}
        />
      ) : null}
      <EpicSessionGate
        fallback={
          failure === null ? (
            <EpicShellLoadingBody />
          ) : (
            <EpicRepointFailure presentation={failure} />
          )
        }
      >
        {/*
         * The failure is surfaced OVER a mounted body, never in place of it.
         * Swapping `EpicShellSessionBody` out for the card unmounted
         * `TileCanvas` and every tile with it, discarding scroll positions,
         * drafts and editor state that a Retry one click away would have
         * restored for free - and it did so on a path where nothing is
         * necessarily wrong with the session at all (see the deadline trigger
         * below).
         *
         * `establishing` keeps the body mounted. `failed` must retain it too,
         * so a recoverable retry does not discard the live tile state.
         *
         * A planned move to the pool can keep trying after the deadline.
         * While its successor is pending, keep the displayed editor reachable
         * and put the delay and recovery actions beside the canvas.
         *
         * The gate's FALLBACK arm keeps rendering the card full-bleed, and
         * that stays correct: there is no handle there, so there is no canvas
         * to preserve and nothing is being destroyed.
         */}
        <>
          <EpicShellSessionBody
            editorFocusScope={editorFocusScope}
            epicId={epicId}
            tabId={tabId}
            active={active}
            readOnly={readOnly}
            blockAll={failure !== null}
          />
          <EpicRepointOverlays successor={successor} failure={failure} />
        </>
      </EpicSessionGate>
      <RestoredChatComposerFallbackSlot visible={startup.showFallback} />
    </div>
  );
  return (
    <EpicRestoredComposer
      binding={startup.ownedDraft}
      visible={startup.pendingEditorVisible}
    >
      {surface}
    </EpicRestoredComposer>
  );
}

function useRestoredLaunchSurfaces(
  input: EpicShellProps & {
    readonly presentation: EpicSessionPresentation | null;
    readonly sessionReady: boolean;
    readonly snapshotLoaded: boolean;
    readonly canPresentDraft: boolean;
    readonly restored: BoundRestoredChatDraft | null;
  },
) {
  const {
    epicId,
    tabId,
    active,
    presentation,
    sessionReady,
    snapshotLoaded,
    canPresentDraft,
    restored,
  } = input;
  const desktopOwnershipClaimed =
    presentation?.desktopOwnershipClaimed === true;
  const targetHostId = presentation?.targetHostId ?? null;
  const openingHost = useHostDirectoryEntry(
    !sessionReady && desktopOwnershipClaimed ? targetHostId : null,
  );
  const openingHostId = openingHost?.kind === "local" ? targetHostId : null;
  const pendingEditorVisible =
    desktopOwnershipClaimed && active && canPresentDraft;
  const ownedDraft = useOwnedRestoredDraft({
    epicId,
    tabId,
    pending: pendingEditorVisible && !snapshotLoaded,
    desktopOwnershipClaimed,
    restored,
  });
  return {
    openingHostId,
    ownedDraft,
    pendingEditorVisible,
    showFallback: pendingEditorVisible && ownedDraft?.mayEdit() === true,
  };
}

function useEpicShellPresentation(
  sessionReady: boolean,
  presentation: EpicSessionPresentation | null,
  selectedLocalDraft: BoundRestoredChatDraft | null,
) {
  const failed = presentation?.kind === "failed" ? presentation : null;
  const waitsForSuccessor = sessionReady && failed?.successorPending === true;
  const localSelectionGap =
    failed?.targetHostId === null &&
    failed.desktopOwnershipClaimed === true &&
    selectedLocalDraft?.mayEdit() === true;
  const hideSelectionFailure =
    useHideStartupSelectionFailure(localSelectionGap);
  return {
    localSelectionGap,
    failure: waitsForSuccessor || hideSelectionFailure ? null : failed,
    successor: waitsForSuccessor ? failed : null,
    readOnly: failed !== null || presentation?.kind === "establishing",
  };
}

function useHideStartupSelectionFailure(localSelectionGap: boolean): boolean {
  if (!localSelectionGap) return false;
  const { hasBeenDefaultHostReady, defaultHostPresentation: localHost } = use(
    HostReadinessControllerContext,
  );
  // Keep the local draft editable during the gap and show Retry once
  // startup reaches a verdict or runs slow.
  return (
    !hasBeenDefaultHostReady &&
    localHost.localHostState !== "ready" &&
    localHost.stage === "loading" &&
    !localHost.removed &&
    localHost.provisioningError === null &&
    localHost.ensureFailure === null
  );
}

function EpicRestoredComposer(props: {
  readonly binding: BoundRestoredChatDraft | null;
  readonly visible: boolean;
  readonly children: ReactNode;
}) {
  const { binding, children, visible } = props;
  const retained = binding?.canRetain() === true ? binding : null;
  const showPending = visible && retained?.mayEdit() === true;
  return (
    <RestoredChatComposerOwner binding={retained} showPending={showPending}>
      {children}
    </RestoredChatComposerOwner>
  );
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
  if (successor?.targetHostId !== POOL_HOST_ID) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-1">
      <span role="status" className="text-ui-sm">
        {successor.retryAtCapacity
          ? `Two attempts are still connecting to ${POOL_HOST_LABEL}.`
          : `Still connecting to ${POOL_HOST_LABEL}…`}
      </span>
      <RepointActions presentation={successor} />
    </div>
  );
}

function useOwnedRestoredDraft(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly pending: boolean;
  readonly desktopOwnershipClaimed: boolean;
  readonly restored: BoundRestoredChatDraft | null;
}): BoundRestoredChatDraft | null {
  const { epicId, tabId, pending, desktopOwnershipClaimed, restored } = input;
  const [owned, setOwned] = useState<BoundRestoredChatDraft | null>(null);
  if (owned === null && pending && restored !== null) {
    setOwned(restored);
  }
  const boundOwner = useMemo(() => {
    if (owned === null) return null;
    const stillClaimed = () =>
      getEpicSessionController().readTabSnapshot(epicId, tabId)
        .desktopOwnershipClaimed;
    return {
      ...owned,
      canRetain: () => stillClaimed() && owned.canRetain(),
      mayConfirm: () => stillClaimed() && owned.mayConfirm(),
      mayEdit: () => stillClaimed() && owned.mayEdit(),
    };
  }, [epicId, owned, tabId]);
  return desktopOwnershipClaimed && boundOwner?.canRetain() === true
    ? boundOwner
    : null;
}

function EpicShellSessionBody(
  props: EpicShellProps & {
    readonly readOnly: boolean;
    readonly blockAll: boolean;
    readonly editorFocusScope: EditorFocusScope;
  },
) {
  const snapshotLoaded = useEpicSnapshotLoaded();
  const snapshotFetchError = useEpicSnapshotFetchError();
  useResumedFactoryLanding(props.epicId);
  useCloseRealTabsWhenNotEditable(props.epicId);
  const snapshotContextValue = useMemo(
    () => ({ snapshotLoaded, snapshotFetchError }),
    [snapshotLoaded, snapshotFetchError],
  );

  return (
    <SnapshotLoadingProvider value={snapshotContextValue}>
      {props.active ? <EpicConnectionToasts epicId={props.epicId} /> : null}
      {props.active ? <ChatMigrationProgressWindow /> : null}
      {/* The task's one Usage dialog for a sandbox's request: the status row
          that held it on its own is in the task panel's menu here. */}
      {props.active ? <EpicUsageRequestDialog epicId={props.epicId} /> : null}
      {/* This epic's resource chips lease its stream themselves, so the pane
          opens one only to feed an old host's global fallback while a global
          monitor is up. */}
      <EpicResourcesFallbackMount epicId={props.epicId} />
      <ChatGreetingWatcher epicId={props.epicId} tabId={props.tabId} />
      <CanvasColumn
        top={<ChatMigrationRow />}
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
              <TileCanvas epicId={props.epicId} tabId={props.tabId} />
            </EditorFocusScopeContext.Provider>
          </div>
        }
      />
    </SnapshotLoadingProvider>
  );
}

function EpicShellLoadingBody() {
  return <CanvasColumn top={null} canvas={<LoadingTileCanvas />} />;
}

/**
 * The full-bleed presentation, for the gate's FALLBACK arm only - there is no
 * session handle there, so the card is legitimately the whole content. The
 * resolved arm overlays {@link EpicRepointFailureCard} on a mounted body
 * instead; see the comment at that call site.
 */
function EpicRepointFailure(props: {
  readonly presentation: EpicSessionPresentation;
}) {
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
  const hostLabel =
    targetHostId === POOL_HOST_ID
      ? POOL_HOST_LABEL
      : (targetHostId ?? "the selected host");
  return (
    <div
      data-testid="epic-repoint-failure"
      className="flex max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <p className="text-ui-sm font-medium">
        Couldn&apos;t load this task from {hostLabel}.
      </p>
      <RepointActions presentation={props.presentation} />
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

/** No Retry: rising above the floor rebuilds the session by itself. */
function EpicOlderHostCard(props: {
  readonly hostId: string;
  readonly presentation: EpicSessionPresentation;
}) {
  const originalHostId = props.presentation.originalHostId;
  return (
    <div
      data-testid="epic-repoint-failure"
      className="flex max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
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

function LoadingTileCanvas() {
  return (
    <div
      className="canvas-token-scope relative h-full min-h-0 w-full overflow-hidden bg-canvas text-canvas-foreground"
      data-testid="tile-canvas-loading"
    >
      <CanvasSkeleton />
    </div>
  );
}
