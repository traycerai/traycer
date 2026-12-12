import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  openFixtureSession,
} from "./chat-tree-fixture-session";

/**
 * What the bot's "Working with N agents" fixture pages share: one task whose
 * session holds a bot and the one agent it started, and the activity store
 * reporting that agent working. Each page draws its own tree over it.
 */
export const EPIC_ID = "working-line-epic";
export const HOST_ID = "working-line-host";
export const BOT_ID = "working-line-bot";
export const AGENT_ID = "working-line-agent";
const OWNER_ID = "working-line-owner";

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
export const runnerHost = createFixtureRunnerHost();
export const messengerFactory = createFixtureMessengerFactory({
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

export const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

/** Seeds the bot, its agent, and the agent's `doing` line in the activity store. */
export function seedWorkingLine(doing: string): void {
  SESSION.store.setState({
    chats: {
      allIds: [BOT_ID, AGENT_ID],
      byId: {
        [BOT_ID]: chatProjection(BOT_ID, {
          title: "Release helper",
          hostId: HOST_ID,
          userId: OWNER_ID,
          chatKind: "bot",
          // Made after this device first ran this build, so it shows the
          // conversation until a view is chosen.
          createdAt: Date.now() + 86_400_000,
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
                doing: new Map([[AGENT_ID, doing]]),
              },
            ],
          ]),
          stateFrameSeenThisEpoch: true,
          settled: true,
        },
      ],
    ]),
  });
}
