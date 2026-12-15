import type { ReactNode } from "react";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { setWorkingAgentsOpen } from "@/stores/task-bots/working-agents-open-store";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { mountFixturePage } from "./chat-tree-fixture-session";
import {
  AGENT_ID,
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  messengerFactory,
  queryClient,
  runnerHost,
  seedWorkingLine,
  SESSION,
} from "./courier-working-line-seed";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * A BOT'S "WORKING WITH N AGENTS" LIST, in real Chrome.
 *
 * The real `CourierWorkingLine` above a bot's message box, its list of working
 * agents open: one agent whose host reports a long line for the tool it is
 * running. With a mouse the line is truncated and its tooltip holds the rest;
 * on touch, where the tooltip cannot open, it wraps.
 */
const DOING =
  "Running the full integration suite against the staging database and waiting for the migration job to finish";
seedWorkingLine(DOING);
setWorkingAgentsOpen(EPIC_ID, BOT_ID, true);

export function WorkingLineFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <TabHostContext value={HOST_ID}>
          <div className="flex h-safe-dvh w-full flex-col justify-end bg-background p-4 text-foreground">
            <CourierWorkingLine
              epicId={EPIC_ID}
              chatId={BOT_ID}
              self={{
                id: BOT_ID,
                title: "Bot",
                activity: "turn",
                hostId: HOST_ID,
              }}
              working
              stepShown
              stopTargets={[
                {
                  id: AGENT_ID,
                  title: "Integration tests",
                  activity: "turn",
                  hostId: HOST_ID,
                },
              ]}
              workers={{
                working: [
                  {
                    id: AGENT_ID,
                    title: "Integration tests",
                    hostId: HOST_ID,
                    updatedAt: 1,
                    harnessId: null,
                    pendingMove: false,
                    activity: "working",
                    failed: false,
                  },
                ],
                failed: [],
              }}
            />
          </div>
        </TabHostContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <WorkingLineFixture />);
