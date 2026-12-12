/**
 * Canvas-only since the sidebar hoist: the left sidebar is ONE app-level
 * instance mounted by the `/epics` layout route (`epic-sidebar-column.tsx`),
 * not part of each keep-alive pane. This shell renders the tile canvas for its
 * pane, under the task's status row, so sidebar collapse/resize can never
 * remount canvas content.
 */
import { useCloseRealTabsWhenNotEditable } from "@/hooks/browser/use-close-real-tabs-when-not-editable";
import { useAuthStore } from "@/stores/auth/auth-store";
import { use, useEffect, useMemo, useState } from "react";
import {
  RestoredCanvasGeometry,
  TileCanvas,
} from "@/components/epic-canvas/canvas/tile-canvas";
import { ChatStreamPrewarm } from "@/components/epic-canvas/chat-stream-prewarm";
import { WorkspaceFileIconSpriteSheet } from "@/components/epic-canvas/workspace-file/workspace-file-icons";
import { EpicConnectionToasts } from "@/components/epic-canvas/panels/epic-connection-toasts";
import { EpicConnectionPill } from "@/components/epic-canvas/panels/epic-connection-pill";
import { useEpicDurabilityPlane } from "@/components/epic-canvas/panels/epic-durability-plane";
import { EpicDurabilityRemedies } from "@/components/epic-canvas/panels/epic-durability-remedies";
import { EpicWriteCommandsEntryPoint } from "@/components/epic-canvas/panels/epic-write-commands-entry-point";
import { EpicUsageEntryPoint } from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { EpicSweepAction } from "@/components/epic-canvas/panels/epic-sweep-action";
import { EpicStatusRow } from "@/components/epic-canvas/panels/epic-status-row";
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { SelectedRestoredChatDraftContext } from "@/lib/composer/restored-chat-draft";
import { EpicResourcesFallbackMount } from "@/providers/resources-stream-mount";
import { ChatGreetingWatcher } from "@/components/task-bots/chat-greeting-watcher";
import { ChatMigrationRow } from "@/components/epic-canvas/chat-migration-row";
import { ChatMigrationProgressWindow } from "@/components/epic-canvas/chat-migration-progress-window";
import { CanvasColumn } from "@/components/epic-canvas/canvas-column";
import { useResumedFactoryLanding } from "@/components/task-bots/factory-landing";
import {
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
  type EpicSessionUnserved,
} from "@/lib/registries/epic-session-registry";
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
import { ClientUpdateAction } from "@/components/host/client-update-required-action";
import {
  createEditorFocusScope,
  type EditorFocusScope,
} from "./renderers/editor-focus-handover";
import { EditorFocusScopeContext } from "./renderers/editor-focus-scope-context";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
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
  const { failure, successor, readOnly } = epicShellPresentation(presentation);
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
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const hasActiveHandoff = useInitialChatHandoffStore((state) =>
    selectHasActiveInitialChatHandoffForEpic(state, epicId, userId),
  );
  const openingHostId = useOpeningLocalHost(sessionReady, presentation);
  const showPrewarm =
    !snapshotFailed &&
    failure === null &&
    !hasActiveHandoff &&
    (sessionReady || (active && openingHostId !== null));

  return (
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
          openingHostId={openingHostId}
        />
      ) : null}
      <EpicSessionGate
        fallback={
          <EpicShellFallback
            epicId={epicId}
            tabId={tabId}
            failure={failure}
            successor={successor}
          />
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
         * A move to any server, and a first open, keep trying after the
         * deadline. While the attempt is pending, keep the displayed editor
         * reachable and put the delay and recovery actions beside the canvas.
         *
         * The gate's FALLBACK arm renders the card full-bleed for a definite
         * failure, and the loading body with the same delay line for an
         * attempt still running: there is no handle there, so there is no
         * canvas to preserve and nothing is being destroyed.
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
    </div>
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

function epicShellPresentation(presentation: EpicSessionPresentation | null) {
  const failed = presentation?.kind === "failed" ? presentation : null;
  const waitsForSuccessor = failed?.successorPending === true;
  return {
    failure: waitsForSuccessor ? null : failed,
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
      {/* This epic's resource chips lease its stream themselves, so the pane
          opens one only to feed an old host's global fallback while a global
          monitor is up. */}
      <EpicResourcesFallbackMount epicId={props.epicId} />
      <ChatGreetingWatcher epicId={props.epicId} tabId={props.tabId} />
      <CanvasColumn
        top={
          <>
            <EpicShellStatusRow
              snapshotLoaded={snapshotLoaded}
              sessionReady
              active={props.active}
              epicId={props.epicId}
              tabId={props.tabId}
            />
            <ChatMigrationRow />
          </>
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
              <TileCanvas epicId={props.epicId} tabId={props.tabId} />
            </EditorFocusScopeContext.Provider>
          </div>
        }
      />
    </SnapshotLoadingProvider>
  );
}

function EpicShellFallback(
  props: Pick<EpicShellProps, "epicId" | "tabId"> & {
    readonly failure: Extract<
      EpicSessionPresentation,
      { kind: "failed" }
    > | null;
    readonly successor: Extract<
      EpicSessionPresentation,
      { kind: "failed" }
    > | null;
  },
) {
  const { epicId, tabId, failure, successor } = props;
  const restored = use(SelectedRestoredChatDraftContext);
  const retainsGeometry =
    restored?.tile.epicId === epicId && restored.tile.viewTabId === tabId;
  if (failure !== null && !retainsGeometry)
    return <EpicRepointFailure presentation={failure} />;
  return (
    <>
      <CanvasColumn
        top={
          <EpicShellStatusRow
            snapshotLoaded={false}
            sessionReady={false}
            active={false}
            epicId={epicId}
            tabId={tabId}
          />
        }
        canvas={
          <div
            className="canvas-token-scope relative h-full min-h-0 w-full overflow-hidden bg-canvas text-canvas-foreground"
            data-testid="tile-canvas-loading"
          >
            <RestoredCanvasGeometry epicId={epicId} tabId={tabId} />
            {failure === null ? null : (
              <div className="pointer-events-none absolute inset-0 flex">
                <EpicRepointFailure presentation={failure} />
              </div>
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

interface EpicShellStatusRowProps {
  readonly snapshotLoaded: boolean;
  readonly sessionReady: boolean;
  /** Whether this pane is the one on screen; see the Usage entry below. */
  readonly active: boolean;
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * Top-right status row: keep the connection pill present while a live session
 * establishes, but defer host-backed usage/sweep controls until its snapshot
 * makes their data dependencies valid.
 */
export function EpicShellStatusRow(props: EpicShellStatusRowProps) {
  return (
    <EpicStatusRow>
      {props.sessionReady ? (
        <EpicShellSessionStatus
          epicId={props.epicId}
          snapshotLoaded={props.snapshotLoaded}
        />
      ) : null}
      {/* The row clips from its start, where the pill and pending changes
          sit, so in a short row the actions after them leave first, at the
          widths where they would push those out: clean-up, then Usage, then
          the export. Each stays on the task's hover card. */}
      {props.snapshotLoaded ? (
        <>
          {/* Usage also opens the dialog a sandbox's usage request asks for,
              so only the pane on screen draws it: a task open in two tabs
              would otherwise answer one request with two dialogs. */}
          {props.active ? (
            <span className="contents @max-[10.5rem]:hidden">
              <EpicUsageEntryPoint epicId={props.epicId} />
            </span>
          ) : null}
          {/* The durability plane's only in-row presence: its paused-only
              actions. Its statement is the connection pill's tooltip. */}
          <span className="contents @max-[8.75rem]:hidden">
            <EpicDurabilityRemedies />
          </span>
          <span className="contents @max-[12.5rem]:hidden">
            <EpicSweepAction epicId={props.epicId} tabId={props.tabId} />
          </span>
        </>
      ) : null}
    </EpicStatusRow>
  );
}

/**
 * The session-bound half of the status row. Its own component because the
 * durability plane is read off the open-epic store, which exists only once
 * the session has resolved - the loading arm renders the row without it.
 */
function EpicShellSessionStatus(props: {
  readonly epicId: string;
  readonly snapshotLoaded: boolean;
}) {
  const durability = useEpicDurabilityPlane();
  return (
    <>
      <EpicConnectionPill
        epicId={props.epicId}
        // Gated on the snapshot: before it loads the store's legs are unset,
        // and "Storage status unknown" for the second a task takes to open is
        // a warning about nothing.
        durability={props.snapshotLoaded ? durability : null}
      />
      {/* Beside the pill, not inside it: the pill claims, this one acts. */}
      <EpicWriteCommandsEntryPoint />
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
  const hostLabel = repointTargetLabel(
    targetHostId,
    targetEntry?.label ?? null,
  );
  return (
    <div
      data-testid="epic-repoint-failure"
      className="pointer-events-auto flex max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <p className="text-ui-sm font-medium">
        Couldn&apos;t load this task from {hostLabel}.
      </p>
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
 * No Retry: Traycer cloud cannot open this task, and the card names what will.
 * It clears by itself when the cloud can serve it again.
 */
function EpicUnservedCard(props: {
  readonly presentation: EpicSessionPresentation;
  readonly unserved: EpicSessionUnserved;
}) {
  const originalHostId = props.presentation.originalHostId;
  const updatesApp = props.unserved === "update-app";
  return (
    <div
      data-testid="epic-repoint-failure"
      className="pointer-events-auto flex max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <p className="text-ui-sm font-medium">
        {updatesApp
          ? "Update to open this task."
          : "Opens when its computer is back."}
      </p>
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

/** No Retry: rising above the floor rebuilds the session by itself. */
function EpicOlderHostCard(props: {
  readonly hostId: string;
  readonly presentation: EpicSessionPresentation;
}) {
  const originalHostId = props.presentation.originalHostId;
  return (
    <div
      data-testid="epic-repoint-failure"
      className="pointer-events-auto flex max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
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
