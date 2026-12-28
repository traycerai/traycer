import { useEffect, type ReactNode } from "react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import { TaskChatsWindow } from "@/components/chat-role-change/task-chats-window";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicMigrationSlice } from "@/stores/epics/open-epic/store";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  EDITOR_OF_LIVE_TASK,
  openLaneRig,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureSessionHostClient,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

const ME = "phone-owner";
const TAB_ID = "migration-phone-tab";
const { hostId } = mockLocalHostEntry;

const NOT_RUNNING = { phase: null, chunksDone: 0, chunksTotal: 0 } as const;
const WAIT: EpicMigrationSlice = {
  status: "running",
  phase: "upload",
  chunksDone: 1,
  chunksTotal: 3,
};
/** What the migration comes to, by the page's `mode`. `chats` has none. */
const MIGRATIONS = new Map<string, EpicMigrationSlice>([
  ["wait", WAIT],
  ["lesson", { ...NOT_RUNNING, status: "idle" }],
  ["failure", { ...NOT_RUNNING, status: "error", failureCode: "SOURCE" }],
  [
    "final-failure",
    { ...NOT_RUNNING, status: "error", failureCode: "CONTENT_IN_NEW_TASK" },
  ],
]);
const mode = new URLSearchParams(location.search).get("mode") ?? "";
const migration = MIGRATIONS.get(mode);

const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId,
    websocketUrl: "ws://127.0.0.1:9",
    version: "2.0.0",
    pid: 1,
    systemHostName: "Rowan",
    displayName: "Rowan",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const handlers: MockHandlerMap<HostRpcRegistry> = {
  "epic.previewChatRoleChange": () => ({
    kind: "supported",
    changes: [
      { from: "agent", to: "thread" },
      { from: "agent", to: "bot" },
      { from: "thread", to: "bot" },
    ],
    undo: false,
  }),
};
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "migration-phone",
  extra: handlers,
});
const client = createFixtureSessionHostClient({
  queryClient,
  requestId: () => crypto.randomUUID(),
  bearerToken: "migration-phone-token",
  handlers,
});
recordNegotiatedHostManifest(
  hostId,
  buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
);
useAuthStore
  .getState()
  .setSignedIn(
    { userId: ME, userName: "Owner", email: "owner@example.invalid" },
    { userId: ME, username: "Owner" },
    [],
  );
useWhatsNewStore.getState().close();

const rig = openLaneRig({ unaries: absentLaneUnaries() });
const { handle } = rig;
handleHostIds.set(handle, hostId);
rig.openLaneSockets();
rig.deliverStatusSnapshot("epoch", EDITOR_OF_LIVE_TASK);
rig.deliverStateSnapshot("epoch", "cold", 1);
useEpicCanvasStore.setState({
  tabsById: {
    [TAB_ID]: {
      tabId: TAB_ID,
      epicId: handle.epicId,
      name: "Stripe plan",
      surfaceMode: { kind: "epic" },
    },
  },
  openTabOrder: [TAB_ID],
  activeTabId: TAB_ID,
});

function chat(
  id: string,
  title: string,
  chatKind: ChatKind,
  parentId: string | null,
): ChatProjection {
  return chatProjection(id, {
    title,
    chatKind,
    parentId,
    hostId,
    userId: ME,
    createdAt: 1,
    oldHistory: { version: 1, state: "unfolded" },
  });
}

const chats = [
  chat("plan", "Stripe plan", "bot", null),
  { ...chat("refunds", "Refund rules", "thread", "plan"), threadOf: "plan" },
  chat("handler", "Webhook handler", "agent", "plan"),
  chat("tests", "Webhook tests", "agent", "plan"),
  // More than a phone shows at once.
  ...Array.from({ length: 12 }, (_, i) =>
    chat(`bot-${String(i)}`, `Bot ${String(i + 1)}`, "bot", null),
  ),
];
handle.store.setState({
  hasCurrentStatusSnapshot: true,
  chatRecordListAuthoritative: true,
  chatRecordListCycle: handle.store.getState().statusCycle,
  chats: {
    allIds: chats.map(({ id }) => id),
    byId: Object.fromEntries(chats.map((each) => [each.id, each])),
  },
  lesson: { state: "expected" },
  ...(migration === undefined ? {} : { migration: WAIT }),
});

export function MigrationWindowPhone(): ReactNode {
  const binding = useHostBinding();
  useEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "migration-phone-token" }),
    );
  }, [binding]);
  // The big window shows a failure and the lesson only after its wait.
  useEffect(() => {
    if (migration === undefined || migration === WAIT) return;
    handle.store.setState({
      migration,
      ...(migration.status === "idle"
        ? { lesson: { state: "due", migratedAt: 2, hideForOtherTasks: "off" } }
        : {}),
    });
  }, []);
  return (
    <div className="relative h-safe-dvh w-safe-dvw bg-background text-foreground">
      <EpicSessionContext value={handle}>
        <EpicSessionHostClientContext value={client}>
          {migration === undefined ? (
            <TaskChatsWindow
              epicId={handle.epicId}
              tabId={TAB_ID}
              onClose={() => undefined}
            />
          ) : (
            <EpicMigrationModal
              tabId={TAB_ID}
              cloudChats={PENDING_CLOUD_CHATS}
            />
          )}
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </div>
  );
}

mountFixturePage(() => (
  <ThemeProvider>
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <MigrationWindowPhone />
    </FixtureProviders>
  </ThemeProvider>
));
