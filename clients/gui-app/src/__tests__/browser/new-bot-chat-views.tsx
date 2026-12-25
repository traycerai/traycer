import { useEffect, useState, type ReactNode } from "react";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { ChatDraftTile } from "@/components/epic-canvas/renderers/chat-draft-tile";
import { TileHostBinding } from "@/components/epic-canvas/renderers/tile-host-binding";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import {
  useFrontBotChatId,
  useOpenTaskBots,
} from "@/components/task-bots/task-panel/use-task-bots";
import { useHostBinding } from "@/lib/host";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { EPIC_ID, HOST_ID, USER } from "./new-bot-chat-support";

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
