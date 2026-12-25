import { useEffect, useState, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ThreadStart,
  ThreadStartMessage,
} from "@traycer/protocol/host/epic/thread-starts";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierReplyBar } from "@/components/courier/courier-reply-bar";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { setCourierReply } from "@/stores/courier/courier-reply-store";
import type { ThreadStartTile } from "@/components/courier/thread-start-tile-context";
import { ThreadStartTileScope } from "@/components/courier/thread-start-tile-scope";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A THREAD'S HEADER, in real Chrome.
 *
 * The real `CourierThreadHeader` over a thread of a bot, as the thread's tile
 * draws it above the conversation. `?name=long` gives the bot a name of about
 * sixty characters, as bots named by their generated title can have; the
 * default is a short one. The thread has messages, so its Detailed view eye
 * shows at the row's right end; `?detailed=1` puts the thread in Detailed view,
 * where the eye is the labelled pill. `?start=present|removed|unknown` makes the
 * thread start from a message, has the thread's computer answer that, and draws
 * the thread's opening line under the header, over the message `?message=bot|person`
 * says it started from; `?theme=dark` draws it dark. `?reply=1` also draws the message box's reply bar, with a quote to cancel.
 *
 * `?path=N` makes the thread one at level N: started from the bot at 1, else
 * from the thread above it, each started from the one before, so the header
 * names its path from the bot down. `?long=1` gives every thread a long title
 * and the thread it was started from a single unbroken word; `?archived=1`
 * archives the second thread from the top of the path; `?dir=rtl` lays the
 * page out right to left.
 */
const EPIC_ID = "thread-header-epic";
const HOST_ID = "thread-header-host";
const OWNER_ID = "thread-header-owner";
/** The tile the thread is drawn in, as a chat tile gives it to its header and opening line. */
const TILE: ThreadStartTile = {
  live: true,
  owner: { hostId: HOST_ID, userId: OWNER_ID },
  sessionHostId: HOST_ID,
};
const NOW = Date.now();

const queryClient = createPageQueryClient();
const PARAMS = new URLSearchParams(window.location.search);
const START_PARAM = PARAMS.get("start");
const START: ThreadStart | null =
  START_PARAM === "present" ||
  START_PARAM === "removed" ||
  START_PARAM === "unknown"
    ? START_PARAM
    : null;
/** `?message=bot|person`: the message the thread started from, by whom. */
const START_MESSAGES = new Map<string | null, ThreadStartMessage>([
  [
    "bot",
    {
      from: "bot",
      text: "The rollout plan is **ready**.\n\n- Tuesday: the invoices index\n- Wednesday: the payment worker",
    },
  ],
  ["person", { from: "person", text: "Can you check the rollout plan?" }],
]);
const START_MESSAGE = START_MESSAGES.get(PARAMS.get("message")) ?? null;
if (PARAMS.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");
const PATH_PARAM = PARAMS.get("path");
/** The level of the thread whose header names its path, or `null`. */
const PATH_LEVEL =
  PATH_PARAM === null ? null : Math.max(1, Math.floor(Number(PATH_PARAM)));
const LONG_TITLES = PARAMS.get("long") === "1";
const ARCHIVED = PARAMS.get("archived") === "1";
if (PARAMS.get("dir") === "rtl") document.documentElement.dir = "rtl";

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-thread-header",
  extra: {
    "epic.readThreadStarts": () => ({
      threads: [
        {
          chatId: "thread-header-thread",
          ownerUserId: OWNER_ID,
          start: START ?? "unknown",
          ...(START_MESSAGE === null ? {} : { message: START_MESSAGE }),
        },
      ],
    }),
  },
});

/** Gives the host runtime a signed-in viewer, which a thread's start read needs. */
function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => {
      setReady(true);
    });
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

function makeMeta(): EarlyMetaEpic {
  return {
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
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: makeMeta(),
});
handleHostIds.set(SESSION, HOST_ID);

const LONG_NAME =
  "Review the migration of the billing service to the new payments provider";
const NAME =
  new URLSearchParams(window.location.search).get("name") === "long"
    ? LONG_NAME
    : "Release helper";

const PATH_TITLES = [
  "When can the billing rollout start?",
  "Rollback steps for the payment worker",
  "Who signs off the rollback before Tuesday's release window?",
  "Draft the note to the on-call team about pausing the payment queue",
  "Check the payment queue drained before the rollback",
  "Tell finance the rollback window is confirmed",
];
const LONG_PATH_TITLES = [
  "When can the billing rollout start, given the invoices index still has to finish building first?",
  "Rollback steps for the payment worker, including replaying the paused jobs and checking for double charges",
  "Who signs off the rollback before Tuesday's release window, and who stands in if they are away?",
  "Draft the note to the on-call team about pausing the payment queue during Tuesday's release window",
  "Check the payment queue drained before the rollback starts and nothing was charged twice",
  "Tell finance the rollback window is confirmed and when the queue starts taking payments again",
];
const UNBROKEN_TITLE =
  "paymentworkerrollbackreplaypausedjobsandcheckfordoublecharges";

/** The title of the thread at `level` of the path, 1 being the bot's own. */
function pathTitle(level: number): string {
  const titles = LONG_TITLES ? LONG_PATH_TITLES : PATH_TITLES;
  if (LONG_TITLES && PATH_LEVEL !== null && level === PATH_LEVEL - 1) {
    return UNBROKEN_TITLE;
  }
  return titles[(level - 1) % titles.length];
}

/** The threads above the path's thread, from the bot's own down. */
const PATH_ABOVE = Array.from(
  { length: PATH_LEVEL === null ? 0 : PATH_LEVEL - 1 },
  (_unused, index) =>
    chatProjection(`thread-header-level-${String(index + 1)}`, {
      title: pathTitle(index + 1),
      hostId: HOST_ID,
      userId: OWNER_ID,
      chatKind: "thread",
      threadOf: "thread-header-bot",
      originThreadId:
        index === 0 ? null : `thread-header-level-${String(index)}`,
      createdAt: NOW - 110_000 + index,
      updatedAt: NOW - 55_000 + index,
      archivedAt: ARCHIVED && index === 1 ? NOW - 1_000 : null,
    }),
);

const CHATS = [
  chatProjection("thread-header-bot", {
    title: NAME,
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
  ...PATH_ABOVE,
  chatProjection("thread-header-thread", {
    title:
      PATH_LEVEL === null ? "Check the rollout plan" : pathTitle(PATH_LEVEL),
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    threadOf: "thread-header-bot",
    originThreadId: PATH_ABOVE.at(-1)?.id ?? null,
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
    ...(START === null
      ? {}
      : { anchorMessageId: "rollout-plan-send", anchorAt: NOW - 100_000 }),
  }),
];

SESSION.store.setState({
  chats: {
    allIds: CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
  },
  // The reader started the thread its opening line speaks of.
  chatRecordStarters: {
    [chatRecordKey(OWNER_ID, HOST_ID, "thread-header-thread")]: OWNER_ID,
  },
  // The task's chat list has answered, so the header can name a path.
  chatRecordListAuthoritative: true,
});

useAuthStore.setState({
  profile: {
    userId: OWNER_ID,
    userName: "Robin Reader",
    email: "robin@example.test",
    avatarUrl: null,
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

/** The tile's session names the thread's owner as its own. */
function readSessionOwner(): string {
  return OWNER_ID;
}

export function HeaderFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <RequestContext>
        <EpicSessionContext value={SESSION}>
          <ThreadStartTileScope
            taskId={EPIC_ID}
            chatId="thread-header-thread"
            tile={TILE}
            visible
          >
            <div className="flex h-safe-dvh w-full flex-col bg-background text-foreground">
              <div style={WIDTH === null ? undefined : { width: `${WIDTH}px` }}>
                <CourierThreadHeader
                  taskId={EPIC_ID}
                  chatId="thread-header-thread"
                  sessionHostId={HOST_ID}
                  owner={{ hostId: HOST_ID, userId: OWNER_ID }}
                  instanceId="thread-header-tile"
                  live
                  sessionOwnerUserId={OWNER_ID}
                  readSessionOwnerUserId={readSessionOwner}
                />
                {START === null ? null : (
                  <div data-testid="thread-opening">
                    <CourierThreadStart
                      taskId={EPIC_ID}
                      chatId="thread-header-thread"
                      sessionHostId={HOST_ID}
                      hasMessages
                      opener={null}
                    />
                  </div>
                )}
              </div>
              {REPLY ? (
                <div className="p-4">
                  <CourierReplyBar
                    hostId={HOST_ID}
                    chatId="thread-header-thread"
                  />
                </div>
              ) : null}
            </div>
          </ThreadStartTileScope>
        </EpicSessionContext>
      </RequestContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <HeaderFixture />);
