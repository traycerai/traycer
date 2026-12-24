import { useEffect, type ReactNode } from "react";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { CanvasDraftTile } from "@/components/epic-canvas/renderers/__tests__/canvas-draft-tile";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createBotThread,
  type BotThreadAnchor,
} from "@/lib/bots-in-tasks/start-thread";
import { useHostBinding } from "@/lib/host";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A new thread's draft, in real Chrome: the real draft tile with its real
 * message box, opened by the real "Create thread" action from a bot's message.
 * `?message=long` starts it from one longer than the window, and
 * `?message=person` from a person's.
 */

const EPIC_ID = "thread-draft-epic";
const HOST_ID = "thread-draft-host";
const OWNER_ID = "thread-draft-owner";
const BOT_ID = "thread-draft-bot";

const SHORT =
  "The fix is written: tapping the notification now **opens the chat**.\n\nI'm running the tests on it now.";

function anchor(): BotThreadAnchor {
  const variant = new URLSearchParams(window.location.search).get("message");
  const at = Date.now();
  if (variant === "person")
    return {
      messageId: "message",
      at,
      text: "Fix the bell.\nOn mobile too.",
      from: "person",
    };
  const text =
    variant === "long"
      ? Array.from(
          { length: 60 },
          (_, index) => `Paragraph ${String(index + 1)} of the message.`,
        ).join("\n\n")
      : SHORT;
  return { messageId: "message", at, text, from: "bot" };
}

const META: EarlyMetaEpic = {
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
    createdBy: OWNER_ID,
    version: "1",
  },
  permissionRole: "editor",
  repos: [],
  workspaces: [],
  repoMapping: [],
  workspaceFolders: [],
  unresolvedRepos: [],
};

const queryClient = createPageQueryClient();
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
  requestIdPrefix: "thread-draft-message",
  extra: {
    "worktree.listBindingsForEpic": () => ({ rows: [], folderlessCwd: null }),
    "worktree.getBinding": () => ({ binding: null, missingWorktreePaths: [] }),
    "epic.getChatRunSettings": () => ({
      settings: {
        harnessId: "claude",
        model: "claude-sonnet",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
        ultracode: false,
      },
    }),
  },
});

useAuthStore
  .getState()
  .setSignedIn(
    { userId: OWNER_ID, userName: OWNER_ID, email: `${OWNER_ID}@test.dev` },
    { userId: OWNER_ID, username: OWNER_ID },
    [],
  );

const SESSION = openFixtureSessionAtHost(
  { epicId: EPIC_ID, userId: OWNER_ID, context: META },
  HOST_ID,
);
handleHostIds.set(SESSION, HOST_ID);
const bot = chatProjection(BOT_ID, {
  title: "Builder",
  chatKind: "bot",
  hostId: HOST_ID,
  userId: OWNER_ID,
  ownedByViewer: true,
});
SESSION.store.setState({
  chats: { allIds: [BOT_ID], byId: { [BOT_ID]: bot } },
});
if (__getOpenEpicRegistryForTests().peek(EPIC_ID) !== SESSION)
  throw new Error("the task is not open");

const TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
createBotThread(EPIC_ID, BOT_ID, anchor(), null);

function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  useEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
  }, [binding]);
  return props.children;
}

function DraftPane(): ReactNode {
  const instanceId = useEpicCanvasStore(
    (state) =>
      Object.values(state.canvasByTabId[TAB_ID]?.tilesByInstanceId ?? {}).find(
        (tile) => tile?.type === "chat-draft",
      )?.instanceId,
  );
  if (instanceId === undefined) return null;
  return (
    <CanvasDraftTile epicId={EPIC_ID} tabId={TAB_ID} instanceId={instanceId} />
  );
}

export function ThreadDraftMessageFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <RequestContext>
        <EpicSessionContext value={SESSION}>
          <div
            data-testid="pane"
            className="h-safe-dvh bg-canvas text-canvas-foreground"
          >
            <DraftPane />
          </div>
        </EpicSessionContext>
      </RequestContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => (
  <ThemeProvider>
    <ThreadDraftMessageFixture />
  </ThemeProvider>
));
