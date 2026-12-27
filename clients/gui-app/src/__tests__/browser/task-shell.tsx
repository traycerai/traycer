import { useState, type ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { createFixtureSessionHostClient } from "./chat-tree-fixture-session";
import type { ShellTask } from "./shell-task";

/** The task as the app draws it: its shell, with `children` as its chat's tile. */
export function TaskShell(props: {
  readonly task: ShellTask;
  readonly queryClient: QueryClient;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, tabId } = props.task;
  const [client] = useState(() =>
    createFixtureSessionHostClient({
      queryClient: props.queryClient,
      requestId: () => "task-shell",
      bearerToken: "fixture",
      handlers: {},
    }),
  );
  return (
    <EpicSessionHostClientContext value={client}>
      <EpicViewTabContext value={tabId}>
        <RootDndProvider>
          <div className="flex h-dvh w-full">
            <EpicShell epicId={epicId} tabId={tabId} />
            <StableTileSurfaceHost renderRecordBody={() => props.children} />
          </div>
        </RootDndProvider>
      </EpicViewTabContext>
    </EpicSessionHostClientContext>
  );
}
