import { useEffect, useRef, useState } from "react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { providerProfile } from "@/components/chat/fallback/__tests__/fallback-fixtures";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { FirstTaskLandingGuide } from "@/components/onboarding/first-task-guide";
import { Toaster } from "@/components/ui/sonner";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { hostRpcRegistry, useHostBinding } from "@/lib/host";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  EDITOR_OF_LIVE_TASK,
  openLaneRig,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureSessionHostClient,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

const { hostId } = mockLocalHostEntry;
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
const queryClient = createPageQueryClient();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "migration",
  extra: {
    "providers.list": () => ({
      native: null,
      providers: [
        {
          ...providerRow("codex", { status: "installed" }),
          profiles: [
            providerProfile({
              profileId: "ambient",
              kind: "ambient",
              label: "Codex",
              authenticated: true,
            }),
          ],
        },
      ],
    }),
    "environment.status": () =>
      environmentStatusFixture({
        planes: { records: "local", broker: "local", room: "local" },
      }),
  },
});
const client = createFixtureSessionHostClient({
  queryClient,
  requestId: () => crypto.randomUUID(),
  bearerToken: "lesson-token",
  handlers: { "epic.closeMigrationLesson": () => ({ outcome: "saved" }) },
});
recordNegotiatedHostManifest(
  hostId,
  buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
);
useAuthStore
  .getState()
  .setSignedIn(
    { userId: "ash", userName: "Ash", email: "ash@example.invalid" },
    { userId: "ash", username: "Ash" },
    [],
  );
useOnboardingStore.setState({ completedAt: 1, moveInvitationAnswered: false });
// A text size that puts the footer on a whole pixel, as the notice is.
useSettingsStore.setState({ theme: "dark", uiFontSize: 16 });
useWhatsNewStore.getState().close();

// The migration wait and its lesson use the same task window. Give Close a
// real tab to remove and Continue a host that acknowledges the lesson.
const rig = openLaneRig({ unaries: absentLaneUnaries() });
const { handle } = rig;
handleHostIds.set(handle, hostId);
rig.openLaneSockets();
rig.deliverStatusSnapshot("epoch", EDITOR_OF_LIVE_TASK);
rig.deliverStateSnapshot("epoch", "cold", 1);
const tabId = "lesson";
useEpicCanvasStore.setState({
  tabsById: {
    [tabId]: {
      tabId,
      epicId: handle.epicId,
      name: "Garden",
      surfaceMode: { kind: "epic" },
    },
  },
  openTabOrder: [tabId],
  activeTabId: tabId,
});
useTabsStore.getState().ensurePresent({ kind: "epic", id: tabId });
// Enough rows to fill the space right up to the footer.
const chats = Array.from({ length: 16 }, (_, i) =>
  chatProjection(String(i), {
    title: i === 15 ? "Final review" : "Garden plan " + String(i + 1),
    chatKind: "bot",
    createdAt: i + 1,
  }),
);
const wait = new URLSearchParams(location.search).has("wait");
function showTask() {
  handle.store.setState({
    hasCurrentStatusSnapshot: true,
    chatRecordListAuthoritative: true,
    chatRecordListCycle: handle.store.getState().statusCycle,
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    lesson: wait
      ? { state: "expected" }
      : { state: "due", migratedAt: 100, hideForOtherTasks: "off" },
    migration: {
      status: wait ? "running" : "idle",
      phase: wait ? "prepare" : null,
      chunksDone: 0,
      chunksTotal: 0,
    },
  });
}

declare global {
  interface Window {
    migrationInvitation: {
      invite: () => void;
      openTask: () => void;
      links: readonly string[];
      requestedMove: () => boolean;
    };
  }
}

export function MigrationInvitation() {
  const binding = useHostBinding();
  const [invite, setInvite] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (binding === null) return;
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    window.migrationInvitation = {
      invite: () => setInvite(true),
      openTask: () => {
        showTask();
        setOpen(true);
      },
      links: runnerHost.openedExternalLinks,
      requestedMove: () =>
        useOnePlanMoveStore.getState().request?.to?.kind === "personal",
    };
  }, [binding]);
  const root = useRef<HTMLDivElement>(null);
  const tabOpen = useEpicCanvasStore((state) =>
    state.openTabOrder.includes(tabId),
  );
  return (
    <div
      className="relative h-screen w-screen bg-background text-foreground"
      ref={root}
    >
      <Toaster />
      <FirstTaskLandingGuide
        rootRef={root}
        workspaceFolders={null}
        enabled={invite}
      />
      {open && tabOpen ? (
        <EpicSessionContext value={handle}>
          <EpicSessionHostClientContext value={client}>
            <EpicMigrationModal
              tabId={tabId}
              cloudChats={PENDING_CLOUD_CHATS}
            />
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      ) : null}
    </div>
  );
}

mountFixturePage(() => (
  <FixtureProviders
    queryClient={queryClient}
    runnerHost={runnerHost}
    messengerFactory={messengerFactory}
  >
    <ThemeProvider>
      <MigrationInvitation />
    </ThemeProvider>
  </FixtureProviders>
));
