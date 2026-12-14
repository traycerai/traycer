import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierReplyBar } from "@/components/courier/courier-reply-bar";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { setCourierReply } from "@/stores/courier/courier-reply-store";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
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
 * A THREAD'S HEADER, in real Chrome.
 *
 * The real `CourierThreadHeader` over a thread of a bot, as the thread's tile
 * draws it above the conversation. `?name=long` gives the bot a name of about
 * sixty characters, as bots named by their generated title can have; the
 * default is a short one. The thread has messages, so its Detailed view eye
 * shows at the row's right end; `?detailed=1` puts the thread in Detailed view,
 * where the eye is the labelled pill. `?reply=1` also draws the message box's reply bar, with a quote to cancel.
 */
const EPIC_ID = "thread-header-epic";
const HOST_ID = "thread-header-host";
const OWNER_ID = "thread-header-owner";
const NOW = Date.now();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-thread-header",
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

const CHATS = [
  chatProjection("thread-header-bot", {
    title: NAME,
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
  chatProjection("thread-header-thread", {
    title: "Check the rollout plan",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    threadOf: "thread-header-bot",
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

if (new URLSearchParams(window.location.search).get("detailed") === "1") {
  setCourierDetailedView("thread-header-thread", true);
}

/** `?width=240`: the header in a box that wide, as in a narrow split. */
const WIDTH_PARAM = new URLSearchParams(window.location.search).get("width");
const WIDTH = WIDTH_PARAM === null ? null : Number(WIDTH_PARAM);

const REPLY = new URLSearchParams(window.location.search).get("reply") === "1";
if (REPLY) {
  setCourierReply(
    { hostId: HOST_ID, chatId: "thread-header-thread" },
    {
      author: "Release helper",
      text: "The rollout plan looks right to me.",
      quoted: { kind: "block", blockId: "rollout-plan-send" },
    },
  );
}

export function HeaderFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <div className="flex h-safe-dvh w-full flex-col bg-background text-foreground">
          <div style={WIDTH === null ? undefined : { width: `${WIDTH}px` }}>
            <CourierThreadHeader
              taskId={EPIC_ID}
              chatId="thread-header-thread"
              sessionHostId={HOST_ID}
              owner={{ hostId: HOST_ID, userId: OWNER_ID }}
              instanceId="thread-header-tile"
            />
          </div>
          {REPLY ? (
            <div className="p-4">
              <CourierReplyBar hostId={HOST_ID} chatId="thread-header-thread" />
            </div>
          ) : null}
        </div>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <HeaderFixture />);
