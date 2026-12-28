import { useEffect, useState, type ReactNode } from "react";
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
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { listCloudChatsResponseV17Schema } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";
import {
  NOTHING_LIT_OR_OPEN,
  onSide,
} from "@/components/migration-lesson/before-now-state";
import { openLesson as openLessonVisit } from "@/components/migration-lesson/lesson-visits";
import type { CloudChatListAnswer } from "@/hooks/chats/use-cloud-chat-queries";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import {
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import {
  COMPUTER_IS_OFF,
  putChange,
  roleChangeKey,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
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

const ME = "large-task-owner";
const TAB_ID = "large-task-tab";
const { hostId } = mockLocalHostEntry;
const NOT_RUNNING = { phase: null, chunksDone: 0, chunksTotal: 0 } as const;
const WAIT: EpicMigrationSlice = {
  status: "running",
  phase: "upload",
  chunksDone: 1,
  chunksTotal: 3,
};
const mode = new URLSearchParams(location.search).get("mode") ?? "lesson";
const largeBotOnly = new URLSearchParams(location.search).has("largeBot");
const computerName = new URLSearchParams(location.search).has(
  "longComputerName",
)
  ? "Rowan's computer that is taking a long time to finish another task"
  : "Rowan";
const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId,
    websocketUrl: "ws://127.0.0.1:9",
    version: "2.0.0",
    pid: 1,
    systemHostName: computerName,
    displayName: computerName,
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});
const roleRequests: Array<{
  method: "supported" | "preview" | "change";
  chatIds: readonly string[];
}> = [];
const handlers: MockHandlerMap<HostRpcRegistry> = {
  "epic.listChatsDuringMigration": () => ({
    kind: "chats",
    epicId: handle.epicId,
    ownerUserId: ME,
    chats: duringMigration(currentChats),
  }),
  "epic.previewChatRoleChange": (params) => {
    if (params.kind === "supported") {
      roleRequests.push({ method: "supported", chatIds: [] });
      return {
        kind: "supported",
        changes: [{ from: "agent", to: "bot" }],
        undo: false,
      };
    }
    roleRequests.push({ method: "preview", chatIds: [...params.chatIds] });
    return {
      kind: "change",
      epicId: params.epicId,
      mark: "migration-large-task-mark",
      maxChats: 200,
      stopped: null,
      chats: params.chatIds.map((chatId) => ({
        chatId,
        status: "can-change",
        workers: 0,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
        threadsMovedUp: 0,
      })),
    };
  },
  "epic.changeChatRole": (params) => {
    const chatIds = params.kind === "change" ? [...params.chatIds] : [];
    roleRequests.push({ method: "change", chatIds });
    return {
      results: chatIds.map((chatId) => ({ chatId, status: "changed" })),
      stopped: null,
      undo: null,
    };
  },
};
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "migration-large-task",
  extra: handlers,
});
const client = createFixtureSessionHostClient({
  queryClient,
  requestId: () => crypto.randomUUID(),
  bearerToken: "migration-large-task-token",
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
getOpenEpicRegistry().acquire(handle.epicId, () => handle);
rig.openLaneSockets();
rig.deliverStatusSnapshot("epoch", EDITOR_OF_LIVE_TASK);
rig.deliverStateSnapshot("epoch", "cold", 1);
useEpicCanvasStore.setState({
  tabsById: {
    [TAB_ID]: {
      tabId: TAB_ID,
      epicId: handle.epicId,
      name: "Large task",
      surfaceMode: { kind: "epic" },
    },
  },
  openTabOrder: [TAB_ID],
  activeTabId: TAB_ID,
});

function makeChat(props: {
  readonly id: string;
  readonly title: string;
  readonly chatKind: ChatKind;
  readonly parentId: string | null;
  readonly archived: boolean;
  readonly isNew: boolean;
}): ChatProjection {
  const { id, title, chatKind, parentId, archived, isNew } = props;
  return chatProjection(id, {
    title,
    chatKind,
    parentId,
    hostId,
    userId: ME,
    createdAt: 1,
    archivedAt: archived ? 2 : null,
    oldHistory: {
      version: 1,
      state: isNew ? "new" : "unfolded",
      ...(parentId === null ? {} : { parentBefore: parentId }),
    },
  });
}

function madeChats(): ChatProjection[] {
  const bots = Array.from({ length: 100 }, (_, i) =>
    makeChat({
      id: `bot-${String(i)}`,
      title: `Bot ${String(i)}`,
      chatKind: "bot",
      parentId: null,
      archived: false,
      isNew: i >= 94,
    }),
  );
  const workers = Array.from({ length: 596 }, (_, i) => {
    const parent = i < 340 ? "bot-0" : `bot-${String(1 + ((i - 340) % 93))}`;
    return makeChat({
      id: `worker-${String(i + 1)}`,
      title: `Worker ${String(i + 1)}`,
      chatKind: "agent",
      parentId: parent,
      archived: false,
      isNew: false,
    });
  });
  const archived = Array.from({ length: 850 }, (_, i) =>
    makeChat({
      id: `archived-${String(i + 1)}`,
      title: `Archived ${String(i + 1)}`,
      chatKind: "agent",
      parentId: "bot-0",
      archived: true,
      isNew: false,
    }),
  );
  return [...bots, ...workers, ...archived];
}

let currentChats = largeBotOnly
  ? madeChats().filter(
      ({ id }) =>
        id === "bot-0" ||
        (/^worker-(\d+)$/.test(id) && Number(id.slice(7)) <= 340),
    )
  : madeChats();

function cloudRow(chat: ChatProjection): CloudChatSummaryV17 {
  return {
    ...cloudRowOwnedBy({
      taskId: handle.epicId,
      chatId: chat.id,
      ownerUserId: ME,
      isOwnedByViewer: true,
      ownerHostId: hostId,
    }),
    title: chat.title,
    parentChatId: chat.parentId,
    createdAt: chat.createdAt,
    isArchived: chat.archivedAt !== null,
    publicId: null,
  };
}

function cloudAnswer(chats: readonly ChatProjection[]): CloudChatListAnswer {
  const response = listCloudChatsResponseV17Schema.parse({
    chats: chats.map(cloudRow),
  });
  return {
    errorUpdateCount: 0,
    isFetching: false,
    refetch: PENDING_CLOUD_CHATS.refetch,
    data: {
      ...response,
      lastRead: {
        chats: response.chats,
        askedIn: handle.store.getState().ingestFenceIdentity,
        failuresBefore: 0,
      },
    },
  };
}

function duringMigration(
  chats: readonly ChatProjection[],
): ChatDuringMigration[] {
  return chats.map((chat) => {
    let role: ChatDuringMigration["role"] = null;
    if (chat.chatKind === "bot") role = { kind: "bot" };
    if (chat.chatKind === "agent") role = { kind: "agent" };
    return {
      chatId: chat.id,
      title: chat.title,
      parentChatId: chat.parentId,
      createdAt: chat.createdAt,
      archived: chat.archivedAt !== null,
      role,
      canChoose: false,
    };
  });
}

function publish(chats: readonly ChatProjection[]): void {
  currentChats = [...chats];
  handle.store.setState({
    chats: {
      allIds: currentChats.map(({ id }) => id),
      byId: Object.fromEntries(currentChats.map((chat) => [chat.id, chat])),
    },
  });
}
publish(currentChats);
handle.store.setState({
  hasCurrentStatusSnapshot: true,
  chatRecordListAuthoritative: true,
  chatRecordListCycle: handle.store.getState().statusCycle,
  lesson:
    mode === "wait"
      ? { state: "expected" }
      : { state: "due", migratedAt: 2, hideForOtherTasks: "off" },
  migration: mode === "wait" ? WAIT : { ...NOT_RUNNING, status: "idle" },
});

window.__largeTask = {
  roleRequests() {
    return [...roleRequests];
  },
  replace: publish,
  openAll() {
    const place = JSON.stringify([ME, hostId, handle.epicId]);
    const topIds = currentChats.some(({ id }) => id === "bot-0")
      ? ["bot-0"]
      : [];
    const keys = new Set([
      ...topIds.map((id) => onSide("before", id)),
      ...topIds.map((id) => onSide("now", id)),
    ]);
    openLessonVisit(
      {
        place,
        migratedAt: 2,
        hideForOthers: false,
      },
      handle.store.getState().ingestFenceIdentity,
      {
        ...NOTHING_LIT_OR_OPEN,
        open: keys,
        whole: new Set([onSide("before", "bot-0"), onSide("now", "bot-0")]),
      },
    );
  },
  openFirst() {
    const place = JSON.stringify([ME, hostId, handle.epicId]);
    const open = new Set([onSide("before", "bot-0"), onSide("now", "bot-0")]);
    openLessonVisit(
      { place, migratedAt: 2, hideForOthers: false },
      handle.store.getState().ingestFenceIdentity,
      { ...NOTHING_LIT_OR_OPEN, open },
    );
  },
  onlyLargeBot() {
    publish(
      currentChats.filter(
        ({ id }) =>
          id === "bot-0" ||
          (/^worker-(\d+)$/.test(id) && Number(id.slice(7)) <= 340),
      ),
    );
  },
  archiveParentTask() {
    publish(
      currentChats.map((chat) =>
        chat.id === "worker-7"
          ? {
              ...chat,
              parentId: "worker-6",
              parentKind: "agent",
              oldHistory: {
                version: 1,
                state: "unfolded",
                parentBefore: "worker-6",
              },
            }
          : chat,
      ),
    );
  },
  makeBot(chatId) {
    publish(
      currentChats.map((chat) =>
        chat.id === chatId
          ? { ...chat, chatKind: "bot", parentId: null, parentKind: "none" }
          : chat,
      ),
    );
  },
  makeManyBots(count) {
    publish(
      currentChats.map((chat) => {
        const match = /^worker-(\d+)$/.exec(chat.id);
        return match !== null && Number(match[1]) <= count
          ? { ...chat, chatKind: "bot", parentId: null, parentKind: "none" }
          : chat;
      }),
    );
  },
  takeAway(chatId) {
    publish(currentChats.filter(({ id }) => id !== chatId));
  },
  removeFirstWorkers(count) {
    publish(
      currentChats.filter((chat) => {
        const match = /^worker-(\d+)$/.exec(chat.id);
        return match === null || Number(match[1]) > count;
      }),
    );
  },
  setArchived(chatId, archived) {
    publish(
      currentChats.map((chat) =>
        chat.id === chatId
          ? { ...chat, archivedAt: archived ? 2 : null }
          : chat,
      ),
    );
  },
  nameMany(count) {
    publish(
      currentChats.map((chat) => {
        const match = /^worker-(\d+)$/.exec(chat.id);
        return match !== null && Number(match[1]) <= count
          ? { ...chat, title: `Bulk worker ${match[1]}` }
          : chat;
      }),
    );
  },
  updateTitle(chatId, title) {
    publish(
      currentChats.map((chat) =>
        chat.id === chatId ? { ...chat, title } : chat,
      ),
    );
  },
  markDone(chatId) {
    const key = roleChangeKey(ME, handle.epicId);
    useRoleChangeStore.setState((state) => ({
      headings: new Map(state.headings).set(key, {
        order: 1,
        done: { order: 1, hostId, chatId, place: { kind: "bot" } },
      }),
    }));
  },
  markManyChanging(count) {
    for (let number = 1; number <= count; number += 1) {
      const chatId = `worker-${String(number)}`;
      putChange(roleChangeKey(ME, handle.epicId, chatId), {
        kind: "on-its-way",
        order: number,
        sentAt: null,
      });
    }
  },
  refuse(chatId) {
    putChange(roleChangeKey(ME, handle.epicId, chatId), {
      kind: "refused",
      refusal: { hostId, reason: "busy", connections: [] },
      place: null,
      stoodAtPress: null,
      stood: null,
      isListLate: false,
    });
  },
  refuseLong(chatId) {
    putChange(roleChangeKey(ME, handle.epicId, chatId), {
      kind: "refused",
      refusal: {
        hostId,
        reason: COMPUTER_IS_OFF,
        connections: [],
      },
      place: null,
      stoodAtPress: null,
      stood: null,
      isListLate: false,
    });
  },
  turnIntoWait() {
    handle.store.setState({
      migration: WAIT,
      lesson: { state: "expected" },
    });
  },
  turnIntoLesson() {
    handle.store.setState({
      migration: { ...NOT_RUNNING, status: "idle" },
      lesson: { state: "due", migratedAt: 2, hideForOtherTasks: "off" },
    });
  },
};

export function LargeTaskWindow(): ReactNode {
  const binding = useHostBinding();
  const [cloudChats] = useState(() => cloudAnswer(currentChats));
  useEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({
        bearerToken: "migration-large-task-token",
      }),
    );
  }, [binding]);
  return (
    <div className="relative h-safe-dvh w-safe-dvw bg-background text-foreground">
      <EpicSessionContext value={handle}>
        <EpicSessionHostClientContext value={client}>
          <EpicMigrationModal tabId={TAB_ID} cloudChats={cloudChats} />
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
      <LargeTaskWindow />
    </FixtureProviders>
  </ThemeProvider>
));
