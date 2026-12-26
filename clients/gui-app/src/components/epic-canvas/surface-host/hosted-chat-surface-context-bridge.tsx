/** Restores the contexts lost when a chat moves into the stable surface host. */
import { memo, useMemo, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useTabSessionSnapshot } from "@/hooks/epic/use-tab-session-snapshot";
import {
  BrowserOpenSessionsProvider,
  BrowserSessionsHostProvider,
} from "@/components/epic-canvas/renderers/browser-sessions-provider";
import {
  HeldPaneFocusContext,
  PaneFocusProbeContext,
  PanePortalContainerContext,
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
  useProvidedHeldPaneFocus,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  SurfacePresenceContext,
  useProvidedSurfacePresence,
} from "@/components/epic-tabs/surface-presence";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import type { ReadyTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import {
  isChatTabTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { PaneActivationFocusIntentContext } from "@/components/epic-canvas/pane-activation";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { MobileHeaderChatContext } from "@/components/epic-canvas/mobile/mobile-header-chat-context";

export function HostedChatSurfaceContextBridge(props: {
  readonly environment: ReadyTileSurfaceEnvironment;
}): ReactNode {
  const { environment } = props;
  const { topLevelVisible, topLevelFocused } = environment.presentation;
  const activity = useMemo(
    () => ({ visible: topLevelVisible, focused: topLevelFocused }),
    [topLevelVisible, topLevelFocused],
  );
  const heldPaneFocus = useProvidedHeldPaneFocus(
    topLevelVisible,
    topLevelFocused,
  );
  const presence = useProvidedSurfacePresence(topLevelVisible);
  const { tabSelected, canvasPaneActive } = environment.canvasActivity;
  const active = tabSelected && canvasPaneActive;
  const hostId = getEpicSessionHandleHostId(
    environment.services.openEpicHandle,
  );
  // Read off the tab's own session, which the published services do not
  // carry, and only while it is the session they carry: across a re-point the
  // controller publishes the successor before the slot republishes these
  // services, and a retained environment can outlive its session.
  const tabSession = useTabSessionSnapshot(
    environment.placement.epicId,
    environment.placement.viewTabId,
  );
  const ownSession =
    tabSession.handle === environment.services.openEpicHandle
      ? tabSession
      : null;
  return (
    <EpicSessionContext.Provider value={environment.services.openEpicHandle}>
      {/* The session's reads (task hosts, collaborators) key on its host; a
          hosted tile without this client keys them on none and never asks. */}
      <EpicSessionHostClientContext.Provider
        value={environment.services.hostClient}
      >
        <ArtifactIndexSessionContext.Provider
          value={ownSession?.artifactIndexSession ?? null}
        >
          <ArtifactIndexDisplaySessionContext.Provider
            value={ownSession?.artifactIndexDisplaySession ?? null}
          >
            <EpicViewTabContext.Provider
              value={environment.placement.viewTabId}
            >
              <PaneSurfaceActivityContext.Provider value={activity}>
                <PaneVisibilityContext.Provider value={topLevelVisible}>
                  <HeldPaneFocusContext value={heldPaneFocus}>
                    <SurfacePresenceContext value={presence}>
                      <BrowserSessionsHostProvider
                        hostId={hostId}
                        hostClient={environment.services.hostClient}
                        scope={{
                          kind: "epic",
                          epicId: environment.placement.epicId,
                        }}
                      >
                        <BrowserOpenSessionsProvider
                          epicId={environment.placement.epicId}
                          tabId={environment.placement.viewTabId}
                        >
                          <PaneActivationFocusIntentContext.Provider
                            value={environment.paneActivation.focusIntent}
                          >
                            <PaneFocusProbeContext.Provider
                              value={environment.services.isPaneFocusedNow}
                            >
                              <PanePortalContainerContext.Provider
                                value={environment.services.panePortalContainer}
                              >
                                <TabBodySelectedContext.Provider
                                  value={tabSelected}
                                >
                                  <MobileTileOpenTargetContext
                                    value={
                                      environment.services.mobileOpenTarget
                                    }
                                  >
                                    <MobileHeaderChatContext
                                      value={
                                        environment.services.mobileHeaderChatId
                                      }
                                    >
                                      <HostedChatSurfaceBody
                                        instanceId={
                                          environment.identity.instanceId
                                        }
                                        viewTabId={
                                          environment.placement.viewTabId
                                        }
                                        tileId={environment.placement.paneId}
                                        epicId={environment.placement.epicId}
                                        active={active}
                                      />
                                    </MobileHeaderChatContext>
                                  </MobileTileOpenTargetContext>
                                </TabBodySelectedContext.Provider>
                              </PanePortalContainerContext.Provider>
                            </PaneFocusProbeContext.Provider>
                          </PaneActivationFocusIntentContext.Provider>
                        </BrowserOpenSessionsProvider>
                      </BrowserSessionsHostProvider>
                    </SurfacePresenceContext>
                  </HeldPaneFocusContext>
                </PaneVisibilityContext.Provider>
              </PaneSurfaceActivityContext.Provider>
            </EpicViewTabContext.Provider>
          </ArtifactIndexDisplaySessionContext.Provider>
        </ArtifactIndexSessionContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </EpicSessionContext.Provider>
  );
}

/**
 * Header tear-off moves a tile's canvas entry to its destination top-level
 * tab in one synchronous `EpicCanvasStore` write, before the destination
 * `TileSurfaceSlot` mounts and republishes a fresh environment - `useTabsStore`'s
 * header strip catches up moments later, in the same transaction (see
 * `tile-surface-membership.ts`'s transaction-aware retention doc comment).
 * During that gap, `environment.placement.viewTabId` still names the SOURCE
 * tab, so looking the node up there returns `undefined` and unmounts the real
 * `renderTile()` subtree. Scanning every open canvas by
 * `instanceId` instead - not just the environment's last-published tab -
 * finds the tile immediately once the canvas write lands, regardless of
 * which tab currently owns it. Placement/providers deliberately stay on the
 * last-ready environment until the destination publish replaces them; only
 * the node CONTENT needs to survive the gap.
 *
 * The tab's mark is left out: the chat does not draw it, and must not render
 * when its tab learns one.
 */
function useCurrentCanvasTile(
  instanceId: string,
): EpicCanvasTileRef | undefined {
  return useEpicCanvasStore(
    useShallow((s) => {
      for (const canvas of Object.values(s.canvasByTabId)) {
        const tile = canvas?.tilesByInstanceId[instanceId];
        if (tile === undefined) continue;
        return isChatTabTileRef(tile) ? { ...tile, chatMark: undefined } : tile;
      }
      return undefined;
    }),
  );
}

// A top-level switch changes the pane contexts above. Let their consumers
// update without rebuilding the tile's host, find and session providers.
const HostedChatSurfaceBody = memo(function HostedChatSurfaceBody(props: {
  readonly instanceId: string;
  readonly viewTabId: string;
  readonly tileId: string;
  readonly epicId: string;
  readonly active: boolean;
}): ReactNode {
  const node = useCurrentCanvasTile(props.instanceId);
  const role = useEpicPermissionRole();
  if (node === undefined) return null;
  // Same rule as `ActiveTabBody`'s inline `isActive` - never a second
  // independent active boolean.
  return renderTile({
    node,
    viewTabId: props.viewTabId,
    tileId: props.tileId,
    epicId: props.epicId,
    isActive: role !== null && props.active,
  });
});
