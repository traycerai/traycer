import { useCallback, type ReactNode } from "react";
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
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { listedBotRow } from "@/components/settings/environment/__tests__/listed-bot-row";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
} from "@/lib/host";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { ConnectorListWorld, ENVIRONMENT_ID } from "./connector-list-world";
import { ConnectorPageRunner } from "./connector-page-runner";
import {
  EPIC_ID,
  HOST_ID,
  newBotMessengerFactory,
  OPEN_SESSION,
  OWNER_ID,
} from "./new-bot-chat-support";
import { RequestContext } from "./new-bot-chat-views";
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
 * computer lists its chats once somebody asks.
 */

declare global {
  interface Window {
    __editBotOverSettings?: {
      readonly pathname: () => string;
      /** Renews the sign-in, and holds the list's next read until released. */
      readonly renewSignIn: () => Promise<void>;
      readonly listReadHeld: () => boolean;
      readonly releaseListRead: () => void;
    };
  }
}

const world = new ConnectorListWorld();
world.connect("slack", "Acme", 1);
world.connect("sentry", "acme", 1);
const BOT = {
  taskId: EPIC_ID,
  botOwnerKey: OWNER_ID,
  botChatId: "chat-triage-bot",
  title: "Triage bot",
};
world.botDetails = { ...BOT, canEdit: true };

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
        : world.respondToBots(request),
    ),
});

const messengerFactory = newBotMessengerFactory("edit-bot-over-settings", {
  ...settingsHostHandlers,
  "epic.listChatRecords": () => ({
    kind: "snapshot",
    listStamp: null,
    chats: [
      listedBotRow({
        chatId: BOT.botChatId,
        ownerUserId: BOT.botOwnerKey,
        originHostId: HOST_ID,
        title: BOT.title,
      }),
    ],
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

function Layers(): ReactNode {
  const router = useRouter();
  const binding = useHostBinding();
  const auth = binding?.auth ?? null;
  const publish = useCallback(() => {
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
    };
  }, [auth, router]);
  return <SettingsModalLayer onController={publish} />;
}

export function Shell(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runner}>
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
                    </main>
                    <Layers />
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
      path: "/settings",
      component: settingsPage,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/$section",
      component: settingsPage,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/settings/mcp-servers"] }),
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
useSettingsStore.getState().setTheme("dark");
useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
setSystemModalsAvailable(true);
await runner.signInFixture();

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={router} />);
