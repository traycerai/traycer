import { type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useTabsStore } from "@/stores/tabs/store";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
  openFixtureSession,
  ROW_QUERY_HANDLERS,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

const EPIC_ID = "task-panel-bots-resize-epic";
const HOST_ID = "task-panel-bots-resize-host";
const TAB_ID = "task-panel-bots-resize-tab";
const parameters = new URLSearchParams(window.location.search);
const profiling = parameters.get("profile") === "1";
const phone = parameters.get("phone") === "1";
const native = phone || parameters.get("native") === "1";
if (native) {
  setMobileApp(true);
  setMobileAppPlatform("ios");
  setPhoneLayoutOnly(true);
  document.documentElement.classList.add("traycer-mobile-client");
  await import("../../../../mobile/src/web/index.native.css");
}
const ARCHIVED_BOT_IDS = Array.from(
  { length: profiling ? 3_560 : 90 },
  (_, index) => `task-panel-resize-archived-${String(index).padStart(3, "0")}`,
);
const NOW = Date.now();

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
SESSION.store.setState({
  chats: {
    allIds: ARCHIVED_BOT_IDS,
    byId: Object.fromEntries(
      ARCHIVED_BOT_IDS.map((id, index) => [
        id,
        chatProjection(id, {
          title:
            index === 40 || index === 60 || index === 89
              ? `Archived helper ${String(index).padStart(3, "0")} with a naturally wrapping title ${"for the weekly release notes ".repeat(5)}`
              : `Archived helper ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          hostId: HOST_ID,
          userId: "task-panel-resize-owner",
          createdAt: NOW - 120_000 + index,
          updatedAt: NOW - 60_000 + index,
          archivedAt: NOW - 30_000,
        }),
      ]),
    ),
  },
});
useLeftPanelStore
  .getState()
  .setChatArchiveVisibility(
    EPIC_ID,
    profiling
      ? CHAT_ARCHIVE_VISIBILITY.Unarchived
      : CHAT_ARCHIVE_VISIBILITY.All,
  );
if (profiling)
  Object.assign(window, {
    __showArchivedForProfile: () =>
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All),
  });

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const sessionHostClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "task-panel-bots-profile-session",
  bearerToken: "fixture",
  handlers: ROW_QUERY_HANDLERS,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-bots-resize",
  extra: ROW_QUERY_HANDLERS,
});

const viewTabId = phone
  ? useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task")
  : TAB_ID;
if (phone) {
  const ref = { kind: "epic" as const, id: viewTabId };
  useTabsStore.getState().ensurePresent(ref);
  useTabsStore.getState().focusRef(ref);
  useTaskPanelStore.getState().showView(viewTabId, "bots");
  useMobileTaskPanelStore.getState().setOpen(viewTabId, true);
}

export function TaskPanelBotsResizeFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={sessionHostClient}>
          <EpicViewTabContext value={viewTabId}>
            <TabHostContext value={HOST_ID}>
              <BrowserSessionsProvider epicId={EPIC_ID}>
                <SnapshotLoadingProvider
                  value={{ snapshotLoaded: true, snapshotFetchError: null }}
                >
                  <TeammateTaskBotsContext value={[]}>
                    {phone ? (
                      <main className="h-safe-dvh bg-canvas text-canvas-foreground">
                        <MobileTaskPanelDrawer
                          epicId={EPIC_ID}
                          tabId={viewTabId}
                          frontInstanceId={null}
                        />
                      </main>
                    ) : (
                      <main className="bg-canvas p-4 text-canvas-foreground">
                        <div
                          data-testid="task-panel-bots-scrollport"
                          className="min-h-0 overflow-y-auto px-2 pt-1.5 pb-2"
                          style={{
                            height: profiling ? 680 : 460,
                            overflowY: "auto",
                            width: profiling ? 360 : 320,
                          }}
                        >
                          <TaskPanelBotsTab
                            epicId={EPIC_ID}
                            tabId={TAB_ID}
                            sessionHostId={HOST_ID}
                            bots={[]}
                            frontBotId={null}
                          />
                        </div>
                      </main>
                    )}
                  </TeammateTaskBotsContext>
                </SnapshotLoadingProvider>
              </BrowserSessionsProvider>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <TaskPanelBotsResizeFixture />);
