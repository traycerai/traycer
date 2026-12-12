import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { setWorkingAgentsOpen } from "@/stores/task-bots/working-agents-open-store";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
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
const EPIC_ID = "working-line-epic";
const HOST_ID = "working-line-host";
const OWNER_ID = "working-line-owner";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-working-line",
  extra: {},
});

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

const BOT_ID = "working-line-bot";
const AGENT_ID = "working-line-agent";
const DOING =
  "Running the full integration suite against the staging database and waiting for the migration job to finish";

SESSION.store.setState({
  chats: {
    allIds: [BOT_ID, AGENT_ID],
    byId: {
      [BOT_ID]: chatProjection(BOT_ID, {
        title: "Release helper",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "bot",
      }),
      [AGENT_ID]: chatProjection(AGENT_ID, {
        title: "Integration tests",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "agent",
        parentId: BOT_ID,
      }),
    },
  },
});
useAgentActivityStore.setState({
  byHost: new Map([
    [
      HOST_ID,
      {
        servedBy: "local",
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [
            EPIC_ID,
            {
              ...EMPTY_EPIC_AGENT_ACTIVITY,
              working: new Set([AGENT_ID]),
              doing: new Map([[AGENT_ID, DOING]]),
            },
          ],
        ]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      },
    ],
  ]),
});
setWorkingAgentsOpen(BOT_ID, true);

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
              working
              agents={[
                {
                  id: AGENT_ID,
                  title: "Integration tests",
                  activity: "turn",
                  hostId: HOST_ID,
                },
              ]}
            />
          </div>
        </TabHostContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <WorkingLineFixture />);
