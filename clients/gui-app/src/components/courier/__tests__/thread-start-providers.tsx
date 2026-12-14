import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ThreadStartTileContext,
  type ThreadStartTile,
} from "@/components/courier/thread-start-tile-context";

/** A tile's providers: the app's query client and the tile the thread is drawn in. */
export function ThreadStartProviders(props: {
  readonly queryClient: QueryClient;
  readonly tile: ThreadStartTile;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <ThreadStartTileContext value={props.tile}>
        {props.children}
      </ThreadStartTileContext>
    </QueryClientProvider>
  );
}
