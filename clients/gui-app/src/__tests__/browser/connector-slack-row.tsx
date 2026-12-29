import { placesPage } from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { createRoot } from "react-dom/client";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { WaitingBot } from "@traycer/protocol/environment/connector-chat-services";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { providerState } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import type { HostRpcRegistry, MessengerFactory } from "@/lib/host";
import {
  directHistoryGrant,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import "@/lib/theme-applier";
import "@/index.css";
import {
  ConnectorListWorld,
  ENVIRONMENT_ID,
  HOST_ID,
  githubAccount,
} from "./connector-list-world";
import { ConnectorPageHarness } from "./connector-page-harness";
import { ConnectorPageRunner } from "./connector-page-runner";
import { jsonEnvironmentAnswer } from "../../../__tests__/create-fake-runner-host";
import { createPageQueryClient } from "./page-query-client";

/**
 * The real Connectors page over Slack, GitHub and Linear, with a task open
 * beside it. `?scene=` picks Slack's state:
 * - `bots`: three bots in Slack;
 * - `menu`: the same, and the open task holds one more;
 * - `adding`: no bot in Slack, two in the open task;
 * - `waiting`: the workspace's admins have been asked, for one bot of the task;
 * - `left`: the person who connected Slack left;
 * - `all`: three bots in Slack, beside Sentry and Webhook with bots of theirs.
 *
 * `?role=viewer` looks as a person who may change nothing.
 */
type Scene = "bots" | "menu" | "adding" | "waiting" | "left" | "all";

const query = new URLSearchParams(window.location.search);
const scene: Scene = (() => {
  const given = query.get("scene");
  return given === "menu" ||
    given === "adding" ||
    given === "waiting" ||
    given === "left" ||
    given === "all"
    ? given
    : "bots";
})();

const ROLE = query.get("role") === "viewer" ? "viewer" : "editor";
const VIEWER = createAuthenticatedUserFixture(undefined).user.id;
const OPEN_TASK = "open-task";
const TASK_NAMES: Readonly<Record<string, string>> = {
  [OPEN_TASK]: "Web app",
  "docs-task": "Docs site",
};

interface Bot {
  readonly taskId: string;
  readonly chatId: string;
  readonly title: string;
}

const REVIEWER = {
  taskId: OPEN_TASK,
  chatId: "chat-reviewer",
  title: "Reviewer",
};
const SUPPORT = {
  taskId: OPEN_TASK,
  chatId: "chat-support",
  title: "Support",
};
const RELEASE = {
  taskId: "docs-task",
  chatId: "chat-release",
  title: "Release notes",
};
const TRIAGE = { taskId: OPEN_TASK, chatId: "chat-triage", title: "Triage" };

const IN_SLACK: Readonly<Record<Scene, readonly Bot[]>> = {
  bots: [REVIEWER, SUPPORT, RELEASE],
  menu: [REVIEWER, SUPPORT, RELEASE],
  adding: [],
  waiting: [],
  left: [REVIEWER, SUPPORT, RELEASE],
  all: [REVIEWER, SUPPORT, RELEASE],
};
const IN_OPEN_TASK: Readonly<Record<Scene, readonly Bot[]>> = {
  bots: [REVIEWER, SUPPORT],
  menu: [REVIEWER, SUPPORT, TRIAGE],
  adding: [REVIEWER, SUPPORT],
  waiting: [REVIEWER],
  left: [REVIEWER, SUPPORT, TRIAGE],
  all: [REVIEWER, SUPPORT],
};
const WAITING_BOTS: Partial<Record<Scene, readonly WaitingBot[]>> = {
  waiting: [
    {
      taskId: REVIEWER.taskId,
      botOwnerKey: VIEWER,
      botChatId: REVIEWER.chatId,
      provider: "slack",
      title: REVIEWER.title,
      for: "workspace",
      canEdit: true,
    },
  ],
};

const world = new ConnectorListWorld();
world.accounts = [githubAccount(1, "acme", {})];
world.setBots("github", 3);
world.connect("linear", "Acme", 3);
if (scene !== "waiting") world.connect("slack", "Acme", IN_SLACK[scene].length);
if (scene === "all") {
  world.connect("sentry", "Acme", 1);
  world.change("sentry", { tools: null, saved: false });
  world.setBots("webhook", 2);
}
// Slack's and Linear's rows are their bots alone: no tools of their own.
for (const service of ["slack", "linear"])
  world.change(service, { tools: null, saved: false });

function usage(part: "github" | "others"): ConnectorUsageResponse {
  const held = world.usage(part);
  return {
    ...held,
    installs: held.installs.map((install) =>
      install.provider === "slack" && install.complete
        ? {
            ...install,
            bots: IN_SLACK[scene].map((bot) => ({
              taskId: bot.taskId,
              botOwnerKey: VIEWER,
              botChatId: bot.chatId,
              title: bot.title,
              canEdit: ROLE === "editor",
              ...(query.has("activity")
                ? {
                    activity: {
                      lastAt:
                        bot === RELEASE
                          ? null
                          : new Date(
                              Date.now() -
                                (bot === REVIEWER ? 35 : 6) * 86400000,
                            ).toISOString(),
                      addedAt: null,
                    },
                  }
                : {}),
            })),
          }
        : install,
    ),
  };
}

const SLACK_READ: SlackServiceResponse = {
  waiting:
    scene === "waiting"
      ? { requestText: "Can you approve Traycer for our Slack?" }
      : null,
  connectAgain: scene === "left",
  stillInSlack: [],
};

function answerEnvironment(
  request: EnvironmentTransportRequest,
): EnvironmentTransportAnswer | null | Promise<EnvironmentTransportAnswer> {
  if (new URL(request.url).pathname.endsWith("/connector-services/slack"))
    return jsonEnvironmentAnswer(SLACK_READ);
  return world.respond(request);
}

const runner = new ConnectorPageRunner({
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/connector-slack-row",
    version: "2.0.0",
    pid: 1,
    systemHostName: "fixture.local",
    displayName: "Sam's Mac",
    availability: "available",
  },
  // The person's team is called "Acme Team".
  environments: [
    {
      environmentId: ENVIRONMENT_ID,
      ownerKind: "organization",
      ownerId: "team-a",
      roomId: "room-a",
      label: "Acme Team",
      effectiveRole: ROLE,
      kind: "team",
      hostCount: 1,
      providerHandle: "handle-a",
    },
  ],
  onRequest: answerEnvironment,
  answerBots: (request) => {
    if (request.op === "places.list" && query.has("activity"))
      return Promise.resolve({
        kind: "ok",
        answer: { op: "places.list", page: placesPage({ paused: null }) },
      });
    if (request.op === "usage.list")
      return Promise.resolve({
        kind: "ok",
        answer: { op: "usage.list", usage: usage(request.part) },
      });
    if (request.op === "slack-app.get")
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: request.op,
          slackApp: {
            state: "connected",
            installKey: request.bot.botChatId,
            name: "Slack bot",
            openUrl: "https://slack.com",
          },
        },
      });
    if (request.op === "chat-services.waiting")
      return Promise.resolve({
        kind: "ok",
        answer: { op: request.op, bots: WAITING_BOTS[scene] ?? [] },
      });
    return Promise.resolve({ kind: "not_found" });
  },
});

function chat(bot: Bot): ChatProjection {
  return {
    id: bot.chatId,
    title: bot.title,
    chatKind: "bot",
    parentId: null,
    parentKind: "none",
    createdAt: 0,
    updatedAt: 0,
    userId: VIEWER,
    ownedByViewer: true,
    hostId: HOST_ID,
    isTitleEditedByUser: true,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
  };
}

const epic = openStoreForTest({
  epicId: OPEN_TASK,
  userId: null,
  factories: silentLaneFactories(),
  writeCommand: null,
});
const chats = IN_OPEN_TASK[scene].map(chat);
epic.store.setState((state) => ({
  permissionRole: "editor",
  snapshotLoaded: true,
  epic: { ...state.epic, title: TASK_NAMES[OPEN_TASK] },
  chats: {
    allIds: chats.map((entry) => entry.id),
    byId: Object.fromEntries(chats.map((entry) => [entry.id, entry])),
  },
}));
__getOpenEpicRegistryForTests().acquire(OPEN_TASK, () => epic);
const canvas = useEpicCanvasStore.getState();
canvas.setActiveTab(canvas.openEpicTabInBackground(OPEN_TASK, undefined));

recordNegotiatedHostManifest(HOST_ID, {
  "providers.list": { major: 1, minor: 0 },
  "epic.getTaskContexts": { major: 1, minor: 4 },
});
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => "fixture-request",
    handlers: {
      "providers.list": () => ({
        providers: [providerState("codex", ["global"])],
        native: null,
      }),
      "epic.getTaskContexts": ({ taskIds }) =>
        taskContextsAt14(
          taskIds,
          taskIds.map((taskId) =>
            taskId in TASK_NAMES
              ? {
                  kind: "cloud-found",
                  taskId,
                  title: TASK_NAMES[taskId],
                  grant: directHistoryGrant("owner", VIEWER),
                  recentAt: 10,
                  pinned: false,
                }
              : { kind: "confirmed-absent", taskId },
          ),
        ),
    },
  });

const SOURCE: ConfigurationSource = {
  kind: "pool",
  configuration: "team",
  environmentId: ENVIRONMENT_ID,
  roomId: "room-a",
  providerHandle: "handle-a",
  effectiveRole: ROLE,
};

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  <ConnectorPageHarness
    queryClient={createPageQueryClient()}
    runner={runner}
    signedIn={runner.signInFixture()}
    messengerFactory={messengerFactory}
    source={SOURCE}
    beside={null}
    page={<EnvironmentMcpServersPage />}
  />,
);
