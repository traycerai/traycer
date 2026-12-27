/**
 * A team's computer keeps its chats in the team's name, while the member who
 * makes one has a row under their own until the team's is in. A press on either
 * row is a press on the one chat, so it comes to the tab that already has it.
 */
import { act, renderHook } from "@testing-library/react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  computer,
  offline,
  teamComputer,
} from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { useOpenCloudTaskChat } from "@/components/task-bots/task-panel/use-open-cloud-task-chat";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { queryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { showChatTabAs } from "./chat-tab-shown-as";

const EPIC_ID = "epic-team-chat";
const CHAT_ID = "chat-team";
const HOST_ID = "host-team";
const TEAM_ID = "team-1";
/** The signed-in person `showChatTabAs` leaves signed in. */
const CREATOR = "viewer";
const ENV = "env_team";

const TAB: EpicCanvasTileRef = {
  id: CHAT_ID,
  instanceId: "instance-chat",
  type: "chat",
  name: "Team chat",
  hostId: HOST_ID,
};
const NEIGHBOUR: EpicCanvasTileRef = {
  id: "neighbour",
  instanceId: "instance-neighbour",
  type: "chat",
  name: "Neighbour",
  hostId: HOST_ID,
};
const TEAM_COPY = makePublishedChatTileRef({
  taskId: EPIC_ID,
  chatId: CHAT_ID,
  ownerUserId: ENV,
  ownerHostId: HOST_ID,
  name: "Team chat",
  hostId: HOST_ID,
});

const unmounts: Array<() => void> = [];
let tabId = "";

function directoryHolds(entry: HostDirectoryEntry): void {
  installHostConnectionRegistrySource({
    directory: {
      findById: (id) => (id === entry.hostId ? entry : null),
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

function knowTeamEnvironment(): void {
  publishEnvironmentArmScope(
    {
      poolHostId: "pool-host",
      client: new FakeStreamClient(true),
      viewerId: CREATOR,
      environmentIds: [ENV],
      environmentIdByTeamId: new Map([[TEAM_ID, ENV]]),
      supported: new Set(),
    },
    "ready",
    false,
  );
}

const PERSONAL_CLOUD_ROW: CloudChatSummaryV13 = {
  identity: { taskId: EPIC_ID, chatId: CHAT_ID, ownerUserId: CREATOR },
  ownerHostId: HOST_ID,
  createdAt: 1,
  visibility: "private",
  title: "The viewer's chat",
  isTitleEditedByUser: false,
  parentChatId: null,
  chatKind: "thread",
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 1,
  headSha256: "a".repeat(64),
  publishedAt: 1,
  throughRecordSeq: 1,
  isOwnedByViewer: true,
};

/** Opens `tile` in the task's tab, with the neighbour first and in front. */
function openBehindNeighbour(tile: EpicCanvasTileRef): void {
  const store = useEpicCanvasStore.getState();
  store.openTileInTab(tabId, NEIGHBOUR);
  store.openTileInTab(tabId, tile);
  store.openTileInTab(tabId, NEIGHBOUR);
  expect(inFront()).toContain(NEIGHBOUR.instanceId);
}

function canvas() {
  const held = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (held === undefined) throw new Error("expected the task's canvas");
  return held;
}

/** The chat tiles of the canvas other than the neighbour. */
function chatTiles(): ReadonlyArray<EpicCanvasTileRef | undefined> {
  return Object.values(canvas().tilesByInstanceId).filter(
    (tile) => tile?.id !== NEIGHBOUR.id,
  );
}

/** The instance in front of each pane. */
function inFront(): ReadonlyArray<string | null> {
  return collectPanes(canvas().root).map((pane) => pane.activeTabId);
}

/** Presses the chat's row, which names `userId` as its owner. */
function pressRow(userId: string): void {
  act(() => {
    openThread(
      EPIC_ID,
      { id: CHAT_ID, title: "Team chat", hostId: HOST_ID, userId },
      null,
    );
  });
}

function show(tile: EpicCanvasTileRef, ownerUserId: string): void {
  unmounts.push(showChatTabAs(EPIC_ID, tile, ownerUserId).unmount);
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  warmEpic(EPIC_ID, [
    chatProjection(CHAT_ID, { userId: CREATOR, hostId: HOST_ID }),
  ]);
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
});

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  publishEnvironmentArmScope(null, "ready", false);
  resetHostConnectionRegistryForTest();
  resetHostOlderThanDataRefusalsForTests();
  coolAllEpics();
  queryClient.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("a press on the row of a chat of a team's computer", () => {
  it.each([
    { row: "the member's stand-in", userId: CREATOR },
    { row: "the team's", userId: ENV },
  ])(
    "comes to the open tab of the team's chat, from $row row",
    ({ userId }) => {
      directoryHolds(teamComputer(HOST_ID, TEAM_ID));
      knowTeamEnvironment();
      openBehindNeighbour(TAB);
      show(TAB, ENV);
      const [opened] = chatTiles();

      pressRow(userId);

      expect(chatTiles()).toHaveLength(1);
      expect(chatTiles()[0]).toBe(opened);
      expect(inFront()).toContain(TAB.instanceId);
    },
  );

  it.each([
    { row: "the member's stand-in", userId: CREATOR },
    { row: "the team's", userId: ENV },
  ])(
    "brings the team's copy forward while the computer does not answer, from $row row",
    ({ userId }) => {
      directoryHolds(offline(teamComputer(HOST_ID, TEAM_ID)));
      knowTeamEnvironment();
      openBehindNeighbour(TEAM_COPY);
      const [copy] = chatTiles();

      pressRow(userId);

      expect(chatTiles()).toHaveLength(1);
      expect(chatTiles()[0]).toBe(copy);
      expect(inFront()).toContain(TEAM_COPY.instanceId);
    },
  );

  it.each([
    { row: "the member's stand-in", userId: CREATOR },
    { row: "the team's", userId: ENV },
  ])(
    "opens the team's copy where the computer refuses the task's data, from $row row",
    ({ userId }) => {
      const refusing = teamComputer(HOST_ID, TEAM_ID);
      directoryHolds(refusing);
      knowTeamEnvironment();
      recordHostOlderThanDataRefusal({
        hostId: HOST_ID,
        epicId: EPIC_ID,
        hostVersion: refusing.version,
        now: 1,
      });

      pressRow(userId);

      expect(chatTiles()).toEqual([
        expect.objectContaining({ type: "published-chat", ownerUserId: ENV }),
      ]);
    },
  );

  it("comes to the open tab while the team's environment is not known", () => {
    directoryHolds(teamComputer(HOST_ID, TEAM_ID));
    openBehindNeighbour(TAB);
    show(TAB, ENV);
    const [opened] = chatTiles();

    pressRow(CREATOR);

    expect(chatTiles()).toHaveLength(1);
    expect(chatTiles()[0]).toBe(opened);
    expect(inFront()).toContain(TAB.instanceId);
  });

  it("opens beside a tab of another owner's chat from the team's row while the environment is not known", () => {
    directoryHolds(teamComputer(HOST_ID, TEAM_ID));
    openBehindNeighbour(TAB);
    show(TAB, "owner-b");
    const [theirs] = chatTiles();

    pressRow(ENV);

    expect(chatTiles()).toEqual([
      theirs,
      expect.objectContaining({ ownerUserId: ENV }),
    ]);
    expect(chatTiles()[0]).toBe(theirs);
  });
});

describe("a press on the cloud row of the viewer's own chat on a computer that became a team's", () => {
  it.each(["known", "not yet known"] as const)(
    "opens the viewer's copy beside the team's tab, the team's environment %s",
    (environment) => {
      directoryHolds(teamComputer(HOST_ID, TEAM_ID));
      if (environment === "known") knowTeamEnvironment();
      openBehindNeighbour(TAB);
      show(TAB, ENV);
      const [teams] = chatTiles();

      const press = renderHook(() => useOpenCloudTaskChat(EPIC_ID, null));
      unmounts.push(press.unmount);
      act(() =>
        press.result.current(PERSONAL_CLOUD_ROW, "The viewer's chat", "side"),
      );

      expect(chatTiles()).toEqual([
        teams,
        expect.objectContaining({
          type: "published-chat",
          chatId: CHAT_ID,
          ownerUserId: CREATOR,
        }),
      ]);
      expect(chatTiles()[0]).toBe(teams);
    },
  );
});

describe("a press on the row of a chat of a person's own computer", () => {
  it("leaves another person's tab of the id and opens the viewer's copy beside it", () => {
    directoryHolds(computer(HOST_ID, "Studio"));
    knowTeamEnvironment();
    openBehindNeighbour(TAB);
    show(TAB, "owner-b");
    const [theirs] = chatTiles();

    pressRow(CREATOR);

    expect(chatTiles()).toEqual([
      theirs,
      expect.objectContaining({
        type: "published-chat",
        ownerUserId: CREATOR,
      }),
    ]);
    expect(chatTiles()[0]).toBe(theirs);
  });
});
