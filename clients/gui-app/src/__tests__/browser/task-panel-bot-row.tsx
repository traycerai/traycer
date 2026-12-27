import { useEffect, type ReactNode } from "react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type {
  TaskBotState,
  TaskBotSummary,
  TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { fixtureWebhooks } from "./settings-webhooks";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { toast } from "sonner";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import {
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsRequest,
  type BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { BotChannelsRead } from "@/hooks/bot-connectors/use-bot-channels-query";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  slackAppRefusalSchema,
  type SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import type {
  ConnectorPlaceRow,
  ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";
import type {
  BotChannel,
  ConnectedBotChannel,
  ConnectorBindingDetails,
  SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorChatMention,
  ConnectorMentionChoice,
  ConnectorMentionNameResponse,
} from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { EnvironmentSheetsHost } from "@/components/settings/move/environment-sheets-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  buildServerMovePlanResponse,
  makeCloudSnapshot,
  makeEffectiveSnapshot,
} from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { setPausedServices } from "@/stores/task-bots/paused-services-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { JIRA_APP_KEY, jiraAppOf } from "./jira-app-world";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  fixtureTreeSlice,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { MobileOpenTabsMenu } from "@/components/epic-canvas/mobile/mobile-open-tabs-menu";
import { TaskHoverCard } from "@/components/layout/tabs/side-strip/task-hover-card";
import { TaskListInDrawerContext } from "@/components/layout/tabs/side-strip/task-list-in-drawer";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import "@/lib/theme-applier";
import "@/index.css";
import { BotDiscordWorld } from "./bot-discord-world";
import { ConnectorPageRunner } from "./connector-page-runner";
import { jsonEnvironmentAnswer } from "../../../__tests__/create-fake-runner-host";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  SharedTaskCollaboratorsContext,
  type SharedTaskCollaborators,
} from "@/hooks/epic/task-shared-reads-context";
import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import { createPageQueryClient } from "./page-query-client";
import { pagerDutyTriggerAnswers } from "./pagerduty-trigger-world";
import { signInTriggerRunner, triggerFormWorld } from "./trigger-form-world";
import { gitlabConnectRunner } from "./bot-gitlab-connect";
import { BotGitlabWorld, gitlabSceneSchema } from "./bot-gitlab-world";

/**
 * THE TASK PANEL'S BOT ROW, in real Chrome with real mouse and keyboard input.
 *
 * The real `TaskPanelBotsTab` in a phone-width column over five bots, one
 * idle, one working with three agents, one whose last turn failed, and two
 * the task's chat migration names, one still working that could not be checked
 * and one set aside, on a host that
 * negotiated
 * `epic.createChat` at the version that shows each row's New thread. The
 * stores a click lands in are the product's own: the task's canvas (a bot
 * opened is a chat tile of its id) and the bot settings dialog store.
 *
 * `?drawer=1` draws the tabs as the phone's drawer does
 * (`TaskPanelDrawerContext` set, inside `data-mobile-shell-touch-scope`).
 *
 * `window.__botRowProbe` reads those stores back, `reset` puts them back to
 * the seeded state, and `clickedControls` lists the button each click landed
 * on, so a negative claim can wait for the click to have been delivered.
 */

export interface BotRowProbe {
  readonly ready: true;
  /** The chat ids of the bots open as tiles in the task's canvas. */
  readonly openedBotIds: () => ReadonlyArray<string>;
  /** The chat ids of every chat open as a tile in the task's canvas. */
  readonly openedChatIds: () => ReadonlyArray<string>;
  /** The bot whose settings dialog is open, or `null`. */
  readonly settingsOpenFor: () => string | null;
  /** The accessible name of the button each click landed on, oldest first. */
  readonly clickedControls: () => ReadonlyArray<string>;
  /** Bot connector operations sent through the fixture client. */
  readonly connectorOperations: () => ReadonlyArray<string>;
  readonly toastCount: () => number;
  readonly readingSettings: () => boolean;
  /** Each `counts.list` request sent for `?settings-triggers`, oldest first. */
  readonly countRequests: () => ReadonlyArray<{
    readonly want: string;
    readonly scopeKeys: ReadonlyArray<string>;
  }>;
  /** What `?settings-triggers=projects-held` answers for the projects. */
  readonly answerProjects: (outcome: "listed" | "failed" | null) => void;
  /** Answers the channel writes `settings-slow-writes` holds. */
  readonly releaseWrites: () => void;
  /** Answers a cached channel query's held refresh. */
  readonly releaseChannelRefresh: () => void;
  /** The bot's current channels query fetch count in the fixture cache. */
  readonly channelRefreshFetching: () => number;
  /** Retitles the surface's bot (`?surface`) in the open task's store, while it is drawn. */
  readonly renameSurfaceBot: (title: string) => void;
  readonly reset: () => void;
  /** Ends the open trip to Discord's page with Traycer in that server. */
  readonly approveDiscord: (server: string) => void;
  /** The `?surface` bot's name, as its host settles a new one. */
  readonly retitleSurfaceBot: (title: string) => void;
}

declare global {
  interface Window {
    __botRowProbe?: BotRowProbe;
  }
}

const EPIC_ID = "bot-row-epic";
const HOST_ID = "bot-row-host";
const VIEW_TAB_ID = "bot-row-tab";
const IDLE_BOT_ID = "bot-row-idle";
const SETTINGS_WORKER_ID = "bot-row-idle-worker";
const WORKING_BOT_ID = "bot-row-working";
const FAILED_BOT_ID = "bot-row-failed";
const UNCHECKED_BOT_ID = "bot-row-unchecked";
const SET_ASIDE_BOT_ID = "bot-row-set-aside";
const UNCHECKED_THREAD_ID = "bot-row-thread-unchecked";
const SET_ASIDE_THREAD_ID = "bot-row-thread-set-aside";
const PARAMS = new URLSearchParams(window.location.search);
const SETTINGS_MENTIONS = PARAMS.get("settings-mentions");
const SETTINGS_LOCAL = PARAMS.has("settings-local");
const SETTINGS_LOCAL_TEAM = PARAMS.has("settings-local-team");
/** `&settings-gitlab=<scene>` answers the settings from a {@link BotGitlabWorld}. */
const SETTINGS_GITLAB = PARAMS.get("settings-gitlab");
/** Settings that draw bots' looks ask for bots that have one. */
const BOTS_HAVE_LOOKS = SETTINGS_MENTIONS !== null || SETTINGS_GITLAB !== null;
/** `&settings-title=<name>` names the bot whose settings open. */
const IDLE_TITLE = PARAMS.get("settings-title") ?? "Release helper";
const OWNER_ID = "bot-row-owner";
const OWNS_BOTS = PARAMS.get("settings-webhooks") !== "viewer";
const NOW = Date.now();
/** The signed-in person: a thread row is under Mine only for the person who started it. */
const VIEWER_ID = "bot-row-viewer";
const LOCAL_VIEWER_ID = "user-fixture-1";
useAuthStore.setState({
  profile: {
    userId: VIEWER_ID,
    userName: "Person",
    email: "person@example.com",
  },
});

/** A bot as its host labels it: it states `bot`, so it is open to a person. */
function botRow(id: string, title: string): TaskChatRow {
  return { ...threadRow(id, title, null), chatKind: "bot" };
}

function threadRow(
  id: string,
  title: string,
  threadOf: string | null,
): TaskChatRow {
  return {
    id,
    title,
    parentId: threadOf,
    parentKind: threadOf === null ? "none" : "chat",
    threadOf,
    chatKind: null,
    appearance: BOTS_HAVE_LOOKS ? { mark: null, color: null } : undefined,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    archivedAt: null,
    ownedByViewer: OWNS_BOTS,
    hostId: HOST_ID,
    userId: null,
    starterUserId: threadOf === null ? null : VIEWER_ID,
    pendingMove: false,
    originThreadId: null,
  };
}

const REST: TaskBotState = {
  activity: "idle",
  needsYou: null,
  failed: false,
  ownFailed: false,
  activeWorkers: 0,
};

const DEFAULT_BOTS: ReadonlyArray<TaskBotSummary> = [
  {
    chat: botRow(IDLE_BOT_ID, IDLE_TITLE),
    state: REST,
    threads: [],
    failedHostIds: [],
    archivedThreads: [],
  },
  {
    chat: botRow(WORKING_BOT_ID, "Build runner"),
    state: { ...REST, activity: "working", activeWorkers: 3 },
    threads: [],
    failedHostIds: [],
    archivedThreads: [],
  },
  {
    chat: botRow(FAILED_BOT_ID, "Deploy checker"),
    state: { ...REST, failed: true, ownFailed: true },
    threads: [],
    failedHostIds: [],
    archivedThreads: [],
  },
  {
    chat: botRow(UNCHECKED_BOT_ID, "Report writer"),
    state: { ...REST, activity: "working", activeWorkers: 1 },
    threads: [
      {
        chat: threadRow(UNCHECKED_THREAD_ID, "Old question", UNCHECKED_BOT_ID),
        botId: UNCHECKED_BOT_ID,
        activity: "idle",
        workerActivity: "idle",
        needsYou: null,
        failed: false,
        workerFailedHostIds: [],
        failedHostIds: [],
      },
    ],
    failedHostIds: [],
    archivedThreads: [],
  },
  {
    chat: botRow(SET_ASIDE_BOT_ID, "Old helper"),
    state: REST,
    threads: [
      {
        chat: threadRow(
          SET_ASIDE_THREAD_ID,
          "Older question",
          SET_ASIDE_BOT_ID,
        ),
        botId: SET_ASIDE_BOT_ID,
        activity: "idle",
        workerActivity: "idle",
        needsYou: null,
        failed: false,
        workerFailedHostIds: [],
        failedHostIds: [],
      },
    ],
    failedHostIds: [],
    archivedThreads: [],
  },
];

/**
 * `?states` swaps the five bots for eight that read, in order: Working,
 * Waiting, Working with Needs you, Waiting with Failed, a bot that replied
 * (with Needs you and Failed), Idle, and a "Changelog writer" that works and
 * one that waits, each with both labels. `&theme=dark` draws it dark.
 *
 * `&col=<px>` sets the width of the column the rows are drawn in.
 *
 * `?surface=card` and `?surface=menu` draw the task's hover card or the
 * phone's open-tabs menu instead of the panel, over one "Changelog writer"
 * bot that replied today (read before it moved) with an approval waiting and
 * a failure, and `&activity=working|waiting|rest` for what it is doing. Their
 * states come from the product's own stores, not from the page.
 */
const STATES = PARAMS.has("states");
const SURFACE = PARAMS.get("surface");
const COLUMN_WIDTH = Number(PARAMS.get("col") ?? "320");
const SURFACE_BOT_ID = "bot-surface-changelog";
/** `&title=<name>` retitles the surface's bot; a short one leaves its marks the room. */
const SURFACE_TITLE = PARAMS.get("title") ?? "Changelog writer";
if (PARAMS.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");

const STATE_WORKING_ID = "bot-state-working";
const STATE_WAITING_ID = "bot-state-waiting";
const STATE_WORKING_ASKS_ID = "bot-state-working-asks";
const STATE_WAITING_FAILED_ID = "bot-state-waiting-failed";
const STATE_REPLIED_ID = "bot-state-replied";
const STATE_IDLE_ID = "bot-state-idle";
const STATE_WORKING_BOTH_ID = "bot-state-working-both";
const STATE_WAITING_BOTH_ID = "bot-state-waiting-both";

function stateBot(
  id: string,
  title: string,
  state: TaskBotState,
): TaskBotSummary {
  return {
    chat: botRow(id, title),
    state,
    threads: [],
    failedHostIds: [],
    archivedThreads: [],
  };
}

const STATE_BOTS: ReadonlyArray<TaskBotSummary> = [
  stateBot(STATE_WORKING_ID, "Build runner", { ...REST, activity: "working" }),
  stateBot(STATE_WAITING_ID, "Release watcher", {
    ...REST,
    activity: "waiting",
  }),
  stateBot(STATE_WORKING_ASKS_ID, "Migration helper", {
    ...REST,
    activity: "working",
    needsYou: "approval",
  }),
  stateBot(STATE_WAITING_FAILED_ID, "Deploy checker", {
    ...REST,
    activity: "waiting",
    failed: true,
    ownFailed: true,
  }),
  stateBot(STATE_REPLIED_ID, "Changelog writer", {
    ...REST,
    needsYou: "reply",
    failed: true,
    ownFailed: true,
  }),
  stateBot(STATE_IDLE_ID, "Release helper", REST),
  // The longest case: a bot that works or waits and carries both labels.
  stateBot(STATE_WORKING_BOTH_ID, "Changelog writer", {
    ...REST,
    activity: "working",
    needsYou: "approval",
    failed: true,
    ownFailed: true,
  }),
  stateBot(STATE_WAITING_BOTH_ID, "Changelog writer", {
    ...REST,
    activity: "waiting",
    needsYou: "approval",
    failed: true,
    ownFailed: true,
  }),
];

/**
 * `?nested=<case>` swaps the bots for one "Release helper" with five threads,
 * started ten minutes apart, newest first: "Who signs off the rollback?",
 * "Feature flag order for the rollout", "Invoice email wording", "Rollback
 * steps for the payment worker" and "When can the billing rollout start?".
 * Each row carries the thread it was started from:
 *
 * - `tree`: the rollback steps and the feature flags from the billing
 *   question, and who signs off from the rollback steps;
 * - `flat`: none;
 * - `archived`: as `tree`, with the billing question archived;
 * - `mine`: as `tree`, with the rollback steps started by a teammate, so My
 *   threads hides it;
 * - `deep`: as `tree`, with a chain of older threads started one from the
 *   next under who signs off, "Sign-off follow-up at depth 4" down to
 *   `&depth=<n>` (10 when absent).
 */
const NESTED = PARAMS.get("nested");
const NESTED_BOT_ID = "bot-nested";
const DEEPEST = Number(PARAMS.get("depth") ?? "10");

interface NestedThread {
  readonly id: string;
  readonly title: string;
  /** The thread it was started from. */
  readonly from: string | null;
}

const DEEP_THREADS: ReadonlyArray<NestedThread> =
  NESTED === "deep"
    ? Array.from({ length: Math.max(0, DEEPEST - 3) }, (_, index) => ({
        id: `thread-depth-${String(index + 4)}`,
        title: `Sign-off follow-up at depth ${String(index + 4)}`,
        from:
          index === 0 ? "thread-signoff" : `thread-depth-${String(index + 3)}`,
      }))
    : [];

const NESTED_THREADS: ReadonlyArray<NestedThread> = [
  {
    id: "thread-signoff",
    title: "Who signs off the rollback?",
    from: "thread-rollback",
  },
  {
    id: "thread-flags",
    title: "Feature flag order for the rollout",
    from: "thread-billing",
  },
  { id: "thread-invoice", title: "Invoice email wording", from: null },
  {
    id: "thread-rollback",
    title: "Rollback steps for the payment worker",
    from: "thread-billing",
  },
  {
    id: "thread-billing",
    title: "When can the billing rollout start?",
    from: null,
  },
  ...DEEP_THREADS,
];

function nestedThreadRow(thread: NestedThread, position: number): TaskChatRow {
  const startedAt = NOW - (position + 1) * 600_000;
  return {
    ...threadRow(thread.id, thread.title, NESTED_BOT_ID),
    createdAt: startedAt,
    updatedAt: startedAt,
    originThreadId: NESTED === "flat" ? null : thread.from,
    starterUserId: nestedStarter(thread.id),
  };
}

/**
 * Who started each thread: the person, except the invoice thread, whose record
 * names no starter (theirs by ownership), and under `mine` the rollback steps,
 * which a teammate started.
 */
function nestedStarter(id: string): string | null {
  if (id === "thread-invoice") return null;
  if (NESTED === "mine" && id === "thread-rollback") return "bot-row-teammate";
  return VIEWER_ID;
}

const NESTED_ROWS = NESTED_THREADS.map((thread, position) =>
  nestedThreadRow(thread, position),
);
const NESTED_ARCHIVED = NESTED === "archived" ? ["thread-billing"] : [];

const NESTED_BOTS: ReadonlyArray<TaskBotSummary> = [
  {
    chat: botRow(NESTED_BOT_ID, "Release helper"),
    state: REST,
    threads: NESTED_ROWS.filter(
      (chat) => !NESTED_ARCHIVED.includes(chat.id),
    ).map((chat) => ({
      chat,
      botId: NESTED_BOT_ID,
      activity: "idle",
      workerActivity: "idle",
      needsYou: null,
      failed: false,
      workerFailedHostIds: [],
      failedHostIds: [],
    })),
    failedHostIds: [],
    archivedThreads: NESTED_ROWS.filter((chat) =>
      NESTED_ARCHIVED.includes(chat.id),
    ).map((chat) => ({ ...chat, archivedAt: NOW })),
  },
];

function fixtureBots(): ReadonlyArray<TaskBotSummary> {
  if (NESTED !== null) return NESTED_BOTS;
  return STATES ? STATE_BOTS : DEFAULT_BOTS;
}

const BOTS = fixtureBots();

/**
 * `&teammates=tree` adds a teammate's bot, "Roadmap helper", from the task's
 * cloud rows, and shows All threads, where a teammate's threads are listed.
 * Its threads nest four levels deep: "Which quarter first?", then "Q3 scope",
 * "Q3 staffing" and "Hiring plan", each started from the one before; and
 * "Launch notes" is started from the bot.
 */
const TEAMMATES = PARAMS.get("teammates");
const TEAMMATE_BOT_ID = "teammate-roadmap-bot";

function teammateCloudRow(
  chatId: string,
  title: string,
  parentChatId: string | null,
  minutesAgo: number,
): CloudChatSummaryV13 {
  const kind: Pick<CloudChatSummaryV13, "chatKind" | "threadOf"> =
    parentChatId === null
      ? { chatKind: "bot" }
      : { chatKind: "thread", threadOf: TEAMMATE_BOT_ID };
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "bot-row-teammate" },
    ownerHostId: "bot-row-teammate-host",
    createdAt: NOW - minutesAgo * 60_000,
    visibility: "task",
    title,
    isTitleEditedByUser: false,
    parentChatId,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: NOW - minutesAgo * 60_000,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...kind,
  };
}

const TEAMMATE_BOTS =
  TEAMMATES === "tree"
    ? teammateTaskBots(
        [
          teammateCloudRow(TEAMMATE_BOT_ID, "Roadmap helper", null, 90),
          teammateCloudRow(
            "teammate-quarter",
            "Which quarter first?",
            TEAMMATE_BOT_ID,
            80,
          ),
          teammateCloudRow(
            "teammate-scope",
            "Q3 scope",
            "teammate-quarter",
            50,
          ),
          teammateCloudRow(
            "teammate-staffing",
            "Q3 staffing",
            "teammate-scope",
            40,
          ),
          teammateCloudRow(
            "teammate-hiring",
            "Hiring plan",
            "teammate-staffing",
            30,
          ),
          teammateCloudRow(
            "teammate-launch",
            "Launch notes",
            TEAMMATE_BOT_ID,
            60,
          ),
        ],
        new Set(),
      )
    : [];
if (TEAMMATES !== null) {
  useTaskPanelStore.getState().setThreadFilter(VIEW_TAB_ID, "all");
}

const clickedControls: string[] = [];
document.addEventListener(
  "click",
  (event) => {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest('button, [role="menuitem"]');
    if (control === null) return;
    clickedControls.push(
      control.getAttribute("aria-label") ?? control.textContent,
    );
  },
  { capture: true },
);

/**
 * A reply the person has not read, as the bot's host reports it: what a row in
 * the Bots list and on the phone's open-tabs menu says Replied for.
 */
const UNREAD_REPLY = {
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadFailure: false,
  unreadDone: true,
  unreadCount: 1,
  unreadWorthReading: true,
};
const INDICATOR_ANSWER = {
  epics: {},
  chats: {
    [STATE_REPLIED_ID]: UNREAD_REPLY,
    [SURFACE_BOT_ID]: UNREAD_REPLY,
  },
};
/** The answer as the surfaces read it: for any host, and under the bots' own. */
const INDICATORS = {
  ...INDICATOR_ANSWER,
  byOriginHostId: { [HOST_ID]: INDICATOR_ANSWER },
};

const queryClient = createPageQueryClient();
// Nothing is connected in the `off` scene, so its Connect is the real one.
const CONNECT_RUNNER =
  SETTINGS_GITLAB === "off" ? gitlabConnectRunner(HOST_ID) : null;
/** `&settings-discord=<scene>` puts bots into Discord servers. See `BotDiscordWorld`. */
const SETTINGS_DISCORD = PARAMS.get("settings-discord");
const discord =
  SETTINGS_DISCORD === null
    ? null
    : new BotDiscordWorld(
        SETTINGS_DISCORD,
        {
          taskId: EPIC_ID,
          botOwnerKey: OWNER_ID,
          botChatId: IDLE_BOT_ID,
        },
        IDLE_TITLE,
      );
const localHostSnapshot: LocalHostSnapshot = {
  hostId: HOST_ID,
  websocketUrl: "ws://127.0.0.1:9/local",
  version: "2.0.0",
  pid: 1,
  systemHostName: "macbook-pro",
  displayName: "MacBook Pro",
  availability: "available",
};
const LOCAL_TEAM: EnvironmentDescriptorV11 = {
  environmentId: "settings-local-team",
  ownerKind: "organization",
  ownerId: "team-a",
  roomId: "settings-local-team-room",
  label: "team-a",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 1,
  providerHandle: "handle-a",
};
const LOCAL_PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "settings-local-personal",
  ownerKind: "user",
  ownerId: LOCAL_VIEWER_ID,
  roomId: "settings-local-personal-room",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};
const LOCAL_SOURCE_SNAPSHOT = makeEffectiveSnapshot({
  hostId: HOST_ID,
  hostOs: "macos",
  bindingKind: "local",
  environmentId: null,
  teamId: null,
  declarative: {},
  detectedPathVersions: {},
});
const LOCAL_PERSONAL_SNAPSHOT = makeCloudSnapshot({
  environmentId: LOCAL_PERSONAL.environmentId,
  label: LOCAL_PERSONAL.label,
});
function localMovePlan(): EnvironmentTransportAnswer {
  return jsonEnvironmentAnswer(
    buildServerMovePlanResponse({
      planIndex: 1,
      hostId: HOST_ID,
      hostName: localHostSnapshot.displayName,
      sourceHostOs: "macos",
      direction: "local_to_personal",
      sourceEnvironmentId: null,
      sourceEnvironmentLabel: null,
      sourceTeamId: null,
      sourceSnapshot: LOCAL_SOURCE_SNAPSHOT,
      skills: { before: [], after: [] },
      destSnapshot: LOCAL_PERSONAL_SNAPSHOT,
      storedSourceTeamSnapshot: null,
      isThisHost: true,
      sourceOnline: true,
    }).response,
  );
}
function localEnvironmentAnswer(
  request: EnvironmentTransportRequest,
): EnvironmentTransportAnswer | null {
  const url = new URL(request.url);
  const { pathname } = url;
  if (
    request.method === "POST" &&
    pathname === `/api/v3/hosts/${HOST_ID}/move-plan`
  ) {
    return localMovePlan();
  }
  if (request.method !== "GET") return null;
  if (pathname === "/api/v3/environments/me/settings-summary") {
    return jsonEnvironmentAnswer({
      version: 1,
      summaries: [
        LOCAL_PERSONAL,
        ...(SETTINGS_LOCAL_TEAM ? [LOCAL_TEAM] : []),
      ].map((environment) => ({
        environmentId: environment.environmentId,
        hostCount: environment.hostCount,
        effectiveRole: environment.effectiveRole,
        memberCount: null,
      })),
    });
  }
  const hostList = /\/api\/v3\/environments\/[^/]+\/hosts$/u.test(pathname);
  if (hostList) {
    return jsonEnvironmentAnswer(
      url.searchParams.get("view") === "count" ? { count: 1 } : { hosts: [] },
    );
  }
  if (/\/api\/v3\/environments\/[^/]+\/members$/u.test(pathname)) {
    return jsonEnvironmentAnswer({ viewer: { effectiveRole: "editor" } });
  }
  if (/\/api\/v3\/environments\/[^/]+\/review$/u.test(pathname)) {
    return jsonEnvironmentAnswer({ review: null });
  }
  return null;
}
const localRunnerHost = SETTINGS_LOCAL
  ? new ConnectorPageRunner({
      localHost: localHostSnapshot,
      environments: SETTINGS_LOCAL_TEAM
        ? [LOCAL_PERSONAL, LOCAL_TEAM]
        : [LOCAL_PERSONAL],
      onRequest: localEnvironmentAnswer,
      answerBots: (request) => Promise.resolve(connectorAnswer(request)),
    })
  : null;
const runnerHost =
  CONNECT_RUNNER?.runner ??
  discord?.runner ??
  localRunnerHost ??
  (PARAMS.has("settings-triggers")
    ? signInTriggerRunner(HOST_ID)
    : createFixtureRunnerHost());
if (localRunnerHost !== null) {
  localRunnerHost.readHostOwnership = () =>
    Promise.resolve<HostOwnershipResult>({
      kind: "ok",
      host: {
        hostId: HOST_ID,
        owner: { kind: "user", id: LOCAL_VIEWER_ID },
        kind: "personal",
        sharingGeneration: null,
        environmentId: null,
      },
    });
  useSettingsEnvironmentPickStore.getState().setPick({
    kind: "local",
    hostId: HOST_ID,
    hostName: localHostSnapshot.displayName,
  });
}
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-bot-row",
  extra: {
    "host.notifications.indicatorState": () => ({
      ...INDICATOR_ANSWER,
      complete: true,
      copyDelta: null,
    }),
    "environment.status": () =>
      environmentStatusFixture({
        principal: SETTINGS_LOCAL ? null : { kind: "personal" },
      }),
    ...(SETTINGS_LOCAL
      ? { "host.effectiveSettings.read": () => LOCAL_SOURCE_SNAPSHOT }
      : {}),
    "host.status": () => ({
      ready: true,
      hostVersion: "2.0.0",
      protocolVersion: { major: 1, minor: 2 },
      busy: false,
      busySessionCount: 0,
      updateProgress: null,
      busyBreakdown: null,
      updateOperation: null,
      updateTransaction: null,
      storeFormats: null,
      install: null,
      processMemory: null,
      crossHostMessaging: null,
      sessions: null,
      updatesExternallyManaged: null,
      previousExit: null,
      recordsHub: false,
    }),
  },
});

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

function labelledBot(id: string): ChatProjection {
  return chatProjection(id, {
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    ownedByViewer: OWNS_BOTS,
    appearance: BOTS_HAVE_LOOKS ? { mark: null, color: null } : undefined,
  });
}

// Two of the bots, and the set-aside bot's two older threads (no stated
// kind), carry a reason while the task's chats are updated: the status lane's
// result names them unchecked or set aside, on this host.
/** What the surface's bot is doing, from the product's own activity store. */
function seedSurfaceBot(): void {
  SESSION.store.setState({
    chats: {
      allIds: [SURFACE_BOT_ID],
      byId: {
        [SURFACE_BOT_ID]: chatProjection(SURFACE_BOT_ID, {
          title: SURFACE_TITLE,
          hostId: HOST_ID,
          userId: OWNER_ID,
          chatKind: "bot",
          createdAt: NOW - 3_600_000,
          updatedAt: NOW - 60_000,
        }),
      },
    },
    snapshotLoaded: true,
  });
  // The person last saw it before it moved.
  useThreadReadStore.setState({
    byChatId: { [SURFACE_BOT_ID]: { lastSeenAt: 1 } },
  });
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: {
      entries: [
        {
          id: "surface-approval",
          updatedAt: NOW,
          readAt: null,
          kind: "approval.requested",
          sourceRef: "surface-approval",
          severity: "needs_action",
          outcome: null,
          resolvedAt: null,
          epicId: EPIC_ID,
          chatId: SURFACE_BOT_ID,
          payload: {
            kind: "approval",
            epicId: EPIC_ID,
            chatId: SURFACE_BOT_ID,
            chatTitle: SURFACE_TITLE,
            taskTitle: "Task",
            approvalId: "surface-approval",
          },
        },
      ],
      nextCursor: null,
    },
    summary: { unreadCount: 1, attentionCount: 0 },
  });
  const local = useAppLocalNotificationsStore.getState();
  local.activateIdentity("surface-viewer");
  local.upsert({
    id: "surface-failed",
    originHostId: HOST_ID,
    updatedAt: NOW,
    readAt: null,
    kind: "stream.transport.error",
    sourceRef: null,
    payload: { kind: "chat", epicId: EPIC_ID, chatId: SURFACE_BOT_ID },
    message: "The connection to the chat dropped",
    detail: null,
  });
  const activity = PARAMS.get("activity");
  const turn = activity === "working" ? [SURFACE_BOT_ID] : [];
  const background = activity === "waiting" ? [SURFACE_BOT_ID] : [];
  useAgentActivityStore.setState((state) => {
    const byHost = new Map(state.byHost);
    byHost.set(HOST_ID, {
      servedBy: null,
      connectionStatus: "open",
      cloudSyncStatus: null,
      byEpic: new Map([
        [
          EPIC_ID,
          {
            working: new Set([...turn, ...background]),
            turn: new Set(turn),
          },
        ],
      ]),
      stateFrameSeenThisEpoch: true,
      settled: true,
    });
    return { byHost };
  });
}

if (SURFACE !== null) {
  seedSurfaceBot();
} else if (NESTED !== null) {
  SESSION.store.setState({
    chats: {
      allIds: [NESTED_BOT_ID, ...NESTED_ROWS.map((chat) => chat.id)],
      byId: Object.fromEntries(
        NESTED_ROWS.map((chat): [string, ChatProjection] => [
          chat.id,
          chatProjection(chat.id, {
            title: chat.title,
            hostId: HOST_ID,
            userId: OWNER_ID,
            parentId: NESTED_BOT_ID,
            threadOf: NESTED_BOT_ID,
            chatKind: "thread",
          }),
        ]).concat([[NESTED_BOT_ID, labelledBot(NESTED_BOT_ID)]]),
      ),
    },
  });
} else if (STATES) {
  SESSION.store.setState({
    chats: {
      allIds: STATE_BOTS.map((bot) => bot.chat.id),
      byId: Object.fromEntries(
        STATE_BOTS.map((bot) => [bot.chat.id, labelledBot(bot.chat.id)]),
      ),
    },
  });
} else {
  SESSION.store.setState({
    chats: {
      allIds: [
        IDLE_BOT_ID,
        WORKING_BOT_ID,
        FAILED_BOT_ID,
        UNCHECKED_BOT_ID,
        SET_ASIDE_BOT_ID,
        UNCHECKED_THREAD_ID,
        SET_ASIDE_THREAD_ID,
      ],
      byId: {
        [IDLE_BOT_ID]: labelledBot(IDLE_BOT_ID),
        [WORKING_BOT_ID]: labelledBot(WORKING_BOT_ID),
        [FAILED_BOT_ID]: labelledBot(FAILED_BOT_ID),
        [UNCHECKED_BOT_ID]: chatProjection(UNCHECKED_BOT_ID, {
          hostId: HOST_ID,
          userId: OWNER_ID,
        }),
        [SET_ASIDE_BOT_ID]: chatProjection(SET_ASIDE_BOT_ID, {
          hostId: HOST_ID,
          userId: OWNER_ID,
        }),
        [UNCHECKED_THREAD_ID]: chatProjection(UNCHECKED_THREAD_ID, {
          hostId: HOST_ID,
          userId: OWNER_ID,
          parentId: UNCHECKED_BOT_ID,
          threadOf: UNCHECKED_BOT_ID,
        }),
        [SET_ASIDE_THREAD_ID]: chatProjection(SET_ASIDE_THREAD_ID, {
          hostId: HOST_ID,
          userId: OWNER_ID,
          parentId: SET_ASIDE_BOT_ID,
          threadOf: SET_ASIDE_BOT_ID,
        }),
      },
    },
    chatMigration: {
      generation: "bot-row-generation",
      seq: 1,
      result: {
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [
          {
            ownerUserId: OWNER_ID,
            chatId: UNCHECKED_BOT_ID,
            reason: "no-evidence",
          },
        ],
        setAsideChatIds: [
          { ownerUserId: OWNER_ID, chatId: SET_ASIDE_BOT_ID },
          { ownerUserId: OWNER_ID, chatId: SET_ASIDE_THREAD_ID },
        ],
        counts: { labelled: 3, unchecked: 1, setAside: 1, waiting: 0 },
      },
      lastFinished: null,
    },
  });
}
useDesktopDialogStore.setState({ reportIssueAvailable: true });

/** `?paused`: Slack holds back the idle bot's messages. */
if (PARAMS.has("paused"))
  setPausedServices(EPIC_ID, new Map([[IDLE_BOT_ID, "Slack"]]));

/**
 * `?settings-dialog` also mounts the bot settings dialog the menu's Edit bot
 * opens, on a host that supports the writes it makes.
 */
const WITH_SETTINGS_DIALOG = new URLSearchParams(window.location.search).has(
  "settings-dialog",
);
const SETTINGS_CHANNELS = PARAMS.get("settings-channels");
/**
 * `&settings-slack-app=<state>` gives the bot its own Slack app in that state;
 * a refusal's name gives a bot without one, refused for that reason.
 * `&settings-slack-app-name=<name>` is what a connected app is called.
 */
const SETTINGS_SLACK_APP = PARAMS.get("settings-slack-app");
/**
 * `&settings-jira-app=<state>` is the bot in Jira under its own name.
 * `&settings-jira-triggers=<count>` gives it triggers there.
 */
const SETTINGS_JIRA_APP = PARAMS.get("settings-jira-app");
const JIRA_TRIGGER_COUNT = Number(PARAMS.get("settings-jira-triggers") ?? "0");
/**
 * `&settings-jira-panel=<full|yes|personal>` is what the panel under the Jira
 * row holds, for a bot that is in Jira by its own name.
 */
const SETTINGS_JIRA_PANEL = PARAMS.get("settings-jira-panel");
/**
 * `&settings-listening=<set|long|none|refused>` answers what the bot hears in
 * Slack: a channel with a worker and a thread, the same with long names,
 * nothing set, or the first to an owner who may not change it. Without it the
 * server has no such list.
 */
const SETTINGS_LISTENING = PARAMS.get("settings-listening");
const SETTINGS_NAME_TAKEN = PARAMS.has("settings-name-taken");
const SETTINGS_NAME_UPDATE_TAKEN = PARAMS.has("settings-name-update-taken");
const SLACK_INSTALL_KEY = "11111111-1111-4111-8111-111111111111";
const LINEAR_INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
const CONNECTOR_STAMP = "2026-12-12T08:30:00.000Z";
const MENTION_NAME: ConnectorMentionNameResponse = {
  mentionName: "Release helper 2",
  version: "00000000-0000-4000-8000-000000000001",
  workspaceLabel: "Traycer",
  workspaceKey: "a".repeat(64),
  followsDisplayName: false,
};
const LINEAR_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: {
    triggers: [
      {
        kind: "mention",
        label: "Mentioned",
        sender: "human",
        requiresExistingConversation: false,
        addressesBot: true,
        parameters: [],
      },
    ],
    scopeKinds: ["team"],
    mentionScope: { key: "all", label: "All teams", narrowKind: "team" },
  },
  installs: [{ installKey: LINEAR_INSTALL_KEY, accountDisplayName: "Traycer" }],
};
const LINEAR_MENTION: ConnectorMentionChoice = {
  provider: "linear",
  state: "everywhere",
  scopes: [],
  names: [
    {
      installKey: LINEAR_INSTALL_KEY,
      scopeKey: null,
      mentionName: MENTION_NAME.mentionName,
      workspaceKey: MENTION_NAME.workspaceKey,
      workspaceLabel: MENTION_NAME.workspaceLabel,
      followsDisplayName: MENTION_NAME.followsDisplayName,
    },
  ],
};
const JIRA_INSTALL_KEY = "55555555-5555-4555-8555-555555555555";
const JIRA_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: {
    ...LINEAR_DESCRIPTOR.bindingSchema,
    scopeKinds: ["project"],
    mentionScope: { key: "all", label: "All projects", narrowKind: "project" },
  },
  installs: [{ installKey: JIRA_INSTALL_KEY, accountDisplayName: "acme" }],
};
/** The bot is reached through the environment's Jira connection. */
const JIRA_MENTION: ConnectorMentionChoice = {
  ...LINEAR_MENTION,
  provider: "jira",
  names: LINEAR_MENTION.names?.map((name) => ({
    ...name,
    installKey: JIRA_INSTALL_KEY,
  })),
};
const SLACK_BINDING_COUNT = SETTINGS_CHANNELS === "eight" ? 8 : 1;
const SLACK_OPTION_COUNT = SETTINGS_CHANNELS === "eight" ? 8 : 4;
function slackChannelLabel(index: number): string {
  if (index === 0) return "general";
  if (index === 1) return "incidents";
  if (index === 2) return "release";
  return `channel-${String(index + 1)}`;
}
const SLACK_CHANNEL_OPTIONS = Array.from(
  { length: SLACK_OPTION_COUNT },
  (_, index) => ({
    key: `channel:C${String(index + 1)}`,
    label: slackChannelLabel(index),
  }),
);
const SLACK_APP_KEY = "44444444-4444-4444-8444-444444444444";
const SLACK_APP_STATES: readonly SlackAppState[] = [
  { state: "unavailable" },
  { state: "sign_in" },
  { state: "none", refusal: null },
  { state: "creating", installKey: SLACK_APP_KEY },
  { state: "waiting", installKey: SLACK_APP_KEY },
  {
    state: "install",
    installKey: SLACK_APP_KEY,
    url: "https://slack.com/oauth/v2/authorize",
  },
  {
    state: "connected",
    installKey: SLACK_APP_KEY,
    name: PARAMS.get("settings-slack-app-name") ?? "Relay Check",
    openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
  },
];
function slackAppOf(name: string | null): SlackAppState {
  const refusal = slackAppRefusalSchema.safeParse(name);
  if (refusal.success) return { state: "none", refusal: refusal.data };
  return (
    SLACK_APP_STATES.find(({ state }) => state === name) ?? {
      state: "unavailable",
    }
  );
}
function placeRow(over: Partial<ConnectorPlaceRow>): ConnectorPlaceRow {
  return {
    place: "C1",
    thread: null,
    name: "#general",
    kind: "public",
    inPlace: null,
    level: "mentions",
    receiverChatId: null,
    posts: null,
    setBy: null,
    updatedAt: null,
    ...over,
  };
}
function placesOf(view: "set" | "all"): ConnectorPlacesResponse {
  const long = SETTINGS_LISTENING === "long";
  const alerts = placeRow({
    place: "C2",
    name: long
      ? "#production-sentry-alerts-for-the-payments-and-billing-services"
      : "#sentry-alerts",
    level: "everything",
    receiverChatId: "bot-row-idle-worker",
    posts: { count: long ? 1_214 : 214, more: false },
    setBy: {
      how: "set",
      name: long ? "Maximiliana Featherstonehaugh-Cholmondeley" : "Mia Chen",
    },
    updatedAt: CONNECTOR_STAMP,
  });
  const deploy = placeRow({
    place: "C3",
    thread: "1.1",
    name: long
      ? "Deploy failed on main after the third retry and nobody knows why"
      : "Deploy failed on main",
    inPlace: long ? "#engineering-platform-and-infrastructure" : "#eng",
    level: "replies",
    receiverChatId: "bot-row-idle-thread",
    setBy: { how: "asked", name: "Dana Reed" },
    updatedAt: CONNECTOR_STAMP,
  });
  const none = SETTINGS_LISTENING === "none";
  const set = {
    places: none ? [] : [alerts],
    threads: none ? [] : [deploy],
    counts: none ? { places: 0, threads: 0 } : { places: 5, threads: 12 },
    levels: {
      place: ["mentions", "replies", "everything"],
      thread: ["mentions", "replies"],
    },
    canEdit: SETTINGS_LISTENING !== "refused",
    nextCursor: null,
  } satisfies ConnectorPlacesResponse;
  if (view === "set") return set;
  return {
    ...set,
    places: [
      alerts,
      ...["#general", "#eng", "#incidents", "#releases"].map((name, index) =>
        placeRow({ place: `C${String(index + 4)}`, name }),
      ),
    ],
    threads: [
      deploy,
      ...Array.from({ length: 11 }, (_, index) =>
        placeRow({
          place: "C5",
          thread: `2.${String(index)}`,
          name: `Which release has fix ${String(index + 1)}?`,
          inPlace: "#eng",
          level: "replies",
        }),
      ),
    ],
  };
}
/** An issue with a thread of the bot's own, unless nothing has come in. */
function jiraPlaces(): ConnectorPlacesResponse {
  const issue = placeRow({
    place: "10000",
    thread: "KAN-12",
    name: "KAN-12 Export fails for files over 2 GB",
    kind: "issue",
    inPlace: "KAN",
    level: "everything",
    receiverChatId: "bot-row-idle-thread",
    updatedAt: CONNECTOR_STAMP,
  });
  return {
    places: [],
    threads: SETTINGS_JIRA_PANEL === "personal" ? [] : [issue],
    counts: { places: 0, threads: 1 },
    levels: { place: ["mentions"], thread: ["mentions"] },
    nextCursor: null,
  };
}
function connectorPlacesAnswer(
  view: "set" | "all",
  provider: string,
): BotConnectorSettingsResult {
  if (provider === "jira" && SETTINGS_JIRA_PANEL !== null)
    return { kind: "ok", answer: { op: "places.list", page: jiraPlaces() } };
  const page = SETTINGS_LISTENING === null ? null : placesOf(view);
  return { kind: "ok", answer: { op: "places.list", page } };
}
/**
 * Who can message in Slack. `settings-listening=refused`: to someone the server
 * keeps it from.
 */
function connectorPeopleAnswer(
  op: "service-audience.get" | "people.list",
): BotConnectorSettingsResult {
  if (SETTINGS_LISTENING === "refused") return { kind: "not_found" };
  const long = SETTINGS_LISTENING === "long";
  if (SETTINGS_JIRA_PANEL === "yes" || SETTINGS_JIRA_PANEL === "personal") {
    if (op === "service-audience.get")
      return {
        kind: "ok",
        answer: {
          op,
          audience: { audience: "approved", updatedAt: null },
        },
      };
    return {
      kind: "ok",
      answer: {
        op,
        people:
          SETTINGS_JIRA_PANEL === "yes"
            ? [
                {
                  person: "J1",
                  displayName: "Dan Kim",
                  username: null,
                  answer: "yes",
                  answeredAt: CONNECTOR_STAMP,
                  version: "v1",
                },
              ]
            : [],
      },
    };
  }
  if (op === "service-audience.get")
    return {
      kind: "ok",
      answer: {
        op,
        audience: { audience: long ? "approved" : "anyone", updatedAt: null },
      },
    };
  return {
    kind: "ok",
    answer: {
      op,
      people: long
        ? [
            {
              person: "U1",
              displayName: "Maximiliana Featherstonehaugh-Cholmondeley",
              username: "maximiliana.featherstonehaugh",
              answer: "yes",
              answeredAt: CONNECTOR_STAMP,
              version: "v1",
            },
          ]
        : [],
    },
  };
}
const SLACK_CONNECTED: SlackConnectedChannel = {
  provider: "slack",
  state: "connected",
  installKey: SLACK_INSTALL_KEY,
  enabled: true,
  handle: "release-helper",
  groupId: "slack-team-1",
  refusal: null,
};
/** `settings-channels=every`: each kind of row the Channels list draws. */
const EVERY_SERVICE = SETTINGS_CHANNELS === "every";
const EVERY_CHANNEL: BotChannel[] = [
  SLACK_CONNECTED,
  {
    provider: "discord",
    state: "connected",
    installKey: "discord-1",
    enabled: false,
  },
  { provider: "telegram", state: "not_connected" },
  {
    provider: "teams",
    state: "connected",
    installKey: "teams-1",
    enabled: false,
  },
];
const EVERY_CHAT_MENTION: ConnectorChatMention[] = [
  {
    provider: "teams",
    installKey: "teams-1",
    state: "everywhere",
    names: [
      {
        installKey: "teams-1",
        scopeKey: null,
        mentionName: "Release helper",
        workspaceKey: "e".repeat(64),
        workspaceLabel: "Traycer",
        followsDisplayName: true,
      },
    ],
  },
];
const EVERY_DESCRIPTOR: ConnectorTriggerDescriptor[] = [
  {
    ...LINEAR_DESCRIPTOR,
    provider: "github",
    bindingSchema: {
      ...LINEAR_DESCRIPTOR.bindingSchema,
      mentionScope: {
        key: "all",
        label: "All repositories",
        narrowKind: "repo",
      },
    },
  },
  { ...LINEAR_DESCRIPTOR, installs: [] },
  { ...LINEAR_DESCRIPTOR, provider: "jira" },
];
/** The services Triggers offers beside a webhook. */
const EVENT_DESCRIPTORS = (["github", "linear"] as const).map(
  (provider): ConnectorTriggerDescriptor => ({
    ...LINEAR_DESCRIPTOR,
    provider,
    bindingSchema: {
      ...LINEAR_DESCRIPTOR.bindingSchema,
      triggers: [
        {
          kind: "issue_opened",
          label: "An issue is opened",
          sender: "system",
          requiresExistingConversation: false,
          addressesBot: false,
          parameters: [],
        },
      ],
    },
  }),
);
const GITHUB_REPOSITORIES = [
  { key: "repo:1", label: "a-long-organization-name/web" },
  { key: "repo:2", label: "a-long-organization-name/api" },
];
const EVERY_MENTION: ConnectorMentionChoice[] = [
  {
    ...LINEAR_MENTION,
    provider: "github",
    state: "narrowed",
    scopes: [
      { installKey: LINEAR_INSTALL_KEY, scopeKey: "channel:C1" },
      { installKey: LINEAR_INSTALL_KEY, scopeKey: "channel:C2" },
    ],
  },
  { ...LINEAR_MENTION, provider: "jira", state: "removed", names: [] },
];
const TEAMS_DISABLED: ConnectedBotChannel = {
  provider: "teams",
  state: "connected",
  installKey: "22222222-2222-4222-8222-222222222222",
  enabled: false,
};
const SLACK_BINDINGS: ConnectorBindingDetails[] = SLACK_CHANNEL_OPTIONS.map(
  (option, index): ConnectorBindingDetails => ({
    id: `11111111-1111-4111-8111-${String(index + 1).padStart(12, "0")}`,
    provider: "slack",
    installKey: SLACK_INSTALL_KEY,
    taskId: "bot-row-epic",
    botOwnerKey: "bot-row-owner",
    botChatId: IDLE_BOT_ID,
    scopeKey: option.key,
    triggers: [{ kind: "mention", parameters: {} }],
    createdByUserId: VIEWER_ID,
    createdAt: CONNECTOR_STAMP,
    updatedAt: CONNECTOR_STAMP,
    paused: false,
    origin: "manual",
  }),
).slice(0, SLACK_BINDING_COUNT);
const JIRA_BINDINGS: ConnectorBindingDetails[] = [
  "issue.created",
  "issue.assigned",
  "issue.transitioned",
]
  .slice(0, JIRA_TRIGGER_COUNT)
  .map((kind, index) => ({
    ...SLACK_BINDINGS[0],
    id: `22222222-2222-4222-8222-${String(index + 1).padStart(12, "0")}`,
    provider: "jira",
    installKey: JIRA_APP_KEY,
    scopeKey: "project:10001",
    triggers: [{ kind, parameters: {} }],
  }));
const JIRA_PROJECT_OPTIONS = [
  { key: "project:10000", label: "KAN Web app" },
  { key: "project:10001", label: "SUP Support" },
];
const connectorOperations: string[] = [];
/** Who made the bot's triggers, for the window's rows. */
const SAM: EpicCollaboratorView = {
  key: `user:${OWNER_ID}`,
  userId: OWNER_ID,
  displayName: "Sam Rivera",
  email: "",
  handle: "",
  avatarUrl: null,
  role: "editor",
  accessSource: "direct-user",
  teamId: null,
  teamName: null,
};
const PEOPLE: SharedTaskCollaborators = {
  epicId: EPIC_ID,
  collaborators: {
    directUsers: [SAM],
    teams: [],
    ownerTeam: null,
    flatRows: [SAM],
  },
};

/** `&settings-triggers=<scene>` gives the bot Sentry or PagerDuty triggers, see their worlds. */
const SETTINGS_TRIGGERS = PARAMS.get("settings-triggers");
const BOT_CONNECTOR_KEY = {
  taskId: EPIC_ID,
  botOwnerKey: OWNER_ID,
  botChatId: IDLE_BOT_ID,
};
const TRIGGER_WORLD =
  SETTINGS_TRIGGERS === null
    ? null
    : triggerFormWorld({
        scene: SETTINGS_TRIGGERS,
        long: PARAMS.has("settings-triggers-long"),
        botKey: BOT_CONNECTOR_KEY,
        viewerId: VIEWER_ID,
        authorId: OWNER_ID,
        workerId: SETTINGS_WORKER_ID,
      });
const PAGERDUTY_ANSWER =
  SETTINGS_TRIGGERS?.startsWith("pagerduty") === true
    ? pagerDutyTriggerAnswers({
        scene: SETTINGS_TRIGGERS,
        botKey: BOT_CONNECTOR_KEY,
        viewerId: VIEWER_ID,
        workerId: SETTINGS_WORKER_ID,
      })
    : null;
/** The Slack rules as the server holds them: the dialog sends each change. */
let slackBindings: ConnectorBindingDetails[] =
  SETTINGS_CHANNELS === null ? [] : SLACK_BINDINGS;
/** `&settings-slow-writes` holds each channel write until the probe lets it go. */
const SETTINGS_SLOW_WRITES = PARAMS.has("settings-slow-writes");
const heldWrites: Array<() => void> = [];
const SETTINGS_CACHED_CHANNELS = PARAMS.has("settings-cached-channels");
const SETTINGS_HELD_CHANNELS = PARAMS.has("settings-held-channels");
const heldChannelRefreshes: Array<() => void> = [];
const GITLAB_WORLD =
  SETTINGS_GITLAB === null
    ? null
    : new BotGitlabWorld(gitlabSceneSchema.parse(SETTINGS_GITLAB), {
        taskId: EPIC_ID,
        botOwnerKey: OWNER_ID,
        botChatId: IDLE_BOT_ID,
      });

type MentionFixtureRequest = Extract<
  BotConnectorSettingsRequest,
  {
    op:
      | "mentions.list"
      | "mentions.update"
      | "mention-name.get"
      | "mention-name.check"
      | "mention-name.update";
  }
>;

function connectorMentionAnswer(
  request: MentionFixtureRequest,
): BotConnectorSettingsResult {
  switch (request.op) {
    case "mentions.list": {
      let mentions: ConnectorMentionChoice[] = [];
      if (SETTINGS_MENTIONS === "linear") mentions = [LINEAR_MENTION];
      else if (SETTINGS_MENTIONS === "jira") mentions = [JIRA_MENTION];
      else if (SETTINGS_MENTIONS === "github")
        mentions = [{ ...LINEAR_MENTION, provider: "github" }];
      if (EVERY_SERVICE) mentions = EVERY_MENTION;
      return {
        kind: "ok",
        answer: {
          op: request.op,
          mentions,
          chatMentions: EVERY_SERVICE ? EVERY_CHAT_MENTION : null,
          waitingNames: [],
          githubRemoved: false,
          canEdit: true,
        },
      };
    }
    case "mentions.update":
      return {
        kind: "ok",
        answer: { op: request.op, mention: LINEAR_MENTION },
      };
    case "mention-name.get":
      return {
        kind: "ok",
        answer: { op: request.op, name: MENTION_NAME },
      };
    case "mention-name.check":
      if (SETTINGS_NAME_TAKEN) return { kind: "mention_taken" };
      return { kind: "ok", answer: { op: request.op, available: true } };
    case "mention-name.update":
      if (SETTINGS_NAME_UPDATE_TAKEN) return { kind: "mention_taken" };
      return {
        kind: "ok",
        answer: {
          op: request.op,
          name: { ...MENTION_NAME, mentionName: request.write.mentionName },
        },
      };
  }
}

function connectorDescriptorAnswer(
  request: Extract<BotConnectorSettingsRequest, { op: "descriptors.list" }>,
): BotConnectorSettingsResult {
  if (SETTINGS_MENTIONS === "github") {
    const github = EVERY_DESCRIPTOR[0];
    const event = EVENT_DESCRIPTORS[0].bindingSchema.triggers[0];
    const descriptor: ConnectorTriggerDescriptor = {
      ...github,
      bindingSchema: {
        ...github.bindingSchema,
        scopeKinds: ["repo"],
        triggers: [
          ...github.bindingSchema.triggers,
          { ...event, label: "New issues" },
        ],
      },
    };
    return {
      kind: "ok",
      answer: { op: request.op, descriptors: { providers: [descriptor] } },
    };
  }
  if (SETTINGS_LOCAL)
    return {
      kind: "ok",
      answer: { op: request.op, descriptors: { providers: [] } },
    };
  if (PARAMS.has("settings-webhooks"))
    return {
      kind: "ok",
      answer: {
        op: request.op,
        descriptors: { providers: EVENT_DESCRIPTORS },
      },
    };
  if (EVERY_SERVICE)
    return {
      kind: "ok",
      answer: {
        op: request.op,
        descriptors: { providers: EVERY_DESCRIPTOR },
      },
    };
  if (SETTINGS_MENTIONS === null) return { kind: "not_found" };
  return {
    kind: "ok",
    answer: {
      op: request.op,
      descriptors: {
        providers: [
          SETTINGS_MENTIONS === "jira" ? JIRA_DESCRIPTOR : LINEAR_DESCRIPTOR,
        ],
      },
    },
  };
}

function connectorChannels(): BotChannel[] {
  if (EVERY_SERVICE) return EVERY_CHANNEL;
  return SETTINGS_CHANNELS === null
    ? [{ provider: "slack", state: "not_connected" }]
    : [SLACK_CONNECTED, TEAMS_DISABLED];
}

function connectorAppAnswer(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult | null {
  switch (request.op) {
    // A server without the picture routes.
    case "picture.get":
      return { kind: "not_found" };
    case "chat-services.list":
      return { kind: "ok", answer: { op: request.op, services: null } };
    case "slack-app.get":
      return {
        kind: "ok",
        answer: { op: request.op, slackApp: slackAppOf(SETTINGS_SLACK_APP) },
      };
    case "telegram.get":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          telegram: { canEdit: true, state: { kind: "none" }, notices: [] },
        },
      };
    case "teams-app.get":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          teamsApp: { state: "unavailable" },
          environmentId: null,
          botAddress: null,
        },
      };
    case "linear-app.get": {
      const connected = SETTINGS_MENTIONS === "linear";
      return {
        kind: "ok",
        answer: {
          op: request.op,
          linearApp: {
            state: connected ? "connected" : "unavailable",
            ref: connected
              ? {
                  installKey: LINEAR_INSTALL_KEY,
                  ownershipGeneration: "22222222-2222-4222-8222-222222222223",
                  stamp: "22222222-2222-4222-8222-222222222224",
                }
              : null,
            workspaceName: connected ? "Traycer" : null,
            workspaceUrl: connected ? "https://linear.app/traycer" : null,
            name: connected ? "Release reviewer" : null,
            number: null,
            expiresAt: null,
            actions: connected ? ["disconnect"] : [],
          },
        },
      };
    }
    case "jira-app.get":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          jiraApp: jiraAppOf(SETTINGS_JIRA_APP, "Relay Check"),
        },
      };
    default:
      return null;
  }
}

function connectorListeningAnswer(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult | null {
  switch (request.op) {
    case "places.list":
      return connectorPlacesAnswer(request.query.view, request.query.provider);
    case "service-audience.get":
    case "people.list":
      return connectorPeopleAnswer(request.op);
    default:
      return null;
  }
}

function connectorBindings(): ConnectorBindingDetails[] {
  if (SETTINGS_MENTIONS === "github")
    return GITHUB_REPOSITORIES.map(({ key, label }) => ({
      ...SLACK_BINDINGS[0],
      id: key,
      provider: "github",
      installKey: LINEAR_INSTALL_KEY,
      scopeKey: key,
      scopeName: label,
      triggers: [{ kind: "issue_opened", parameters: {} }],
    }));
  return SETTINGS_CHANNELS === null ? [] : [...slackBindings, ...JIRA_BINDINGS];
}

function connectorBindingAnswer(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  const answer =
    connectorAppAnswer(request) ?? connectorListeningAnswer(request);
  if (answer !== null) return answer;
  switch (request.op) {
    case "bindings.list":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          bindings: connectorBindings(),
          supportsPause: true,
        },
      };
    case "bindings.create":
    case "bindings.update": {
      const stored: ConnectorBindingDetails = {
        ...request.binding,
        paused: false,
        origin: "manual",
      };
      slackBindings = [
        ...slackBindings.filter((binding) => binding.id !== stored.id),
        stored,
      ];
      return { kind: "ok", answer: { op: request.op, binding: stored } };
    }
    case "options.list": {
      const { provider } = request.query;
      let options = SLACK_CHANNEL_OPTIONS;
      if (provider === "jira") options = JIRA_PROJECT_OPTIONS;
      if (provider === "github" && SETTINGS_MENTIONS === "github")
        options = GITHUB_REPOSITORIES;
      return {
        kind: "ok",
        answer: { op: request.op, page: { options, nextCursor: null } },
      };
    }
    default:
      return { kind: "unavailable" };
  }
}

/**
 * The bot's connector settings as the server answers them for a bot whose
 * Slack is not connected yet, on a server without the trigger descriptors
 * route, so the dialog draws Channels and no Triggers.
 */
function connectorAnswer(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  switch (request.op) {
    case "channels.list":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          channels: SETTINGS_LOCAL
            ? [
                { provider: "slack", state: "not_connected" },
                { provider: "telegram", state: "not_connected" },
              ]
            : connectorChannels(),
        },
      };
    case "descriptors.list":
      return connectorDescriptorAnswer(request);
    case "mentions.list":
    case "mentions.update":
    case "mention-name.get":
    case "mention-name.check":
    case "mention-name.update":
      return connectorMentionAnswer(request);
    // A server that puts no bots into Discord servers.
    case "discord.servers":
      return { kind: "ok", answer: { op: request.op, discord: null } };
    default:
      return connectorBindingAnswer(request);
  }
}

const answerWebhooks = fixtureWebhooks(PARAMS, "bot-row-idle-worker");

function fixtureResponse(
  request: BotConnectorSettingsRequest,
): Promise<BotConnectorSettingsResult> | null {
  if (
    PARAMS.has("settings-linear-tools") &&
    (request.op.startsWith("linear-app.") ||
      request.op === "descriptors.list" ||
      request.op === "mentions.list" ||
      request.op === "channels.list" ||
      request.op === "chat-services.list")
  )
    return botConnectorSettingsViaHttp(
      window.location.origin,
      "fixture",
      null,
      fetchEnvironmentTransport,
      request,
    );
  return (
    PAGERDUTY_ANSWER?.(request) ??
    TRIGGER_WORLD?.answer(request) ??
    answerWebhooks(request)
  );
}

/** The connector client of the signed-in person, answering from {@link connectorAnswer}. */
class FixtureConnectorClient implements BotConnectorSettingsClient {
  signIn(): BotConnectorSignIn | null {
    const { status, contextMetadata } = useAuthStore.getState();
    const identity = contextMetadata?.userId ?? null;
    return status === "signed-in" && identity !== null
      ? { identity, session: 1, credential: 0 }
      : null;
  }

  subscribe(listener: () => void): () => void {
    return useAuthStore.subscribe(listener);
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    connectorOperations.push(request.op);
    const answered = fixtureResponse(request);
    if (answered !== null) return answered;
    const answer =
      GITLAB_WORLD?.respond(request) ??
      discord?.answer(request) ??
      connectorAnswer(request);
    if (
      (SETTINGS_CACHED_CHANNELS || SETTINGS_HELD_CHANNELS) &&
      request.op === "channels.list"
    ) {
      return new Promise<BotConnectorSettingsResult>((resolve) => {
        heldChannelRefreshes.push(() => resolve(answer));
      });
    }
    if (SETTINGS_SLOW_WRITES && request.op === "channels.update") {
      return new Promise((resolve) => {
        heldWrites.push(() => resolve(answer));
      });
    }
    if (request.op !== "mention-name.check") return Promise.resolve(answer);
    // A real check takes longer than a frame, and a frame is when Chrome
    // drops the focus of the input that turned off for it.
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(answer)));
    });
  }
}

const CONNECTOR_CLIENT = new FixtureConnectorClient();
const CHANNELS_QUERY_KEY = botConnectorQueryKeys.channels(
  {
    client: CONNECTOR_CLIENT,
    signIn: { identity: VIEWER_ID, session: 1 },
  },
  BOT_CONNECTOR_KEY,
);

function channelRefreshFetching(): number {
  return queryClient.isFetching({ queryKey: CHANNELS_QUERY_KEY });
}

if (SETTINGS_CACHED_CHANNELS) {
  queryClient.setQueryData<BotChannelsRead>(CHANNELS_QUERY_KEY, {
    channels: connectorChannels(),
    mayChange: true,
  });
}

// Signed in, so the dialog reads the bot's connector settings and draws its
// Channels section.
if (WITH_SETTINGS_DIALOG && SETTINGS_TRIGGERS === null && !SETTINGS_LOCAL) {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
  });
}
await CONNECT_RUNNER?.signIn();

const SETTINGS_THREAD_ID = "bot-row-idle-thread";
const SETTINGS_BOT_DESCRIPTION =
  "Reviews pull requests for the payments service and reports what needs a fix before merge.";

// The dialog's Delete bot reads the task's tree: every bot is a root chat, and
// the idle bot has a thread with a worker under it for the confirm to count.
if (WITH_SETTINGS_DIALOG) {
  const titles = new Map<string, string>([
    ...BOTS.map((bot) => [bot.chat.id, bot.chat.title] as const),
    [SETTINGS_THREAD_ID, "Changelog thread"],
    [SETTINGS_WORKER_ID, "Notes worker"],
  ]);
  const entry = (id: string, parentId: string | null) => ({
    id,
    parentId,
    title: titles.get(id) ?? id,
    type: "chat" as const,
    createdAt: NOW,
    updatedAt: NOW,
  });
  const workerTitle = (() => {
    if (SETTINGS_LISTENING === "long")
      return "Payments and billing alerts, first look";
    if (SETTINGS_GITLAB !== null) return "Pipeline watch";
    return null;
  })();
  SESSION.store.setState((state) => ({
    chats: {
      allIds: [...state.chats.allIds, SETTINGS_THREAD_ID, SETTINGS_WORKER_ID],
      byId: {
        ...state.chats.byId,
        [IDLE_BOT_ID]: {
          ...state.chats.byId[IDLE_BOT_ID],
          title: IDLE_TITLE,
          description: SETTINGS_BOT_DESCRIPTION,
        },
        [SETTINGS_THREAD_ID]: chatProjection(SETTINGS_THREAD_ID, {
          hostId: HOST_ID,
          userId: OWNER_ID,
          parentId: IDLE_BOT_ID,
          threadOf: IDLE_BOT_ID,
          chatKind: "thread",
        }),
        [SETTINGS_WORKER_ID]: chatProjection(SETTINGS_WORKER_ID, {
          hostId: HOST_ID,
          userId: OWNER_ID,
          parentId: SETTINGS_THREAD_ID,
          title: workerTitle ?? "Notes worker",
        }),
      },
    },
    tree: fixtureTreeSlice([
      ...BOTS.map((bot) => entry(bot.chat.id, null)),
      entry(SETTINGS_THREAD_ID, IDLE_BOT_ID),
      entry(SETTINGS_WORKER_ID, SETTINGS_THREAD_ID),
    ]),
    chatRecordListAuthoritative: true,
  }));
}

// From this line on a chat can propose triggers, so the window offers to ask.
if (SETTINGS_TRIGGERS !== null)
  recordNegotiatedStreamMethodVersions(
    HOST_ID,
    new Map([
      [
        "chat.subscribe",
        { major: 1, minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR },
      ],
    ]),
  );

/** The menu's New thread shows from `epic.createChat` 1.6 on, Archive from `epic.setChatArchived`. */
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
  "epic.setChatArchived": { major: 1, minor: 1 },
  ...(SETTINGS_TRIGGERS === null
    ? {}
    : { "environment.status": { major: 1, minor: 4 } }),
  ...(WITH_SETTINGS_DIALOG
    ? {
        "environment.status": { major: 1, minor: 4 },
        "epic.setChatAppearance": { major: 1, minor: 0 },
        "epic.setChatDescription": { major: 1, minor: 0 },
        "epic.renameChat": { major: 1, minor: 1 },
      }
    : {}),
  ...(SETTINGS_LOCAL
    ? {
        "host.effectiveSettings.read": { major: 1, minor: 0 },
        "environment.move.execute": { major: 1, minor: 0 },
      }
    : {}),
  ...(CONNECT_RUNNER === null
    ? {}
    : { "environment.status": { major: 1, minor: 4 } }),
});
/** `settings-ask`: a host whose chat shows trigger cards, so Triggers offers Ask in chat. */
if (PARAMS.has("settings-ask")) {
  recordNegotiatedStreamMethodVersions(
    HOST_ID,
    new Map([
      [
        "chat.subscribe",
        { major: 1, minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR },
      ],
    ]),
  );
}
const TASK_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
if (SURFACE === "menu") {
  // The bot's chat open as a tile, which the phone's open-tabs menu lists.
  useEpicCanvasStore.getState().openTileInTab(TASK_TAB_ID, {
    id: SURFACE_BOT_ID,
    instanceId: `inst-${SURFACE_BOT_ID}`,
    type: "chat",
    name: SURFACE_TITLE,
    hostId: HOST_ID,
  });
}
const seededCanvas = useEpicCanvasStore.getState();

const DRAWER =
  new URLSearchParams(window.location.search).get("drawer") === "1";

const BOT_IDS: ReadonlySet<string> = new Set(BOTS.map((bot) => bot.chat.id));

function openedChatIds(): ReadonlyArray<string> {
  const ids: string[] = [];
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (canvas === undefined) continue;
    for (const ref of Object.values(canvas.tilesByInstanceId)) {
      if (ref !== undefined && ref.type === "chat") ids.push(ref.id);
    }
  }
  return ids;
}

/** A thread New thread opens is a chat tile too, so only the bots' ids count. */
function openedBotIds(): ReadonlyArray<string> {
  return openedChatIds().filter((id) => BOT_IDS.has(id));
}

function buildProbe(): BotRowProbe {
  return {
    ready: true,
    openedBotIds,
    openedChatIds,
    settingsOpenFor: () =>
      useBotSettingsDialogStore.getState().target?.botChatId ?? null,
    clickedControls: () => [...clickedControls],
    connectorOperations: () => [...connectorOperations],
    toastCount: () => toast.getHistory().length,
    readingSettings: () => queryClient.isFetching() > 0,
    countRequests: () => TRIGGER_WORLD?.countRequests() ?? [],
    answerProjects: (outcome) => TRIGGER_WORLD?.answerProjects(outcome),
    releaseWrites: () => {
      for (const release of heldWrites.splice(0)) release();
    },
    releaseChannelRefresh: () => {
      for (const release of heldChannelRefreshes.splice(0)) release();
    },
    channelRefreshFetching,
    approveDiscord: (server) => discord?.approve(server),
    renameSurfaceBot: (title) => {
      SESSION.store.setState((state) => {
        if (!Object.hasOwn(state.chats.byId, SURFACE_BOT_ID)) return state;
        const chat = state.chats.byId[SURFACE_BOT_ID];
        return {
          chats: {
            ...state.chats,
            byId: { ...state.chats.byId, [SURFACE_BOT_ID]: { ...chat, title } },
          },
        };
      });
    },
    retitleSurfaceBot: (title) => {
      SESSION.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [SURFACE_BOT_ID]: { ...state.chats.byId[SURFACE_BOT_ID], title },
          },
        },
      }));
    },
    reset: () => {
      useEpicCanvasStore.setState(seededCanvas, true);
      closeBotSettings();
      clickedControls.length = 0;
    },
  };
}

/** The panel, or, with `?surface`, the hover card or the phone's menu. */
function SurfaceBody(): ReactNode {
  if (SURFACE === "card") {
    return (
      <TaskListInDrawerContext value={DRAWER}>
        <div
          data-testid="surface-column"
          style={{ width: COLUMN_WIDTH }}
          className="bg-popover text-popover-foreground"
        >
          <TaskHoverCard
            task={{
              id: EPIC_ID,
              title: "Task",
              onOpen: () => undefined,
              servingHostId: null,
              tabId: TASK_TAB_ID,
              factoryBadge: null,
              environmentName: null,
              counts: null,
              close: {
                label: "Close",
                testId: "surface-close",
                disabled: false,
                onClose: () => undefined,
              },
            }}
          />
        </div>
      </TaskListInDrawerContext>
    );
  }
  if (SURFACE === "menu") {
    return (
      <MobileOpenTabsMenu
        epicId={EPIC_ID}
        tabId={TASK_TAB_ID}
        trigger={<button type="button">Open tabs</button>}
        control={null}
      />
    );
  }
  return (
    <div data-testid="panel-column" style={{ width: COLUMN_WIDTH }}>
      <TaskPanelBotsTab
        epicId={EPIC_ID}
        tabId={VIEW_TAB_ID}
        sessionHostId={HOST_ID}
        bots={BOTS}
        frontBotId={null}
      />
    </div>
  );
}

export function BotRowFixture(): ReactNode {
  useEffect(() => {
    window.__botRowProbe = buildProbe();
    return () => {
      window.__botRowProbe = undefined;
    };
  }, []);
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <TaskPanelDrawerContext value={DRAWER ? () => undefined : null}>
            <div
              className="h-dvh bg-canvas p-4 text-canvas-foreground"
              data-mobile-shell-touch-scope={DRAWER ? "" : undefined}
            >
              <NotificationIndicatorsProvider indicators={INDICATORS}>
                {TEAMMATES === null ? (
                  <SurfaceBody />
                ) : (
                  <TeammateTaskBotsContext value={TEAMMATE_BOTS}>
                    <SurfaceBody />
                  </TeammateTaskBotsContext>
                )}
              </NotificationIndicatorsProvider>
            </div>
          </TaskPanelDrawerContext>
          {CONNECT_RUNNER === null && discord === null ? null : (
            <UnifiedConnectorConnectMount />
          )}
          {SETTINGS_LOCAL ? <EnvironmentSheetsHost /> : null}
          {WITH_SETTINGS_DIALOG ? (
            <EpicViewTabContext value={VIEW_TAB_ID}>
              <BotConnectorSettingsClientContext value={CONNECTOR_CLIENT}>
                <SharedTaskCollaboratorsContext
                  value={SETTINGS_TRIGGERS === null ? null : PEOPLE}
                >
                  <BotSettingsDialogMount epicId={EPIC_ID} />
                </SharedTaskCollaboratorsContext>
              </BotConnectorSettingsClientContext>
            </EpicViewTabContext>
          ) : null}
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

// The way to Discord's page starts from the runner's own sign-in.
await discord?.runner.signInFixture();
await localRunnerHost?.signInFixture();
mountFixturePage(() => <BotRowFixture />);
