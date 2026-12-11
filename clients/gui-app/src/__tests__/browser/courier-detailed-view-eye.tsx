import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { useEngagedMobileTileStore } from "@/stores/engaged-mobile-tile-store";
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

/**
 * THE DETAILED-VIEW EYE, in real Chrome.
 *
 * The real `CourierDetailedViewToggle` at the top right of a bot's chat, over
 * the person's right-aligned bubbles, as the chat tile draws it. `?engaged=1`
 * puts the bot's tile in the phone's engaged-tile store, as the phone's tile
 * view does for the chat its header is for; then, below the phone breakpoint,
 * the header's More carries the switch and the eye is not drawn.
 */
const EPIC_ID = "eye-epic";
const HOST_ID = "eye-host";
const OWNER_ID = "eye-owner";
const NOW = Date.now();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-detailed-view-eye",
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

const BOT_ID = "eye-bot";
const CHATS = [
  chatProjection(BOT_ID, {
    title: "Release helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
];

SESSION.store.setState({
  chats: {
    allIds: CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
  },
});

if (new URLSearchParams(window.location.search).get("engaged") === "1") {
  useEngagedMobileTileStore.setState({
    byTabId: new Map([
      [
        "eye-tab",
        taskChatTileRef({
          taskId: EPIC_ID,
          chatId: BOT_ID,
          name: "Release helper",
          ownerHostId: HOST_ID,
          ownerUserId: null,
          sessionHostId: HOST_ID,
        }),
      ],
    ]),
  });
}

export function EyeFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <div
          className="relative flex h-dvh w-full flex-col items-end gap-2 bg-background p-4 pt-4 text-foreground"
          data-testid="eye-chat"
        >
          <CourierDetailedViewToggle chatId={BOT_ID} hasMessages />
          <div className="mt-1 max-w-[86%] rounded-2xl bg-muted px-3 py-2 text-ui-sm">
            A bubble of the person's own, at the right edge of the column.
          </div>
        </div>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <EyeFixture />);
