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
import { TaskChatsWindow } from "@/components/chat-role-change/task-chats-window";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";
import {
  NOTHING_LIT_OR_OPEN,
  withToggled,
  workersOf,
} from "@/components/migration-lesson/before-now-state";
import {
  beforeNowPairs,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";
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
import type {} from "../../../browser-tests/migration-large-task-globals";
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
const parameters = new URLSearchParams(location.search);
const mode = parameters.get("mode") ?? "lesson";
const setName = parameters.get("set");
const workerCount = Number(parameters.get("workers") ?? "0");
const largeBotOnly = parameters.has("largeBot");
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
    } as const,
  });
}

function beforeNowChat(chat: ChatProjection): BeforeNowChat {
  const history = chat.oldHistory;
  let kind: BeforeNowChat["kind"] = "not-known";
  if (chat.chatKind === "bot") kind = "bot";
  else if (chat.chatKind === "thread") kind = "thread";
  else if (chat.chatKind === "agent") kind = "worker";
  return {
    id: chat.id,
    name: chat.title,
    appearance: chat.appearance ?? null,
    wasUnder:
      history !== undefined && "parentBefore" in history
        ? (history.parentBefore ?? null)
        : null,
    kind,
    isUnder: chat.parentId,
    threadOf: chat.threadOf ?? null,
    isNew: chat.oldHistory?.state === "new",
    isArchived: chat.archivedAt !== null,
  };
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

function botZero(): ChatProjection {
  return makeChat({
    id: "bot-0",
    title: "Bot 0",
    chatKind: "bot",
    parentId: null,
    archived: false,
    isNew: false,
  });
}

function oldChild(
  number: number,
  parentId: string,
  chatKind: ChatKind,
): ChatProjection {
  const id = `worker-${String(number)}`;
  return {
    ...makeChat({
      id,
      title: `Worker ${String(number)}`,
      chatKind,
      parentId,
      archived: false,
      isNew: false,
    }),
    oldHistory: {
      version: 1,
      state: "unfolded",
      parentBefore: "bot-0",
    },
  };
}

function selectedChats(): ChatProjection[] {
  if (setName === "threads") {
    const bot = makeChat({
      id: "bot-0",
      title: "Bot 0",
      chatKind: "bot",
      parentId: null,
      archived: false,
      isNew: false,
    });
    return [
      bot,
      ...Array.from({ length: 60 }, (_, index) => {
        const id = `thread-${String(index + 1)}`;
        return {
          ...makeChat({
            id,
            title: `Thread ${String(index + 1)}`,
            chatKind: "thread",
            parentId: "bot-0",
            archived: false,
            isNew: false,
          }),
          parentKind: "chat" as const,
          threadOf: "bot-0",
          oldHistory: {
            version: 1,
            state: "unfolded",
            parentBefore: "bot-0",
          } as const,
        };
      }),
    ];
  }
  if (setName === "50") {
    return [
      makeChat({
        id: "bot-0",
        title: "Bot 0",
        chatKind: "bot",
        parentId: null,
        archived: false,
        isNew: false,
      }),
      ...Array.from({ length: 49 }, (_, index) =>
        makeChat({
          id: `worker-${String(index + 1)}`,
          title: `Worker ${String(index + 1)}`,
          chatKind: "agent",
          parentId: "bot-0",
          archived: false,
          isNew: false,
        }),
      ),
    ];
  }
  if (setName === "three-bots") {
    return [
      botZero(),
      ...Array.from({ length: 179 }, (_, index) => {
        const number = index + 1;
        let parentId = "bot-0";
        if (number >= 2 && number <= 61) parentId = "worker-1";
        else if (number >= 63 && number <= 121) parentId = "worker-62";
        return oldChild(
          number,
          parentId,
          number === 1 || number === 62 ? "bot" : "agent",
        );
      }),
    ];
  }
  if (setName === "second-bot") {
    return [
      botZero(),
      ...Array.from({ length: 55 }, (_, index) => {
        const number = index + 1;
        return oldChild(
          number,
          number >= 36 && number <= 55 ? "worker-35" : "bot-0",
          number === 35 ? "bot" : "agent",
        );
      }),
    ];
  }
  if (setName === "mixed") {
    const threads = Array.from({ length: 60 }, (_, index) => {
      const id = `thread-${String(index + 1)}`;
      return {
        ...makeChat({
          id,
          title: `Thread ${String(index + 1)}`,
          chatKind: "thread",
          parentId: "bot-0",
          archived: false,
          isNew: false,
        }),
        parentKind: "chat" as const,
        threadOf: "bot-0",
        oldHistory: {
          version: 1,
          state: "unfolded",
          parentBefore: "bot-0",
        } as const,
      };
    });
    const workers = Array.from({ length: 110 }, (_, index) =>
      oldChild(index + 1, "bot-0", "agent"),
    );
    return [botZero(), ...threads, ...workers];
  }
  if (setName === "promotion") {
    const bot = makeChat({
      id: "bot-0",
      title: "Bot 0",
      chatKind: "bot",
      parentId: null,
      archived: false,
      isNew: false,
    });
    const parentWorkers = Array.from({ length: 110 }, (_, index) =>
      makeChat({
        id: `worker-${String(index + 1)}`,
        title: `Worker ${String(index + 1)}`,
        chatKind: index === 0 ? "bot" : "agent",
        parentId: "bot-0",
        archived: false,
        isNew: false,
      }),
    );
    const promotedWorkers = Array.from({ length: 20 }, (_, index) =>
      makeChat({
        id: `promoted-worker-${String(index + 1)}`,
        title: `Promoted worker ${String(index + 1)}`,
        chatKind: "agent",
        parentId: "worker-1",
        archived: false,
        isNew: false,
      }),
    );
    return [bot, ...parentWorkers, ...promotedWorkers];
  }
  if (setName === "real") {
    const bots = Array.from({ length: 11 }, (_, index) =>
      makeChat({
        id: `bot-${String(index)}`,
        title: `Bot ${String(index)}`,
        chatKind: "bot",
        parentId: null,
        archived: false,
        isNew: false,
      }),
    );
    const workers = Array.from({ length: 68 }, (_, index) =>
      makeChat({
        id: `real-worker-${String(index + 1)}`,
        title: `Worker ${String(index + 1)}`,
        chatKind: "agent",
        parentId: `bot-${String(index % 11)}`,
        archived: false,
        isNew: false,
      }),
    );
    const archived = Array.from({ length: 1122 }, (_, index) =>
      makeChat({
        id: `real-archived-${String(index + 1)}`,
        title: `Archived ${String(index + 1)}`,
        chatKind: "agent",
        parentId: `bot-${String(index % 11)}`,
        archived: true,
        isNew: false,
      }),
    );
    return [...bots, ...workers, ...archived];
  }
  if (workerCount > 0) {
    return [
      makeChat({
        id: "bot-0",
        title: "Bot 0",
        chatKind: "bot",
        parentId: null,
        archived: false,
        isNew: false,
      }),
      ...Array.from({ length: workerCount }, (_, index) =>
        makeChat({
          id: `worker-${String(index + 1)}`,
          title: `Worker ${String(index + 1)}`,
          chatKind: "agent",
          parentId: "bot-0",
          archived: false,
          isNew: false,
        }),
      ),
    ];
  }
  const chats = madeChats();
  return largeBotOnly
    ? chats.filter(
        ({ id }) =>
          id === "bot-0" ||
          (/^worker-(\d+)$/.test(id) && Number(id.slice(7)) <= 340),
      )
    : chats;
}

let currentChats = selectedChats();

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
    mode === "wait" || mode === "window"
      ? { state: "expected" }
      : { state: "due", migratedAt: 2, hideForOtherTasks: "off" },
  migration: mode === "wait" ? WAIT : { ...NOT_RUNNING, status: "idle" },
});

window.__largeTask = {
  roleRequests() {
    return [...roleRequests];
  },
  onlyLargeBot() {
    publish(
      currentChats.filter(
        (chat) =>
          chat.id === "bot-0" ||
          (/^worker-(\d+)$/.test(chat.id) && Number(chat.id.slice(7)) <= 340),
      ),
    );
  },
  openFirst() {
    const pairs = beforeNowPairs(currentChats.map(beforeNowChat));
    let view = NOTHING_LIT_OR_OPEN;
    const pair = pairs.find(({ id }) => id === "bot-0");
    const group = pair?.now.find(({ top }) => top.id === "bot-0");
    if (group !== undefined) view = withToggled(view, workersOf(group));
    const place = JSON.stringify([ME, hostId, handle.epicId]);
    openLessonVisit(
      { place, migratedAt: 2, hideForOthers: false },
      handle.store.getState().ingestFenceIdentity,
      view,
    );
  },
  appendWorker() {
    const next =
      currentChats.reduce((highest, chat) => {
        const match = /^worker-(\d+)$/.exec(chat.id);
        return match === null ? highest : Math.max(highest, Number(match[1]));
      }, 0) + 1;
    const id = `worker-${String(next)}`;
    publish([
      ...currentChats,
      makeChat({
        id,
        title: `Worker ${id.slice(7)}`,
        chatKind: "agent",
        parentId: "bot-0",
        archived: false,
        isNew: false,
      }),
    ]);
  },
  insertWorkerBefore() {
    publish(
      [
        makeChat({
          id: "inserted-worker",
          title: "Worker 0",
          chatKind: "agent",
          parentId: "bot-0",
          archived: false,
          isNew: false,
        }),
        ...currentChats,
      ].map((chat) =>
        chat.id === "inserted-worker" ? { ...chat, createdAt: 0 } : chat,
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
              parentKind: "chat",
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
          {mode === "window" ? (
            <TaskChatsWindow
              epicId={handle.epicId}
              tabId={TAB_ID}
              onClose={() => undefined}
            />
          ) : (
            <EpicMigrationModal tabId={TAB_ID} cloudChats={cloudChats} />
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
      <LargeTaskWindow />
    </FixtureProviders>
  </ThemeProvider>
));
