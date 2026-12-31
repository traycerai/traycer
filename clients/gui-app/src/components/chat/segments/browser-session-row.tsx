import { ArrowUpRight, Globe2 } from "lucide-react";
import type { BrowserSessionReference } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  BrowserSessionInfo,
  BrowserTabInfo,
} from "@traycer/protocol/host/browser/contracts";
import { useEffect, useMemo, useState } from "react";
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

interface BrowserPress {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly pointerId: number | null;
}

// DnD reads the latest data when movement starts. Keep the same live tab
// through that interval and the click following release, even if the bot
// works in another tab. A drag or release elsewhere might never click.
function useBrowserPress() {
  const [press, setPress] = useState<BrowserPress | null>(null);
  useEffect(() => {
    if (!press) return;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let frame: number | undefined;
    const cancel = () => setPress(null);
    const afterRelease = () => {
      frame = window.requestAnimationFrame(cancel);
    };
    if (press.pointerId === null) {
      window.addEventListener(
        "keyup",
        (event) => {
          if (event.key === " ") afterRelease();
        },
        options,
      );
    } else {
      window.addEventListener(
        "pointerup",
        (event) => {
          if (event.pointerId === press.pointerId) afterRelease();
        },
        options,
      );
      window.addEventListener(
        "pointercancel",
        (event) => {
          if (event.pointerId === press.pointerId) cancel();
        },
        options,
      );
    }
    window.addEventListener("blur", cancel, { signal: controller.signal });
    return () => {
      controller.abort();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [press]);
  return [press, setPress] as const;
}

interface BrowserSessionRowView {
  readonly showState: boolean;
  readonly tab: BrowserTabInfo | undefined;
  readonly status: string | null;
  readonly lastPageClosed: boolean;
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
    return loading ? null : "Browser unavailable";
  }
  if (tab === undefined) {
    return liveSession?.tabs.some((item) => item.status === "closing")
      ? "Closing…"
      : "Closed";
  }
  return null;
}

function useBrowserSessionRowView(args: {
  readonly press: BrowserPress | null;
  readonly session: BrowserSessionReference;
  readonly inventory: BrowserSessionsState;
  readonly hostStatus: HostReachabilityStatus;
}): BrowserSessionRowView {
  const { session, inventory, hostStatus, press } = args;
  const ready = hasReadyBrowserSessionInventory(session, inventory, hostStatus);
  const liveSession = ready
    ? inventory.items.find((item) => item.sessionId === session.sessionId)
    : undefined;
  const availableTabs =
    liveSession?.tabs.filter((tab) => tab.status !== "closing") ?? [];
  const recorded = availableTabs.find((item) => item.tabId === session.tabId);
  let tab: BrowserTabInfo | undefined;
  if (press === null) {
    tab = recorded ?? availableTabs.at(0);
  } else if (
    press.hostId === session.hostId &&
    press.sessionId === session.sessionId
  ) {
    tab = availableTabs.find((item) => item.tabId === press.tabId);
  }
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
    lastPageClosed: tab !== undefined && recorded === undefined,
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
  const [press, setPress] = useBrowserPress();
  const view = useBrowserSessionRowView({
    press,
    session,
    inventory,
    hostStatus: host.status,
  });
  const { tab, showState } = view;
  const inCanvas = inEpicSession && containerId !== null;
  const canOpen = inCanvas && tab !== undefined;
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
      <BrowserSessionLabel
        session={session}
        view={view}
        computer={hostLabelAtSentenceStart(host.hostLabel)}
      />
      {showState ? (
        <Button
          ref={setNodeRef}
          onPointerDown={(event) => {
            if (!tab || !event.isPrimary || event.button !== 0) return;
            setPress({
              hostId,
              sessionId,
              tabId: tab.tabId,
              pointerId: event.pointerId,
            });
            onPointerDown?.(event);
          }}
          onKeyDown={(event) => {
            if (tab && event.key === " " && !event.repeat) {
              setPress({
                hostId,
                sessionId,
                tabId: tab.tabId,
                pointerId: null,
              });
            }
          }}
          type="button"
          variant="ghost"
          size="sm"
          className={inCanvas ? (cursorClass ?? undefined) : "invisible"}
          disabled={!canOpen}
          onClick={() => {
            setPress(null);
            if (!canOpen) return;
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

function BrowserSessionLabel({
  session,
  view,
  computer,
}: {
  readonly session: BrowserSessionReference;
  readonly view: BrowserSessionRowView;
  readonly computer: string;
}) {
  const { tab, status, lastPageClosed, showState } = view;
  const profile = session.profile === "primary" ? "Primary" : "Isolated";
  const state = lastPageClosed ? "Last page closed" : status;
  return (
    <div className="min-w-0 flex-1">
      {showState ? (
        <>
          <div className="truncate">
            {tab ? `Browser · ${resolveTabTitle(tab)}` : "Browser"}
          </div>
          <div className="@container flex text-ui-xs text-muted-foreground">
            <span className="truncate">
              {state === null ? (
                `${profile} · ${computer}`
              ) : (
                <>
                  {profile}
                  <span className="hidden @min-[12rem]:inline">
                    {" "}
                    · {computer}
                  </span>
                </>
              )}
            </span>
            {state !== null ? (
              <span className="max-w-full shrink-0 truncate whitespace-pre">
                {" "}
                · {state}
              </span>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <div className="truncate">
            Browser · {profile}
            {session.title ? (
              <span className="text-muted-foreground"> · {session.title}</span>
            ) : null}
          </div>
          <div className="truncate text-ui-xs text-muted-foreground">
            {computer}
          </div>
        </>
      )}
    </div>
  );
}
