/**
 * Canvas tile-kind render registry.
 *
 * Maps every `TileKindId` to a renderer typed against that kind's own ref
 * (`{ [K in TileKindId]: TileRenderer<TileKindToRefMap[K]> }`), so a
 * missing kind fails the build and each renderer receives a correctly
 * narrowed `node`. `renderTile` is the single dispatch point - there is
 * no per-kind branching outside this table.
 */
import type { ReactNode } from "react";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { SandboxVerbGesture } from "@traycer/protocol/host/sandbox-control";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";
import { SandboxWakeOnTileOpen } from "@/components/hosts/sandbox-wake-on-tile-open";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  isWorkspaceFileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import type { TileKindToRefMap } from "@/stores/epics/canvas/tile-kind-types";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { CanvasTileErrorBoundary } from "./tile-error-boundary";
import { BrowserSessionsHostBoundary } from "./browser-sessions-provider";
import { BrowserSessionTile } from "./browser-session-tile";
import { ChatTile } from "./chat-tile";
import { ObjectArtifactTile } from "./object-artifact-tile";
import { ReviewTile } from "./review-tile";
import { SpecTile } from "./spec-tile";
import { StoryTile } from "./story-tile";
import { TerminalTile } from "./terminal-tile";
import { TicketTile } from "./ticket-tile";
import { WorkspaceFileTile } from "./workspace-file-tile";
import { GitDiffTile } from "./git-diff-tile";
import { SnapshotDiffTile } from "./snapshot-diff-tile";
import { ManagedCommandOutputTile } from "./managed-command-output-tile";
import { CommGraphTile } from "./comm-graph-tile";
import { TaskDashboardTile } from "@/components/factory-dashboard/task-dashboard-dialog";
import { BotsDepthView } from "@/components/task-bots/bots-depth/bots-depth-view";
import { DeletedArtifactsTile } from "./deleted-artifacts-tile";
import { AgentConversationTile } from "@/components/agent-conversation/agent-conversation-tile";
import { OutsideActivityTile } from "@/components/courier/outside-activity-tile";
import { ChatDraftTile } from "./chat-draft-tile";
import { ChatOpeningTile } from "./chat-opening-tile";
import { PublishedChatTile } from "./published-chat-tile";
import { PrDetailTile } from "./pr-detail-tile";
import { PrDiffTile } from "./pr-diff-tile";
import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { SimulatorTile } from "@/components/simulator-tile/simulator-tile";
import { HostTeamPeopleProvider } from "@/hooks/identity/use-host-team-people";
import { TileHostBinding } from "./tile-host-binding";
import { ReturnToVideoTileProvider } from "./return-to-video-tile-provider";

export interface TileRenderArgs<R extends EpicCanvasTileRef> {
  readonly node: R;
  readonly viewTabId: string;
  readonly tileId: string;
  /** Epic that owns this tile's tab. Needed by the blank tile's inline opener. */
  readonly epicId: string;
  readonly isActive: boolean;
}

type TileRenderer<R extends EpicCanvasTileRef> = (
  args: TileRenderArgs<R>,
) => ReactNode;

type TileRendererRegistry = {
  readonly [K in TileKindId]: TileRenderer<TileKindToRefMap[K]>;
};

const TILE_RENDERERS: TileRendererRegistry = {
  chat: ({ node, viewTabId, tileId, isActive }) => (
    <ChatTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      isActive={isActive}
    />
  ),
  html: ({ node, epicId }) => (
    <ObjectArtifactTile key={node.instanceId} node={node} epicId={epicId} />
  ),
  canvas: ({ node, epicId }) => (
    <ObjectArtifactTile key={node.instanceId} node={node} epicId={epicId} />
  ),
  file: ({ node, epicId }) => (
    <ObjectArtifactTile key={node.instanceId} node={node} epicId={epicId} />
  ),
  spec: ({ node, viewTabId, tileId, isActive }) => (
    <SpecTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      isActive={isActive}
    />
  ),
  ticket: ({ node, viewTabId, tileId, isActive }) => (
    <TicketTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      isActive={isActive}
    />
  ),
  story: ({ node, viewTabId, tileId, isActive }) => (
    <StoryTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      isActive={isActive}
    />
  ),
  review: ({ node, viewTabId, tileId, isActive }) => (
    <ReviewTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      isActive={isActive}
    />
  ),
  terminal: ({ node, viewTabId, tileId, isActive }) => (
    <TerminalTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      isActive={isActive}
    />
  ),
  "browser-session": ({ node, viewTabId, tileId, epicId, isActive }) => (
    <BrowserSessionTile
      node={node}
      viewTabId={viewTabId}
      paneId={tileId}
      epicId={epicId}
      isActive={isActive}
    />
  ),
  "workspace-file": ({ node, viewTabId, isActive }) => (
    <WorkspaceFileTile node={node} viewTabId={viewTabId} isActive={isActive} />
  ),
  "git-diff": ({ node, viewTabId, tileId, isActive }) => (
    <GitDiffTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      isActive={isActive}
    />
  ),
  "snapshot-diff": ({ node, viewTabId }) => (
    <SnapshotDiffTile node={node} viewTabId={viewTabId} />
  ),
  "managed-command-output": ({ node, viewTabId, tileId, epicId }) => (
    <ManagedCommandOutputTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      epicId={epicId}
    />
  ),
  // Epic-scoped, not host-scoped: the tile fans a subscription out per host.
  // The surrounding `TabHostProvider` carries the ref's inert placeholder host
  // and this body never reads it.
  "comm-graph": ({ node, viewTabId }) => (
    <CommGraphTile node={node} viewTabId={viewTabId} />
  ),
  // Epic-scoped as the communication graph is: it reads the open task's chats.
  "bots-depth": ({ epicId, viewTabId }) => (
    <BotsDepthView epicId={epicId} viewTabId={viewTabId} />
  ),
  dashboard: ({ node, epicId, viewTabId }) => (
    <TaskDashboardTile node={node} epicId={epicId} viewTabId={viewTabId} />
  ),
  "deleted-artifacts": ({ node }) => <DeletedArtifactsTile node={node} />,
  // Epic-scoped like the communication graph, whose log it reads: the
  // surrounding `TabHostProvider` carries the ref's inert placeholder.
  "chat-draft": ({ node, epicId, isActive }) => (
    <ChatDraftTile node={node} epicId={epicId} isActive={isActive} />
  ),
  "chat-opening": ({ node, epicId, viewTabId, tileId, isActive }) => (
    <ChatOpeningTile
      key={node.instanceId}
      node={node}
      epicId={epicId}
      viewTabId={viewTabId}
      paneId={tileId}
      isActive={isActive}
    />
  ),
  "outside-activity": ({ node, viewTabId, epicId }) => (
    <OutsideActivityTile node={node} viewTabId={viewTabId} epicId={epicId} />
  ),
  "agent-conversation": ({ node, viewTabId, tileId, isActive }) => (
    <AgentConversationTile
      node={node}
      viewTabId={viewTabId}
      paneId={tileId}
      isActive={isActive}
    />
  ),
  // The ordinary chat surface fed from a published copy - see the tile's own
  // note. Bound, like every tile, to the tab's host: that host SERVES the cloud
  // read, and the chat's owning host is metadata the locked composer names.
  "published-chat": ({ node, epicId, viewTabId, tileId, isActive }) => (
    <PublishedChatTile
      node={node}
      epicId={epicId}
      viewTabId={viewTabId}
      tileId={tileId}
      isActive={isActive}
    />
  ),
  "pr-detail": ({ node, epicId, viewTabId, isActive }) => (
    <PrDetailTile
      node={node}
      epicId={epicId}
      viewTabId={viewTabId}
      isActive={isActive}
    />
  ),
  "pr-diff": ({ node, epicId, viewTabId, isActive }) => (
    <PrDiffTile
      node={node}
      epicId={epicId}
      viewTabId={viewTabId}
      isActive={isActive}
    />
  ),
  simulator: ({ node, viewTabId, tileId, epicId }) => (
    <SimulatorTile
      node={node}
      viewTabId={viewTabId}
      tileId={tileId}
      epicId={epicId}
    />
  ),
  // A blank tab renders the inline opener until content replaces it.
  blank: ({ viewTabId, tileId, epicId, isActive }) => (
    <PaneOpener
      epicId={epicId}
      tabId={viewTabId}
      groupId={tileId}
      active={isActive}
    />
  ),
};

function tileRenderer<K extends TileKindId>(
  kind: K,
): TileRenderer<TileKindToRefMap[K]> {
  return TILE_RENDERERS[kind];
}

/**
 * Whether opening the tile leaves its sandbox asleep: a chat, which Traycer
 * cloud shows until something needs the sandbox. In a build without the cloud's
 * host only the sandbox can show it.
 */
function opensAsleep(node: EpicCanvasTileRef): boolean {
  return node.type === "chat" && readProcessHostRpcTierPlan().pool !== null;
}

/**
 * Whether the tile stays readable and usable while its sandbox is not awake: a
 * conversation, or the box that starts one. Each that sends to the sandbox says
 * its state in its own place.
 */
function staysOpenWhileAsleep(node: EpicCanvasTileRef): boolean {
  return (
    node.type === "chat" ||
    node.type === "chat-draft" ||
    node.type === "published-chat" ||
    node.type === "agent-conversation"
  );
}

/**
 * The gesture a tile's open wake is recorded under: Open terminal for a
 * terminal, Open files for a workspace file, none for any other tile.
 */
function tileWakeGesture(node: EpicCanvasTileRef): SandboxVerbGesture | null {
  if (node.type === "terminal") return "open-terminal";
  if (isWorkspaceFileRef(node)) return "open-files";
  return null;
}

/**
 * Render any canvas tile. Wraps the kind-specific body in
 * <TabHostProvider> so every tile reads its one host via useTabHostId(),
 * the host `TileHostBinding` resolves (a task record follows the server that
 * holds the task), and everything below takes that same host. It also wraps
 * the body in <LinkTargetProvider> so an in-app link opens on this
 * tile's own canvas tab, and in <BrowserSessionsHostBoundary> so tile
 * consumers read the tile host's sessions. Links use the Browsers panel pin
 * or serving local host first (BrowserOpenSessionsProvider), falling back
 * to the tile host. The boundary stays mounted across canvas host changes;
 * providers with the same coordinator key share one stream.
 *
 * `<ReturnToVideoTileProvider>` brings the tile back for a video in it that
 * leaves its floating picture-in-picture window.
 *
 * `<SandboxTileStateFrame>` carries the bound host's team disclosure. On a
 * sandbox host it greys a machine tile's last screen (a terminal, a file)
 * under the sandbox's state while frozen, asleep or waking. Conversations and
 * the New bot box say it themselves and stay interactive; personal hosts have
 * no lifecycle overlay.
 *
 * Accepted cost: the coordinator is acquired EAGERLY while the tile is
 * mounted if its transport is ready, or retained if it already exists - a lazy one would not be live at click time, so the first link
 * click would still fall out to the OS browser. A new coordinator is not created while its
 * transport is unavailable. Gating on reachability was rejected: stale or pending
 * reachability reintroduces exactly the first-click failure this closes.
 */
export function renderTile(args: TileRenderArgs<EpicCanvasTileRef>): ReactNode {
  return (
    <TileHostBinding node={args.node}>
      {(hostId) => renderBoundTile(args, hostId)}
    </TileHostBinding>
  );
}

function renderBoundTile(
  args: TileRenderArgs<EpicCanvasTileRef>,
  hostId: string,
): ReactNode {
  return (
    <TabHostProvider hostId={hostId}>
      {opensAsleep(args.node) ? null : (
        <SandboxWakeOnTileOpen
          hostId={hostId}
          instanceId={args.node.instanceId}
          gesture={tileWakeGesture(args.node)}
        />
      )}
      <BrowserSessionsHostBoundary
        hostId={hostId}
        scope={{ kind: "epic", epicId: args.epicId }}
      >
        <LinkTargetProvider epicId={args.epicId} viewTabId={args.viewTabId}>
          <TileFindScope
            node={args.node}
            viewTabId={args.viewTabId}
            tileId={args.tileId}
            epicId={args.epicId}
            isActive={args.isActive}
          >
            <TileMinimapScope tileInstanceId={args.node.instanceId}>
              <CanvasTileErrorBoundary node={args.node}>
                <SandboxTileStateFrame
                  staysOpen={staysOpenWhileAsleep(args.node)}
                >
                  <HostTeamPeopleProvider hostId={hostId}>
                    <ReturnToVideoTileProvider
                      epicId={args.epicId}
                      viewTabId={args.viewTabId}
                      paneId={args.tileId}
                      instanceId={args.node.instanceId}
                    >
                      {tileRenderer(args.node.type)(args)}
                    </ReturnToVideoTileProvider>
                  </HostTeamPeopleProvider>
                </SandboxTileStateFrame>
              </CanvasTileErrorBoundary>
            </TileMinimapScope>
          </TileFindScope>
        </LinkTargetProvider>
      </BrowserSessionsHostBoundary>
    </TabHostProvider>
  );
}
