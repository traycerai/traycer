/**
 * The owner of each open task's held chats: it reads through a session one of
 * the task's tabs already has, whether or not a surface of it is mounted.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TaskChatOwners } from "@/components/layout/task-chat-owners";
import {
  LOOKUP_EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  negotiateChatList,
  openLookupSession,
  signInLookupViewer,
  type LookupComputer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { resetTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { HeaderTab } from "@/stores/tabs/types";

/** The tabs that hold the task's session; a parked task has none. */
const alive = vi.hoisted(
  (): { tabs: string[]; session: OpenedStoreForTest | null } => ({
    tabs: [],
    session: null,
  }),
);

vi.mock("@/lib/registries/epic-session-controller", () => ({
  getEpicSessionController: () => ({
    subscribe: () => () => undefined,
    readTabSnapshot: (_epicId: string, tabId: string) =>
      alive.tabs.includes(tabId) ? snapshots.held : snapshots.parked,
  }),
}));

const snapshots = vi.hoisted(
  (): {
    held: {
      handle: OpenedStoreForTest | null;
      sessionHostClient: LookupComputer["client"] | null;
    };
    parked: { handle: null; sessionHostClient: null };
  } => ({
    held: { handle: null, sessionHostClient: null },
    parked: { handle: null, sessionHostClient: null },
  }),
);

let computer: LookupComputer;

beforeEach(async () => {
  await resetTabRecoveryHistory();
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(17);
  const session = openLookupSession();
  session.store.getState().markChatRecordListAuthoritative();
  alive.session = session;
  snapshots.held.handle = session;
  computer = lookupComputer(LOOKUP_VIEWER);
  snapshots.held.sessionHostClient = computer.client;
  const store = useEpicCanvasStore.getState();
  store.openTileInTab(store.openEpicTab(LOOKUP_EPIC_ID, "Task"), {
    id: "w",
    instanceId: "inst-w",
    type: "chat",
    name: "w",
    hostId: LOOKUP_HOST_ID,
  });
});

afterEach(async () => {
  cleanup();
  alive.session?.dispose();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  await resetTabRecoveryHistory();
});

function tab(id: string): HeaderTab {
  return {
    kind: "epic",
    id,
    epicId: LOOKUP_EPIC_ID,
    route: `/epics/${LOOKUP_EPIC_ID}/${id}`,
    name: "Task",
    hostId: null,
    icon: null,
    canClose: true,
    canDuplicate: false,
    canOpenInNewWindow: false,
  };
}

async function mountOwners(): Promise<void> {
  render(<TaskChatOwners tabs={[tab("first"), tab("second")]} />);
  await act(async () => {
    await Promise.resolve();
  });
}

describe("<TaskChatOwners />", () => {
  it.each([
    ["any tab of the task holds a session", ["second"], [["w"]]],
    ["both do", ["first", "second"], [["w"]]],
    ["the task is parked", [], []],
  ])("reads what it should while %s", async (_label, tabs, reads) => {
    alive.tabs = tabs;

    await mountOwners();

    await waitFor(() => {
      expect(computer.asked()).toEqual(reads);
    });
  });
});
