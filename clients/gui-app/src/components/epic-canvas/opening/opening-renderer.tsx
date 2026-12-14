import { ReviewOpeningSurface } from "../renderers/review-opening";
import { use } from "react";
import { TaskPresentationContext } from "@/lib/registries/task-presentation";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { TileFindScope } from "../tile-find/tile-find-scope";
import { TileMinimapScope } from "../tile-minimap/tile-minimap-scope";
import { ChatOpeningSurface } from "../renderers/chat-opening-surface";
import { FrameOpeningSurface } from "../renderers/frame-opening-surface";
import { MachineOpeningSurface } from "../renderers/machine-opening-surface";
import { RecordOpeningSurface } from "../renderers/record-opening-surface";
import type { SelectedPaneProps } from "./selected-pane";

function useTaskReady(epicId: string) {
  const task = use(TaskPresentationContext);
  const handle = useMaybeOpenEpicHandle();
  return task?.ready === true && handle?.epicId === epicId;
}

function SelectedSurface(props: SelectedPaneProps) {
  const { node } = props;
  const ready = useTaskReady(props.epicId);
  switch (node.type) {
    case "chat":
    case "published-chat":
      return <ChatOpeningSurface {...props} node={node} />;
    case "browser-session":
    case "simulator":
      return <FrameOpeningSurface {...props} node={node} />;
    case "git-diff":
    case "pr-detail":
    case "pr-diff":
      return ready ? <ReviewOpeningSurface {...props} node={node} /> : null;
    case "workspace-file":
    case "snapshot-diff":
      return (
        <MachineOpeningSurface
          {...props}
          node={node}
          authoritative={ready ? props.authoritative : null}
        />
      );
    case "terminal":
    case "managed-command-output":
      return <MachineOpeningSurface {...props} node={node} />;
    default:
      return <RecordOpeningSurface {...props} />;
  }
}

export function SelectedPane(props: SelectedPaneProps) {
  return (
    <LinkTargetProvider epicId={props.epicId} viewTabId={props.viewTabId}>
      <TileFindScope
        node={props.node}
        viewTabId={props.viewTabId}
        tileId={props.tileId}
        epicId={props.epicId}
        isActive={props.phase === "live" && props.isActive}
      >
        <TileMinimapScope tileInstanceId={props.node.instanceId}>
          <SelectedSurface {...props} />
        </TileMinimapScope>
      </TileFindScope>
    </LinkTargetProvider>
  );
}
