import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { useCallback, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { LazyMotion, domAnimation } from "motion/react";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { listedBotRow } from "@/components/settings/environment/__tests__/listed-bot-row";
import { BotOverSettings } from "@/components/settings/environment/bot-over-settings";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  openBotOverSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
} from "@/lib/host";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { openEpicTabIntent, activateTabIntent } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import type { SystemTabModalApi } from "@/stores/tabs/use-system-tab-modal";
import { ConnectorListWorld, ENVIRONMENT_ID } from "./connector-list-world";
import { ConnectorPageRunner } from "./connector-page-runner";
import {
  deliverChatSnapshot,
  EPIC_ID,
  HOST_ID,
  moreMessages,
  newBotMessengerFactory,
  OPEN_SESSION,
  OWNER_ID,
  stubChatStreamClient,
} from "./new-bot-chat-support";
import { RequestContext, TaskPage } from "./new-bot-chat-views";
import { connectorReturnRunner } from "./connector-return-runner";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { createPageQueryClient } from "./page-query-client";
import { settingsHostHandlers } from "./settings-modal-handlers";
import { SettingsModalLayer } from "./settings-modal-support";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * EDITING A BOT FROM SETTINGS > CONNECTORS, in real Chrome: the real Settings
 * modal (the `/settings` page on a phone), the real Connectors page reading
 * the connector list's fake cloud, and the bot's real window over it, holding
 * its task's session. Slack and Sentry are connected and one bot uses both. The
 * app is loaded on Settings, so the bot's task was never on screen: the
 * computer lists its chats once somebody asks. With `?start=home` it is loaded
 * on Home instead, and the spec opens Settings, or first the task's own tab.
 * The bot also listens in one Slack channel, whose messages a thread of its
 * gets. With `?sentry=off` Sentry isn't connected at the start. The task's
 * surface stays mounted, hidden, once shown, as the app keeps an open tab, and
 * draws the bot's window that is opened from the task.
 */

declare global {
  interface Window {
    __editBotOverSettings?: {
      readonly pathname: () => string;
      /** Renews the sign-in, and holds the list's next read until released. */
      readonly renewSignIn: () => Promise<void>;
      readonly listReadHeld: () => boolean;
      readonly releaseListRead: () => void;
      readonly openSettings: () => void;
      readonly openTask: () => void;
      /** Edit bot, as the bot's row in the task asks for it. */
      readonly editBot: () => void;
      /** Edit bot over Settings, without its task, as a bot's row asks for it. */
      readonly editBotOverSettings: () => void;
      /** The addresses given to the browser, in order. */
      readonly opened: () => readonly string[];
      /** Ends the latest attempt connected, as the browser's trip would. */
      readonly connectSentry: () => void;
      /** Has the server take the code the person types. */
      readonly takeSentryCode: () => void;
      /** Has the server refuse the latest attempt. */
      readonly refuseSentry: () => void;
      /** Refuses it for the person's role in Sentry. */
      readonly refuseSentryRole: () => void;
      /** The ids of the tabs that show the bot's task. */
      readonly taskTabs: () => ReadonlyArray<string>;
    };
  }
}

const world = new ConnectorListWorld();
world.connect("slack", "Acme", 1);
const query = new URLSearchParams(window.location.search);
if (query.get("sentry") !== "off") world.connect("sentry", "acme", 1);
const BOT = {
  taskId: EPIC_ID,
  botOwnerKey: OWNER_ID,
  botChatId: "chat-triage-bot",
  title: "Triage bot",
};
world.botDetails = { ...BOT, canEdit: true };
const THREAD = { chatId: "chat-deploy-thread", title: "Deploy thread" };
/** The one message each chat shows. */
const SAID: Readonly<Record<string, string>> = {
  [BOT.botChatId]: "What the bot's own chat says",
  [THREAD.chatId]: "What the deploy thread says",
};

const SENTRY: ConnectorTriggerDescriptor = {
  provider: "sentry",
  bindingSchema: {
    scopeKinds: ["project", "all"],
    triggers: [
      {
        kind: "issue.created",
        label: "Issue created",
        sender: "system",
        requiresExistingConversation: false,
        addressesBot: false,
        parameters: [],
      },
    ],
  },
  installs: [{ installKey: "S1", accountDisplayName: null }],
};

/** Sentry offers its triggers to an account once it is connected. */
function sentryDescriptor(): ConnectorTriggerDescriptor {
  return world.receivesEvents("sentry") ? SENTRY : { ...SENTRY, installs: [] };
}

/** The bot's window's reads, past what the connector list's cloud answers. */
function answerBotWindow(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  switch (request.op) {
    case "channels.list":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          channels: [{ provider: "slack", state: "not_connected" }],
        },
      };
    // The bot has its own Slack app, whose row opens "Listening in".
    case "slack-app.get":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          slackApp: {
            state: "connected",
            installKey: "00000000-0000-4000-8000-000000000001",
            name: BOT.title,
            openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
          },
        },
      };
    case "descriptors.list":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          descriptors: { providers: [sentryDescriptor()] },
        },
      };
    case "places.list":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          page: placesPage({
            places: [
              placeRow({
                place: "C1",
                name: "#alerts",
                receiverChatId: THREAD.chatId,
              }),
            ],
            counts: { places: 1, threads: 0 },
          }),
        },
      };
    default:
      return world.respondToBots(request);
  }
}

let holdListRead = false;
let releaseHeldRead: (() => void) | null = null;

/**
 * The connector list's runner, with the Personal environment the page reads. No
 * team has a computer, so this one's Personal can be changed.
 */
class PersonalConnectorRunner extends ConnectorPageRunner {
  override listRegisteredHosts(_token: string): Promise<HostListFetchResult> {
    return Promise.resolve({ kind: "ok", response: { hosts: [] } });
  }

  override listEnvironments(
    _token: string,
  ): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve({
      kind: "ok",
      list: {
        environments: [
          {
            environmentId: ENVIRONMENT_ID,
            ownerKind: "user",
            ownerId: OWNER_ID,
            roomId: "room-a",
            label: "Personal",
            effectiveRole: "owner",
            kind: "personal",
            hostCount: 1,
            providerHandle: null,
          },
        ],
      },
    });
  }
}

const runner = new PersonalConnectorRunner({
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: MINIMUM_HOST_VERSION,
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  environments: [],
  onRequest: (request) => {
    if (!holdListRead || !request.url.endsWith("/connector-services"))
      return world.respond(request);
    holdListRead = false;
    const held = Promise.withResolvers<void>();
    releaseHeldRead = held.resolve;
    return held.promise.then(async () => {
      const answer = await world.respond(request);
      if (answer === null) throw new Error("the list has no answer");
      return answer;
    });
  },
  answerBots: (request) =>
    Promise.resolve(
      request.op === "bots.list"
        ? {
            kind: "ok",
            answer: {
              op: request.op,
              bots: [{ ...BOT, taskTitle: "Fix the checkout bug" }],
            },
          }
        : answerBotWindow(request),
    ),
});

const connectorReturn = connectorReturnRunner(
  runner,
  new Map(),
  () => undefined,
);

const LISTED_CHATS: ChatRecordSummaryV116[] = [
  listedBotRow({
    chatId: BOT.botChatId,
    ownerUserId: BOT.botOwnerKey,
    originHostId: HOST_ID,
    title: BOT.title,
  }),
  {
    ...listedBotRow({
      chatId: THREAD.chatId,
      ownerUserId: BOT.botOwnerKey,
      originHostId: HOST_ID,
      title: THREAD.title,
    }),
    chatKind: "thread",
    parentChatId: BOT.botChatId,
    parentKind: "chat",
  },
];

const messengerFactory = newBotMessengerFactory("edit-bot-over-settings", {
  ...settingsHostHandlers,
  "environment.status": () =>
    environmentStatusFixture({ principal: { kind: "personal" } }),
  "epic.listChatRecords": () => ({
    kind: "snapshot",
    listStamp: null,
    chats: LISTED_CHATS,
    publicationRedirectRevision: null,
  }),
});
const queryClient = createPageQueryClient();

/** A later token for the same person and session family. */
function renewedToken(): string {
  const part = (value: object): string =>
    btoa(JSON.stringify(value)).replace(/=+$/, "");
  return [
    part({ alg: "RS256", typ: "JWT" }),
    part({ familyId: "fixture-family", iat: 2 }),
    "signature",
  ].join(".");
}

function refuseSentry(code: string): void {
  world.answer("status", {
    kind: "result",
    result: { kind: "refused", code, reason: null },
  });
  window.dispatchEvent(new Event("focus"));
}

function Layers(): ReactNode {
  const router = useRouter();
  const binding = useHostBinding();
  const auth = binding?.auth ?? null;
  const publish = useCallback(
    (modal: SystemTabModalApi) => {
      if (auth === null) return;
      window.__editBotOverSettings = {
        pathname: () => router.state.location.pathname,
        renewSignIn: () => {
          holdListRead = true;
          const { profile, contextMetadata } = useAuthStore.getState();
          return auth.ingestProjectedSessionSnapshot({
            status: "signed-in",
            token: renewedToken(),
            profile,
            contextMetadata,
            signedOutCause: null,
          });
        },
        listReadHeld: () => releaseHeldRead !== null,
        releaseListRead: () => releaseHeldRead?.(),
        openSettings: () =>
          modal.openSettings({
            section: "mcp-servers",
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          }),
        openTask: () => {
          activateTabIntent(
            router.navigate,
            openEpicTabIntent({ epicId: EPIC_ID, focus: undefined }),
            undefined,
          );
        },
        editBot: () => {
          // The task on screen has read its chats by the time a row is pressed.
          const task = OPEN_SESSION.store.getState();
          task.applyChatRecords(LISTED_CHATS, null);
          task.markChatRecordListAuthoritative();
          openBotSettings(EPIC_ID, BOT.botChatId, null, null);
        },
        editBotOverSettings: () =>
          openBotOverSettings({
            bot: BOT,
            initialTab: "triggers",
            triggersOn: null,
            opener: null,
            releaseAnchor: null,
          }),
        opened: connectorReturn.opened,
        connectSentry: () => {
          world.finish("sentry", "acme", 0);
          window.dispatchEvent(new Event("focus"));
        },
        takeSentryCode: () => world.takeCodes("sentry", "acme", 0),
        refuseSentry: () => refuseSentry("connector_provider_refused"),
        refuseSentryRole: () => refuseSentry("sentry_admin_required"),
        taskTabs: () =>
          Object.values(useEpicCanvasStore.getState().tabsById)
            .filter((tab) => tab?.epicId === EPIC_ID)
            .map((tab) => tab?.tabId ?? ""),
      };
    },
    [auth, router],
  );
  return <SettingsModalLayer onController={publish} />;
}

/** Stands in for the top-level tab host: the task's tab, kept once shown. */
function TaskSurface(): ReactNode {
  const shownTab = useRouterState({
    select: ({ location }) =>
      /^\/epics\/[^/]+\/([^/]+)/.exec(location.pathname)?.[1] ?? null,
  });
  const [keptTab, setKeptTab] = useState(shownTab);
  if (shownTab !== null && shownTab !== keptTab) setKeptTab(shownTab);
  if (keptTab === null) return null;
  const shown = shownTab !== null;
  const activity = { visible: shown, focused: shown };
  return (
    <div className={shown ? "flex min-w-0 flex-1" : "hidden"}>
      <TabSurfaceActivityProvider activity={activity}>
        <SurfacePresentationBoundary visible={shown} focused={shown}>
          <TaskPage
            tabId={keptTab}
            beside={<BotSettingsDialogMount epicId={EPIC_ID} />}
          />
        </SurfacePresentationBoundary>
      </TabSurfaceActivityProvider>
    </div>
  );
}

export function Shell(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={connectorReturn.runner}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <FixtureOrganizationContext>
                    <TabNavigationRouteBridge />
                    <EpicSessionControllerBridge />
                    <main className="flex min-w-0 flex-1 bg-background">
                      <Outlet />
                      <TaskSurface />
                    </main>
                    <Layers />
                    <BotOverSettings />
                    {/* The phone's side menu is mounted all along, parked. */}
                    {window.innerWidth < 768 ? (
                      <MobileNavDrawerSurface
                        open={false}
                        onOpenChange={() => undefined}
                        followsOpenDrag={false}
                        label="Menu"
                        widthClassName="w-4/5"
                      >
                        Menu
                      </MobileNavDrawerSurface>
                    ) : null}
                    <UnifiedConnectorConnectMount />
                    <StableTileSurfaceHost
                      renderRecordBody={renderHostedChatSurfaceBody}
                    />
                  </FixtureOrganizationContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const rootRoute = createRootRoute({ component: Shell });
const settingsPage = (): ReactNode => <SettingsSurface lastPath={null} />;
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <p className="p-4 text-foreground">Home</p>,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics/$epicId/$tabId",
      // `TaskSurface` draws the task.
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings",
      component: settingsPage,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/$section",
      component: settingsPage,
    }),
  ]),
  history: createMemoryHistory({
    initialEntries: [
      query.get("start") === "home" ? "/" : "/settings/mcp-servers",
    ],
  }),
});

// Nothing has read this task's chats yet.
OPEN_SESSION.store.setState({
  chatRecordListAuthoritative: false,
  permissionRole: "owner",
});
recordNegotiatedHostManifest(
  HOST_ID,
  buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
);
// The fixture has no socket to the computer, which the authority would wait
// for: report its local session as live so the lease is ready.
transportEvidenceRelay.sessionEstablished(
  HOST_ID,
  "edit-bot-over-settings-local",
  "local-ws",
  undefined,
);
recordNegotiatedStreamMethodVersions(
  HOST_ID,
  new Map([
    [
      "chat.subscribe",
      { major: 1, minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR },
    ],
  ]),
);
__setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
  queueMicrotask(() =>
    deliverChatSnapshot(callbacks, {
      id: chatId,
      title: chatId === THREAD.chatId ? THREAD.title : BOT.title,
      messages: moreMessages([SAID[chatId]]),
    }),
  );
  return stubChatStreamClient;
});
useSettingsStore.getState().setTheme("dark");
installTabSyncCoordinator({ readyPromise: Promise.resolve() });
useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
setSystemModalsAvailable(true);
await runner.signInFixture();

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={router} />);
