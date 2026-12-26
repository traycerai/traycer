import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ThreadStartTile } from "@/components/courier/thread-start-tile-context";
import { ThreadStartTileScope } from "@/components/courier/thread-start-tile-scope";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";

/** A tile's providers: the app's query client and the tile the thread is drawn in. */
export function ThreadStartProviders(props: {
  readonly queryClient: QueryClient;
  readonly taskId: string;
  readonly chatId: string;
  readonly tile: ThreadStartTile;
  readonly visible: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <PaneVisibilityContext value={props.visible}>
        <ThreadStartTileScope
          taskId={props.taskId}
          chatId={props.chatId}
          tile={props.tile}
        >
          {props.children}
        </ThreadStartTileScope>
      </PaneVisibilityContext>
    </QueryClientProvider>
  );
}
