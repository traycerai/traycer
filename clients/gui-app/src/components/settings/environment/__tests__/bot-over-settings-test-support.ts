import { afterEach, beforeEach, vi } from "vitest";
import { act } from "@testing-library/react";
import { resetNegotiatedStreamVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  KEY,
  OWNER_ID,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { installEpicSessionControllerEnvironment } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { defaultTestEpicSessionEnvironment } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

/** The session a held task is given; null: it can't be built. */
const built = vi.hoisted((): { handle: OpenedStoreForTest | null } => ({
  handle: null,
}));

vi.mock(
  "@/lib/registries/epic-session-handle-factory",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/registries/epic-session-handle-factory")
    >()),
    createEpicSessionHandle: () => {
      if (built.handle === null) throw new Error("the worker did not start");
      return built.handle;
    },
  }),
);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
}));

vi.mock(
  "@/hooks/settings/use-settings-presence",
  () => import("./settings-presence-stand-in"),
);

/** What the Settings overlay's close was asked for. */
export const closeSettings = vi.fn();

export const BOT = { ...KEY, title: "Triage Bot" };

/** Makes the task unbuildable: its session never starts. */
export function dropTaskHandle(): void {
  built.handle?.dispose();
  built.handle = null;
}

export function taskHandle(): OpenedStoreForTest {
  if (built.handle === null) throw new Error("no session for the task");
  return built.handle;
}

/**
 * Gives the task's next build a new session, as the app does: a released one
 * is disposed with what it had read.
 */
export function buildTaskHandle(): void {
  built.handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handleHostIds.set(built.handle, HOST_ID);
}

/** The task's chat list arrives, with the bot in it or without. */
export function readList(withBot: boolean): void {
  const chats = withBot
    ? [
        chatProjection(BOT_ID, {
          title: BOT.title,
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
        }),
      ]
    : [];
  act(() => {
    taskHandle().store.setState({
      chats: {
        allIds: chats.map((chat) => chat.id),
        byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
      snapshotLoaded: true,
      chatRecordListAuthoritative: true,
      permissionRole: "owner",
    });
  });
}

/**
 * Gives the bot's task a session the test fills, and Settings an overlay whose
 * close is recorded.
 */
export function setupHeldTask(): void {
  beforeEach(() => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: HOST_ID,
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
      ],
      localHostId: HOST_ID,
      readyComputers: [HOST_ID],
    });
    installEpicSessionControllerEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      artifactIndexLane: null,
    });
    buildTaskHandle();
    closeSettings.mockClear();
    setSystemTabModalApi({
      active: {
        kind: "settings",
        section: "mcp-servers",
      },
      openSettings: () => undefined,
      openHistory: () => undefined,
      close: closeSettings,
      setSection: () => undefined,
      isOverlayActive: (kind) => kind === "settings",
    });
  });

  afterEach(() => {
    setSystemTabModalApi(null);
    resetNegotiatedStreamVersions();
    __getOpenEpicRegistryForTests().disposeAll();
    built.handle?.dispose();
    built.handle = null;
  });
}
