import { useChatTitleOwner } from "@/lib/chats/chat-open-expectations";
import type { ReactNode } from "react";
import {
  TabIcon,
  WorkerTabIcon,
} from "@/components/epic-canvas/canvas/tab-strip";
import { useChatFirstPaintTitle } from "@/components/epic-canvas/canvas/use-saved-tile-label";
import { tileChatIdentity } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-mark-icon";
import {
  terminalTabDisplayTitle,
  terminalTabUsesLegacyReads,
  useTerminalTabControl,
  type TerminalTabControl,
} from "@/components/epic-canvas/canvas/use-terminal-tab-control";
import {
  useBrowserTabPresentation,
  type BrowserTabPresentation,
} from "@/components/epic-canvas/canvas/browser-tab-presentation";
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import { useConversationTabTitle } from "@/components/epic-canvas/canvas/use-conversation-tab-title";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import {
  useEpicTabDisplayTitle,
  useEpicLiveArtifactTitleGenerating,
} from "@/lib/epic-selectors";
import type {
  BrowserSessionTileRef,
  EpicCanvasTileRef,
  EpicTerminalRef,
} from "@/stores/epics/canvas/types";

/** What names a tile on a phone: its live icon and its display title. */
export interface MobileTileLabelParts {
  readonly icon: ReactNode;
  readonly title: string;
  readonly titlePending: boolean;
  readonly saveableTitle: string;
  /**
   * What the title leaves out: a browser's address, or the program running in
   * a terminal the person named; `null` for every other tile.
   */
  readonly detail: string | null;
  /** A terminal's host authority, for renaming it; `null` for every other tile. */
  readonly terminalControl: TerminalTabControl | null;
  /**
   * The bound host's client for a terminal on a host without the plain verbs,
   * for its legacy rename; `null` otherwise.
   */
  readonly terminalHostClient: HostClient<HostRpcRegistry> | null;
}

interface MobileTileLabelProps {
  readonly epicId: string;
  readonly tile: EpicCanvasTileRef;
  readonly children: (label: MobileTileLabelParts) => ReactNode;
}

/**
 * Resolves a tile's icon and title with the desktop tab strip's own resolution
 * (`TabIcon`, `useConversationTabTitle`, `useEpicTabDisplayTitle`), a terminal's
 * through its bound host so
 * it shows the live host title rather than the stored name, and a browser's
 * from its page, and hands them to `children`.
 */
export function MobileTileLabel(props: MobileTileLabelProps): ReactNode {
  return (
    <ChatsAheadScope>
      <TileLabel {...props} />
    </ChatsAheadScope>
  );
}

function TileLabel(props: MobileTileLabelProps): ReactNode {
  const { tile } = props;
  if (tile.type === "browser-session") {
    return <BrowserTileLabel {...props} tile={tile} />;
  }
  if (tile.type === "terminal") {
    // The terminal control resolves its authority through the tab-scoped host
    // (`useTabHostId`), exactly as the desktop strip's `TerminalTabItem` does,
    // and a label sits outside every tile's own provider - so it binds one
    // itself. Without it the label throws above the tile's error boundary, and
    // every reload re-selects the same terminal tile and throws again.
    return (
      <TabHostProvider hostId={tile.hostId}>
        <TerminalTileLabel {...props} tile={tile} />
      </TabHostProvider>
    );
  }
  return (
    <TileLabelBody
      epicId={props.epicId}
      tile={tile}
      browserPresentation={null}
      terminalControl={null}
    >
      {props.children}
    </TileLabelBody>
  );
}

/**
 * A terminal's title goes through its host authority, as the tab strip's does:
 * the plain verbs on a capable host, the legacy `terminal.list` only on a host
 * without them (the Automations host serves the plain verbs alone).
 */
function TerminalTileLabel(
  props: Omit<MobileTileLabelProps, "tile"> & {
    readonly tile: EpicTerminalRef;
  },
): ReactNode {
  const terminalControl = useTerminalTabControl(props.epicId, props.tile);
  return (
    <TileLabelBody
      epicId={props.epicId}
      tile={props.tile}
      browserPresentation={null}
      terminalControl={terminalControl}
    >
      {props.children}
    </TileLabelBody>
  );
}

function BrowserTileLabel(
  props: Omit<MobileTileLabelProps, "tile"> & {
    readonly tile: BrowserSessionTileRef;
  },
): ReactNode {
  const browserPresentation = useBrowserTabPresentation(
    props.tile,
    props.epicId,
  );
  return (
    <TileLabelBody
      epicId={props.epicId}
      tile={props.tile}
      browserPresentation={browserPresentation}
      terminalControl={null}
    >
      {props.children}
    </TileLabelBody>
  );
}

function TileLabelBody(props: {
  readonly epicId: string;
  readonly tile: EpicCanvasTileRef;
  readonly browserPresentation: BrowserTabPresentation | null;
  readonly terminalControl: TerminalTabControl | null;
  readonly children: (label: MobileTileLabelParts) => ReactNode;
}): ReactNode {
  const { epicId, tile, browserPresentation, terminalControl } = props;
  const isTerminal = tile.type === "terminal";
  // Terminal titles resolve against the tab's bound host; `null` for every
  // other kind (mirrors the tab strip). `useHostClientForHostId(null)` returns
  // the DEFAULT client, so the non-terminal branch must pass null explicitly.
  const resolvedHostClient = useHostClientForHostId(
    isTerminal ? tile.hostId : null,
  );
  // The legacy reads only for a host without the plain verbs, as the tab strip.
  const terminalHostClient =
    isTerminal && terminalTabUsesLegacyReads(terminalControl)
      ? resolvedHostClient
      : null;
  const titleOwner = useChatTitleOwner(
    tile.type === "chat"
      ? { epicId, chatId: tile.id, hostId: tile.hostId }
      : null,
    tile.instanceId,
    tile.type === "chat" ? tile.ownerUserId : undefined,
  );
  const fallbackDisplayTitle = useEpicTabDisplayTitle(
    {
      id: tile.id,
      name: tile.name,
      type: tile.type,
      hostId: tile.hostId,
      titleOwner,
    },
    epicId,
    terminalHostClient,
  );
  // A thread is named as the desktop's tab names it: "New thread" until a
  // message names it.
  const conversationTitle = useConversationTabTitle(tile);
  const titleGenerationPending = useEpicLiveArtifactTitleGenerating(
    tile.type === "chat" ? tile.id : null,
    epicId,
    tile.hostId,
  );
  const resolvedTitle =
    browserPresentation?.title ??
    terminalTabDisplayTitle(
      terminalControl,
      conversationTitle ?? fallbackDisplayTitle.display,
    );
  const firstPaint = useChatFirstPaintTitle(
    epicId,
    tile,
    resolvedTitle,
    titleOwner.withheld ? "withheld" : "live",
  );
  return props.children({
    icon: (
      <MobileTileIcon
        epicId={epicId}
        tile={tile}
        icon={
          <TabIcon
            epicId={epicId}
            tab={tile}
            titleGenerationPending={titleGenerationPending}
            browserPresentation={browserPresentation}
          />
        }
        worker={
          <WorkerTabIcon
            epicId={epicId}
            tab={tile}
            titleGenerationPending={titleGenerationPending}
          />
        }
      />
    ),
    title: firstPaint.title,
    titlePending: firstPaint.pending,
    saveableTitle: conversationTitle ?? fallbackDisplayTitle.saveable,
    detail:
      browserPresentation === null
        ? (terminalControl?.hiddenProcessName ?? null)
        : browserAddress(browserPresentation.url),
    terminalControl,
    terminalHostClient,
  });
}

/**
 * A page's address, short enough to sit beside its title: host and path, no
 * scheme.
 */
function browserAddress(url: string): string | null {
  const parsed = parseHttpUrl(url);
  if (parsed === null) return null;
  return parsed.pathname === "/" ? parsed.host : parsed.host + parsed.pathname;
}

/**
 * A tile's icon wherever the phone names it, the header and the tile bar's
 * row alike, as every tab surface draws it: an agent the worker mark over its
 * status, a task's bot its mascot and a thread the thread mark; any other tile
 * its tab's own icon.
 */
function MobileTileIcon(props: {
  readonly epicId: string;
  readonly tile: EpicCanvasTileRef;
  readonly icon: ReactNode;
  readonly worker: ReactNode;
}): ReactNode {
  const chat = tileChatIdentity(props.tile);
  if (chat === null) return props.icon;
  return (
    <TaskChatTabIcon
      epicId={props.epicId}
      tab={chat}
      tile={props.tile}
      thread={null}
      worker={props.worker}
      fallback={props.icon}
    />
  );
}
