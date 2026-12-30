import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "@tanstack/react-router";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { ChatDraftTile } from "@/components/epic-canvas/renderers/chat-draft-tile";
import { TileHostBinding } from "@/components/epic-canvas/renderers/tile-host-binding";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import {
  useFrontBotChatId,
  useOpenTaskBots,
} from "@/components/task-bots/task-panel/use-task-bots";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostBinding } from "@/lib/host";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { EPIC_ID, HOST_ID, OPEN_SESSION, USER } from "./new-bot-chat-support";

/** Holds the page back until the computer's client knows who is asking. */
export function RequestContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture", user: USER }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

/** Reads and writes the task through its computer, as an open task does. */
export function SessionHostClient(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <EpicSessionHostClientContext value={useHostClientForHostId(HOST_ID)}>
      {props.children}
    </EpicSessionHostClientContext>
  );
}

/** The tab the pane shows: the draft's, then the chat's in its place. */
export function ShownTile(props: { readonly viewTabId: string }): ReactNode {
  const { viewTabId } = props;
  const canvas = useEpicCanvasStore((state) => state.canvasByTabId[viewTabId]);
  if (canvas === undefined || canvas.root?.kind !== "pane") return null;
  const pane = canvas.root;
  const node =
    pane.activeTabId === null
      ? undefined
      : canvas.tilesByInstanceId[pane.activeTabId];
  if (node === undefined) return null;
  if (node.type === "chat-draft")
    return (
      <TileHostBinding node={node}>
        {(hostId) => (
          <TabHostProvider hostId={hostId}>
            <ChatDraftTile node={node} epicId={EPIC_ID} isActive />
          </TabHostProvider>
        )}
      </TileHostBinding>
    );
  return (
    <TileSurfaceSlot
      node={node}
      epicId={EPIC_ID}
      paneId={pane.id}
      viewTabId={viewTabId}
      tabSelected
      canvasPaneActive
    />
  );
}

/** The task's Bots list, as its column draws it. */
export function BotsList(props: { readonly viewTabId: string }): ReactNode {
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={props.viewTabId}
      sessionHostId={HOST_ID}
      bots={useOpenTaskBots(EPIC_ID)}
      frontBotId={useFrontBotChatId(props.viewTabId)}
    />
  );
}

/** The task as its tab shows it: the Bots list beside the pane's tile. */
export function TaskView(): ReactNode {
  const { tabId } = useParams({ from: "/epics/$epicId/$tabId" });
  return <TaskPage tabId={tabId} beside={null} />;
}

export function TaskPage(props: {
  readonly tabId: string;
  /** What the task's surface draws beside its page. */
  readonly beside: ReactNode;
}): ReactNode {
  const { tabId } = props;
  return (
    <EpicSessionContext value={OPEN_SESSION}>
      <TabHostProvider hostId={HOST_ID}>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <EpicViewTabContext value={tabId}>
            <div
              data-task-view
              className="task-ground-scope canvas-token-scope relative flex h-safe-dvh w-full bg-canvas text-foreground"
            >
              <aside className="w-1/4 overflow-y-auto px-2 max-md:hidden">
                <BotsList viewTabId={tabId} />
              </aside>
              <div className="relative h-full min-w-0 flex-1">
                <ShownTile viewTabId={tabId} />
              </div>
            </div>
            {props.beside}
          </EpicViewTabContext>
        </SnapshotLoadingProvider>
      </TabHostProvider>
    </EpicSessionContext>
  );
}
