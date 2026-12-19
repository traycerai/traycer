import { act } from "@testing-library/react";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  clientsByHostId,
  feedMode,
  harnessRequestUsers,
  indicatorReadBehavior,
  observedDirectories,
  resetTaskIndicatorChatsHosts,
  servingHost,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-state";
import {
  createHarnessForHosts,
  type Harness,
  type OwnedIndicatorRows,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-fixture";
import {
  createLookupHost,
  LOOKUP_VIEWER,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { __resetAgentActivityStoreForTests } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

export const DISCOVERY_EPIC = "epic-lookups";
export const DISCOVERY_TAB_ID = "tab-discovery";
export const BOT = "bot-b";
export const ARCHIVED = "worker-archived";
export const VISIBLE = "worker-visible";

export type Coverage = "whole" | "unarchived";

export interface Arranged {
  readonly session: OpenedStoreForTest;
  readonly harness: Harness;
  readonly lookup: LookupHost;
  /** The selection authority whose leases decide which hosts can be asked. */
  readonly leases: SelectionAuthorityFixture;
}

/** A chat of the viewer on `hostId`. */
export function ownedChat(
  id: string,
  hostId: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title: id,
    hostId,
    userId: LOOKUP_VIEWER,
    ownedByViewer: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

/** The chats a task's list holds: its bot and one unarchived worker, and the archived worker only under `whole`. */
export function listedChats(
  coverage: Coverage,
  hostId: string,
): ChatProjection[] {
  const bot = ownedChat(BOT, hostId, { chatKind: "bot" });
  const visible = ownedChat(VISIBLE, hostId, {
    chatKind: "agent",
    parentId: BOT,
    updatedAt: 6,
  });
  const archived = ownedChat(ARCHIVED, hostId, {
    chatKind: "agent",
    parentId: BOT,
    updatedAt: 5,
    archivedAt: 5,
  });
  return coverage === "whole" ? [bot, archived, visible] : [bot, visible];
}

/** Holds `chats` in the session the way a read by id does: as the host's rows for them. */
export function holdChats(
  session: Pick<OpenedStoreForTest, "store">,
  chats: ReadonlyArray<ChatProjection>,
): void {
  const state = session.store.getState();
  state.applyLookedUpChatRows(
    chats.map((chat) =>
      lookupRow(chat.id, {
        title: chat.title,
        ...(chat.hostId === null ? {} : { originHostId: chat.hostId }),
        parentChatId: chat.parentId,
        chatKind: chat.chatKind,
        archived: chat.archivedAt !== null,
        archivedAt: chat.archivedAt,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
      }),
    ),
    LOOKUP_VIEWER,
    state.chatIngestSeq,
  );
}

/** The strip draws the Activity view, expanded on the left: it lists live agents. */
export function drawActivityView(): void {
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
    arrangement: {
      ...DEFAULT_ARRANGEMENT,
      tabStripPlacement: "left",
      sideStripView: "activity",
    },
  });
}

/**
 * Opens the task's session holding `chats` under `coverage`, with a requester
 * for each of `hostIds` signed in as the viewer, and the host that serves
 * reads by id answering each id with an archived chat of `readHostId`.
 */
export function arrangeDiscovery(input: {
  readonly coverage: Coverage;
  readonly chats: ReadonlyArray<ChatProjection>;
  readonly hostIds: ReadonlyArray<string>;
  readonly rows: OwnedIndicatorRows;
}): Arranged {
  feedMode.value = "local";
  signInLookupViewer(LOOKUP_VIEWER);
  for (const hostId of input.hostIds) {
    if (!harnessRequestUsers.has(hostId)) {
      harnessRequestUsers.set(hostId, LOOKUP_VIEWER);
    }
  }
  drawActivityView();
  const session = openLookupSession();
  session.store.setState({
    chatListCoverage: input.coverage,
    chatRecordListAuthoritative: true,
    snapshotLoaded: true,
  });
  holdChats(session, input.chats);
  act(() => {
    __getOpenEpicRegistryForTests().acquire(DISCOVERY_EPIC, () => session);
  });
  useEpicCanvasStore
    .getState()
    .openEpicTabWithId(DISCOVERY_TAB_ID, DISCOVERY_EPIC, "Task");
  const harness = createHarnessForHosts(input.rows, input.hostIds);
  const lookup = createLookupHost(13, LOOKUP_VIEWER);
  lookup.answer = (ids) => ({
    kind: "rows",
    chats: ids.map((id) =>
      lookupRow(id, {
        originHostId: input.hostIds[0] ?? "",
        archived: id === ARCHIVED,
        archivedAt: id === ARCHIVED ? 5 : null,
      }),
    ),
    absent: [],
    notChat: [],
  });
  const leases = mountTestSelectionAuthority({
    hosts: input.hostIds.map((hostId) => ({
      hostId,
      kind: "remote",
      teamOwned: false,
      route: "relay",
    })),
    readyComputers: input.hostIds,
    pool: "disabled",
  });
  return { session, harness, lookup, leases };
}

/** Everything the arrangement and the mounted hooks left in module state. */
export function resetDiscoveryState(arranged: Arranged | null): void {
  disposeAllChatSessions();
  __getOpenEpicRegistryForTests().disposeAll();
  if (arranged !== null) {
    arranged.session.dispose();
    arranged.harness.queryClient.clear();
    arranged.lookup.queryClient.clear();
  }
  feedMode.value = "local";
  servingHost.value = null;
  clientsByHostId.value = new Map();
  observedDirectories.value = [];
  indicatorReadBehavior.hostId = null;
  indicatorReadBehavior.mode = "normal";
  resetTaskIndicatorChatsHosts();
  useCloudNotificationsStore.setState(
    useCloudNotificationsStore.getInitialState(),
    true,
  );
  __resetHostNotificationsStoreForTests();
  __resetAgentActivityStoreForTests();
  useAppLocalNotificationsStore.getState().resetForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLayoutStore.setState(DEFAULT_LAYOUT_SNAPSHOT);
  useSideTabStripStore.setState(useSideTabStripStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  resetNegotiatedManifests();
}

/** The selection authority confirms `hostId` dead: it cannot be asked. */
export function killLease(arranged: Arranged, hostId: string): void {
  arranged.leases.goCold(hostId);
}

/** `hostId` holds a live session again, so its lease is ready. */
export function reviveLease(arranged: Arranged, hostId: string): void {
  arranged.leases.connectComputer(hostId);
}
