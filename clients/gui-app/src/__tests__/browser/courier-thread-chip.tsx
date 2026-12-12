import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierThreadChip } from "@/components/courier/courier-thread-chips";
import { publishCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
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
 * A THREAD'S CHIP UNDER A BUBBLE, in real Chrome.
 *
 * The real `CourierThreadChip` as a bot's bubble carries it: the thread's
 * title and message count, then, on its last line, who wrote last (here the
 * bot), what, and when. `?name=long` gives the bot a name of about sixty
 * characters, as bots named by their generated title can have.
 */
const EPIC_ID = "thread-chip-epic";
const HOST_ID = "thread-chip-host";
const OWNER_ID = "thread-chip-owner";
// Pin a local single-digit hour so `courierClockLabel(NOW - 50_000)` renders
// a stable width ("9:29 AM") regardless of wall-clock hour or host timezone.
const NOW = new Date(2026, 0, 15, 9, 30, 0).getTime();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-thread-chip",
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

const LONG_NAME =
  "Review the migration of the billing service to the new payments provider";
const NAME =
  new URLSearchParams(window.location.search).get("name") === "long"
    ? LONG_NAME
    : "Release helper";
const BOT_ID = "thread-chip-bot";
const THREAD_ID = "thread-chip-thread";
const ANCHOR_ID = "thread-chip-anchor";

const CHATS = [
  chatProjection(BOT_ID, {
    title: NAME,
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
  chatProjection(THREAD_ID, {
    title: "Check the rollout plan",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    threadOf: BOT_ID,
    anchorMessageId: ANCHOR_ID,
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
  }),
];

SESSION.store.setState({
  chats: {
    allIds: CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
  },
});
publishCourierThreadSummary(
  { hostId: HOST_ID, chatId: THREAD_ID },
  {
    count: 3,
    hasHistory: true,
    newest: {
      author: "bot",
      sender: null,
      text: "The rollout plan looks right to me.",
      at: NOW - 50_000,
    },
  },
);

export function ChipFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <div className="flex h-safe-dvh w-full flex-col gap-2 bg-background p-4 text-foreground">
          <CourierThreadChip
            scope={{
              taskId: EPIC_ID,
              chatId: BOT_ID,
              hostId: HOST_ID,
              botChatId: BOT_ID,
              botName: NAME,
              botTitle: NAME,
              canCreateThread: true,
            }}
            anchorId={ANCHOR_ID}
            anchorText="Check the rollout plan"
            align="start"
          />
        </div>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <ChipFixture />);
