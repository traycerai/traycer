import { useMemo, type ReactElement, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";

/**
 * What the bots view of a bot's chat needs around the transcript, which the
 * plain windowed fixture does not carry: the host runtime and query client,
 * an epic session that lists the chat as a bot's, the tab's host and view,
 * and a router. Built only when the page opens `?view=bots`.
 */
const VIEWER_ID = "owner-scroll";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(epicId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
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
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

export function BotsViewProviders(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly children: ReactNode;
}): ReactElement {
  const { epicId, chatId, hostId, children } = props;
  const parts = useMemo(() => {
    const session = openFixtureSession({
      epicId,
      userId: null,
      meta: makeMeta(epicId),
      seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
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
            updatedAt: 1,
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
    return {
      session,
      queryClient: new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      }),
      runnerHost: createFixtureRunnerHost(),
      messengerFactory: createFixtureMessengerFactory({
        requestIdPrefix: "bots-view-tail",
        extra: {},
      }),
    };
  }, [epicId, chatId, hostId]);
  const router = useMemo(
    () =>
      buildRouter(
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
        </FixtureProviders>,
      ),
    [parts, hostId, children],
  );
  return <RouterProvider router={router} />;
}

/** A one-route router that draws `root` at "/". */
function buildRouter(root: ReactNode) {
  const rootRoute = createRootRoute({ component: () => root });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}
