import { ArrowUpRight, Globe2 } from "lucide-react";
import type { BrowserSessionReference } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  BrowserSessionInfo,
  BrowserTabInfo,
} from "@traycer/protocol/host/browser/contracts";
import { useMemo } from "react";
import {
  BROWSER_TILE_DND_TYPE,
  type EpicCanvasBrowserTileDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { usePointerDragSource } from "@/components/epic-canvas/dnd/use-pointer-drag-source";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { Button } from "@/components/ui/button";
import { useBrowserSessionsForHost } from "@/components/epic-canvas/renderers/use-browser-sessions";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  hostLabelAtSentenceStart,
  useHostReachability,
  type HostReachabilityStatus,
} from "@/hooks/agent/use-host-reachability";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useChatContainerId } from "@/components/chat/chat-container-context";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { resolveTabTitle } from "@/lib/browser-view/browser-tab-display";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";

interface BrowserSessionRowProps {
  readonly session: BrowserSessionReference;
  readonly findUnitId: string;
}

interface BrowserSessionRowView {
  readonly showState: boolean;
  readonly tab: BrowserTabInfo | undefined;
  readonly status: string | null;
  readonly originalTabClosed: boolean;
  readonly title: string | null;
}

function hasReadyBrowserSessionInventory(
  session: BrowserSessionReference,
  inventory: BrowserSessionsState,
  hostStatus: HostReachabilityStatus,
): boolean {
  return (
    hostStatus === "reachable" &&
    inventory.hostId === session.hostId &&
    inventory.lifecycle === "live" &&
    inventory.inventoryReady
  );
}

function browserSessionRowStatus(args: {
  readonly ready: boolean;
  readonly inventory: BrowserSessionsState;
  readonly hostStatus: HostReachabilityStatus;
  readonly liveSession: BrowserSessionInfo | undefined;
  readonly tab: BrowserTabInfo | undefined;
}): string | null {
  const { ready, inventory, hostStatus, liveSession, tab } = args;
  if (!ready) {
    const loading =
      hostStatus !== "unreachable" &&
      (inventory.lifecycle === "connecting" ||
        (inventory.lifecycle === "live" && !inventory.inventoryReady));
    return loading ? "Loading browser…" : "Browser unavailable";
  }
  if (tab === undefined) {
    return liveSession?.tabs.some((item) => item.status === "closing")
      ? "Closing…"
      : "Closed";
  }
  return null;
}

function useBrowserSessionRowView(args: {
  readonly session: BrowserSessionReference;
  readonly inventory: BrowserSessionsState;
  readonly hostStatus: HostReachabilityStatus;
}): BrowserSessionRowView {
  const { session, inventory, hostStatus } = args;
  const ready = hasReadyBrowserSessionInventory(session, inventory, hostStatus);
  const liveSession = ready
    ? inventory.items.find((item) => item.sessionId === session.sessionId)
    : undefined;
  const availableTabs =
    liveSession?.tabs.filter((tab) => tab.status !== "closing") ?? [];
  const tab: BrowserTabInfo | undefined =
    availableTabs.find((item) => item.tabId === session.tabId) ??
    availableTabs.at(0);
  // A team inventory can omit a live session. Wait for a personal owner
  // before treating absence as proof of closure.
  const missing = ready && liveSession === undefined;
  const entry = useHostDirectoryEntry(missing ? session.hostId : null);
  return {
    showState: !missing || entry?.owner?.kind === "user",
    tab,
    status: browserSessionRowStatus({
      ready,
      inventory,
      hostStatus,
      liveSession,
      tab,
    }),
    originalTabClosed:
      ready && tab !== undefined && tab.tabId !== session.tabId,
    title: tab === undefined ? (session.title ?? null) : resolveTabTitle(tab),
  };
}

export function BrowserSessionRow({
  session,
  findUnitId,
}: BrowserSessionRowProps) {
  // The container the session belongs to - the Epic, or the bot whose trunk
  // opened it. Opening the TILE needs the Epic canvas, so that action shows
  // only inside an Epic session; elsewhere the row states the session.
  const containerId = useChatContainerId();
  const inEpicSession = useMaybeOpenEpicHandle() !== null;
  const inventory = useBrowserSessionsForHost({
    hostId: containerId === null ? null : session.hostId,
    scope:
      containerId === null
        ? { kind: "independent" }
        : { kind: "epic", epicId: containerId },
  });
  const host = useHostReachability(session.hostId);
  const { openTile } = useEpicTileNavigation();
  const view = useBrowserSessionRowView({
    session,
    inventory,
    hostStatus: host.status,
  });
  const { tab, status, originalTabClosed, title, showState } = view;
  const viewTabId = useEpicViewTabId();
  const { hostId, sessionId } = session;
  const tabId = tab?.tabId;
  const dragData = useMemo<EpicCanvasBrowserTileDragData | null>(
    () =>
      containerId === null || viewTabId === null || tabId === undefined
        ? null
        : {
            kind: BROWSER_TILE_DND_TYPE,
            epicId: containerId,
            viewTabId,
            tile: makeBrowserSessionTileRef({ hostId, sessionId, tabId }),
          },
    [containerId, hostId, sessionId, tabId, viewTabId],
  );
  const { setNodeRef, onPointerDown, cursorClass } =
    usePointerDragSource(dragData);

  return (
    <div
      data-chat-find-unit={findUnitId}
      className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-ui-sm"
    >
      <Globe2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate">
          Browser · {session.profile === "primary" ? "Primary" : "Isolated"}
          {title ? (
            <span className="text-muted-foreground"> · {title}</span>
          ) : null}
        </div>
        <div className="truncate text-ui-xs text-muted-foreground">
          {hostLabelAtSentenceStart(host.hostLabel)}
          {originalTabClosed ? " · Original tab closed" : null}
          {showState && status !== null ? ` · ${status}` : null}
        </div>
      </div>
      {showState && inEpicSession && containerId !== null ? (
        <Button
          ref={setNodeRef}
          onPointerDown={onPointerDown}
          type="button"
          variant="ghost"
          size="sm"
          className={cursorClass ?? undefined}
          disabled={tab === undefined}
          onClick={() => {
            if (tab === undefined) return;
            openTile(
              tileIntent(
                makeBrowserSessionTileRef({
                  hostId: session.hostId,
                  sessionId: session.sessionId,
                  tabId: tab.tabId,
                }),
                { epicId: containerId },
                "explicit",
                "direct_ui",
              ),
              "user",
            );
          }}
        >
          Open browser <ArrowUpRight aria-hidden className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
