import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { MockMethodHandler } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createContext,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import { createPageQueryClient } from "./page-query-client";

/**
 * What the bots view of a bot's chat needs around the transcript, which the
 * plain windowed fixture does not carry: the host runtime and query client,
 * an epic session that lists the chat as a bot's, the tab's host and view,
 * and a router. Built only when the page opens `?view=bots`.
 */
const VIEWER_ID = "owner-scroll";
const BotsViewRouteContent = createContext<ReactNode>(null);

function BotsViewRoute(): ReactElement {
  return <>{useContext(BotsViewRouteContent)}</>;
}

function makeMeta(epicId: string): EarlyMetaEpic {
  return {
    epicLight: {
      id: epicId,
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

export function BotsViewProviders(props: {
  readonly runner?: MockRunnerHost;
  readonly lookup?: MockMethodHandler<HostRpcRegistry, "chat.unreadReplies">;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  /** When the person last saw the chat and when it was last written; `null`
   *  for a chat with nothing new. */
  readonly reading: {
    readonly lastSeenAt: number;
    readonly updatedAt: number;
  } | null;
  readonly children: ReactNode;
}): ReactElement {
  const { epicId, chatId, hostId, reading, children, runner, lookup } = props;
  const parts = useMemo(() => {
    const session = openFixtureSession({
      epicId,
      userId: null,
      context: makeMeta(epicId),
    });
    handleHostIds.set(session, hostId);
    session.store.setState({
      chats: {
        allIds: [chatId],
        byId: {
          [chatId]: chatProjection(chatId, {
            title: "Release helper",
            hostId,
            userId: VIEWER_ID,
            chatKind: "bot",
            createdAt: 1,
            updatedAt: reading?.updatedAt ?? 1,
          }),
        },
      },
    });
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: VIEWER_ID,
        userName: "Owner",
        email: "owner@example.com",
      },
    });
    // Before the transcript mounts: what is new is read as it comes on screen.
    if (reading !== null) {
      useThreadReadStore.getState().markThreadSeen(chatId, reading.lastSeenAt);
    }
    return {
      session,
      queryClient: createPageQueryClient(),
      runnerHost: runner ?? createFixtureRunnerHost(),
      messengerFactory: createFixtureMessengerFactory({
        requestIdPrefix: "bots-view-tail",
        extra: lookup ? { "chat.unreadReplies": lookup } : {},
      }),
    };
  }, [epicId, chatId, hostId, reading, runner, lookup]);
  const { router, content } = useMemo(() => {
    const rootRoute = createRootRoute({
      component: BotsViewRoute,
    });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    });
    return {
      router: createRouter({
        routeTree: rootRoute.addChildren([indexRoute]),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      }),
      content: (
        <FixtureProviders
          queryClient={parts.queryClient}
          runnerHost={parts.runnerHost}
          messengerFactory={parts.messengerFactory}
        >
          <EpicSessionContext value={parts.session}>
            <EpicViewTabContext value="view-tab">
              <TabHostContext value={hostId}>{children}</TabHostContext>
            </EpicViewTabContext>
          </EpicSessionContext>
        </FixtureProviders>
      ),
    };
  }, [parts, hostId, children]);
  return (
    <BotsViewRouteContent value={content}>
      <RouterProvider router={router} />
    </BotsViewRouteContent>
  );
}
