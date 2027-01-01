import type { ReactNode } from "react";
import { useChatTileHostLabel } from "@/components/epic-canvas/renderers/use-chat-tile-host-label";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";

/** What sending costs on a computer whose Traycer drops a message's comments. */
export function EditLosesCommentsNotice(props: {
  readonly hostId: string;
}): ReactNode {
  const reachability = useHostReachability(props.hostId);
  const name = useChatTileHostLabel(reachability, props.hostId);
  return (
    <p className="m-0 w-full text-ui-xs text-muted-foreground">
      {`Sending this removes the comments. To keep them, update Traycer on ${name ?? "the chat's computer"}.`}
    </p>
  );
}
