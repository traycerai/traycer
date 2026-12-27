import {
  panel,
  queryClient,
  tabId,
  EPIC_ID,
} from "./task-panel-bots-search-fixture";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TeammateTaskBotsContext } from "../use-teammate-task-bots";
import { useOpenTaskBots } from "../use-task-bots";

function Panel(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TeammateTaskBotsContext value={panel.teammates}>
      <TaskPanelDrawerContext value={panel.inDrawer ? () => undefined : null}>
        <TaskPanelBotsTab
          epicId={EPIC_ID}
          tabId={tabId}
          sessionHostId={panel.sessionHostId}
          bots={bots}
          frontBotId={null}
        />
      </TaskPanelDrawerContext>
    </TeammateTaskBotsContext>
  );
}

export function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TooltipsSuppressedProvider value={panel.tooltipsSuppressed}>
          <EpicSessionContext.Provider value={handle}>
            <EpicSessionHostClientContext.Provider value={panel.sessionClient}>
              <EpicViewTabContext.Provider value={tabId}>
                {props.children}
              </EpicViewTabContext.Provider>
            </EpicSessionHostClientContext.Provider>
          </EpicSessionContext.Provider>
        </TooltipsSuppressedProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export function SearchPanel(): ReactNode {
  return (
    <Providers>
      <Panel />
    </Providers>
  );
}
