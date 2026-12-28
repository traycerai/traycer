import { ThemeProvider } from "@/providers/theme-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { useHostBinding } from "@/lib/host";
import { useEffect, useState, type ReactNode } from "react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type {
  ChatChoicePlace,
  ChatChoicesRequest,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import { listCloudChatsResponseV17Schema } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";
import type { CloudChatListAnswer } from "@/hooks/chats/use-cloud-chat-queries";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { emptyWorkspaceContext } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureSessionHostClient,
  mountFixturePage,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

const EPIC_ID = "migration-wait-task";
const VIEWER_ID = "migration-wait-viewer";
const HOST_ID = mockLocalHostEntry.hostId;

interface SeedChat {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly createdAt: number;
  readonly archived: boolean;
}

declare global {
  interface Window {
    migrationWaitChoosing: {
      answer: (
        chats: readonly SeedChat[],
        computerChats: readonly ChatDuringMigration[],
      ) => void;
      lesson: (chats: readonly SeedChat[]) => void;
      status: (status: "running" | "failed") => void;
      refuseNext: (chatId: string, reason: string) => void;
      state: () => {
        readonly requests: number;
        readonly choices: readonly TryChoice[];
      };
    };
  }
}

useWhatsNewStore.setState({ phase: "closed" });
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
  profile: {
    userId: VIEWER_ID,
    userName: VIEWER_ID,
    email: "viewer@example.invalid",
  },
});

function cloudRow(chat: SeedChat): CloudChatSummaryV17 {
  return {
    ...cloudRowOwnedBy({
      taskId: EPIC_ID,
      chatId: chat.id,
      ownerUserId: VIEWER_ID,
      isOwnedByViewer: true,
      ownerHostId: HOST_ID,
    }),
    title: chat.name,
    parentChatId: chat.parentId,
    createdAt: chat.createdAt,
    isArchived: chat.archived,
    publicId: null,
  };
}

const handle = openFixtureSessionAtHost(
  {
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    context: emptyWorkspaceContext({
      epicId: EPIC_ID,
      title: "Checkout task",
      permissionRole: null,
    }),
  },
  HOST_ID,
);
handleHostIds.set(handle, HOST_ID);
recordNegotiatedHostMethods(HOST_ID, [
  ...BASE_COMPUTER_METHODS,
  "epic.listChatsDuringMigration",
  "epic.chatChoices",
]);
useEpicCanvasStore.setState({
  tabsById: {
    task: {
      tabId: "task",
      epicId: EPIC_ID,
      name: "Task",
      surfaceMode: { kind: "epic" },
    },
  },
  openTabOrder: ["task"],
  activeTabId: "task",
});

interface TryChoice {
  readonly chatId: string;
  readonly place: ChatChoicePlace;
}
const kept = {
  mark: 1,
  open: true,
  choices: [] as TryChoice[],
  delayMs: 0,
  refuse: [] as { chatId: string; reason: string }[],
  requests: 0,
  parents: {} as Record<string, string>,
};
async function chatChoices(
  request: ChatChoicesRequest,
): Promise<ChatChoicesResponse> {
  if (request.kind === "save") {
    kept.requests += 1;
    if (kept.delayMs > 0)
      await new Promise((resolve) => setTimeout(resolve, kept.delayMs));
  }
  let refused: { chatId: string; reason: string }[] = [];
  if (
    request.kind === "save" &&
    kept.open &&
    request.mark === `m${String(kept.mark)}`
  ) {
    if (kept.refuse.length > 0) {
      refused = kept.refuse;
      kept.refuse = [];
    } else {
      kept.choices = [...request.choices];
      kept.mark += 1;
    }
  }
  return {
    kind: "choices",
    mark: `m${String(kept.mark)}`,
    open: kept.open,
    choices: kept.choices.map(({ chatId, place }) => ({
      chatId,
      place,
      parentChatId: place.kind === "bot" ? null : place.botChatId,
      status: "waiting" as const,
    })),
    refused: refused.map((one) => ({ ...one, connections: [] })),
  };
}

const idleMigration = handle.store.getState().migration;
let setAnswer: (answer: CloudChatListAnswer) => void = () => undefined;
let computerChats: readonly ChatDuringMigration[] = [];
let refreshComputerChats: () => void = () => undefined;

function runningMigration(): void {
  handle.store.setState({
    hasCurrentStatusSnapshot: true,
    lesson: { state: "expected" },
    migration: {
      status: "running",
      phase: "upload",
      chunksDone: 62,
      chunksTotal: 100,
    },
  });
}

function showLesson(chats: readonly SeedChat[]): void {
  const projectedChats = chats.map((chat) =>
    chatProjection(chat.id, {
      title: chat.name,
      parentId: chat.parentId,
      createdAt: chat.createdAt,
      userId: VIEWER_ID,
      hostId: HOST_ID,
      archivedAt: chat.archived ? 5 : null,
      chatKind: chat.parentId === null ? "bot" : "agent",
    }),
  );
  handle.store.setState({
    migration: idleMigration,
    lesson: {
      state: "due",
      migratedAt: 20000,
      hideForOtherTasks: "off",
    },
    chats: {
      byId: Object.fromEntries(projectedChats.map((chat) => [chat.id, chat])),
      allIds: projectedChats.map((chat) => chat.id),
    },
    chatRecordListAuthoritative: true,
    chatRecordListCycle: handle.store.getState().statusCycle,
    chatRecordListFailed: false,
  });
}

function answer(
  chats: readonly SeedChat[],
  localChats: readonly ChatDuringMigration[],
): void {
  computerChats = localChats;
  const response = listCloudChatsResponseV17Schema.parse({
    chats: chats.map(cloudRow),
  });
  setAnswer({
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
  });
  refreshComputerChats();
}

runningMigration();
Object.assign(window, {
  migrationWaitChoosing: {
    answer,
    lesson: showLesson,
    kept,
    status: (status: "running" | "failed") => {
      handle.store.setState({
        migration:
          status === "running"
            ? { status, phase: "upload", chunksDone: 62, chunksTotal: 100 }
            : { status: "error", phase: null, chunksDone: 0, chunksTotal: 0 },
      });
    },
    refuseNext: (chatId: string, reason: string) => {
      kept.refuse = [{ chatId, reason }];
    },
    state: () => ({ requests: kept.requests, choices: [...kept.choices] }),
  },
});

const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9",
    version: "2.0.0",
    pid: 1,
    systemHostName: "Rowan",
    displayName: "Rowan",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});

function Ready(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  useEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture-token" }),
    );
  }, [binding]);
  return props.children;
}

const sessionHostClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "migration-wait-computer",
  bearerToken: "fixture",
  handlers: {
    "epic.chatChoices": chatChoices,
    "epic.listChatsDuringMigration": () =>
      computerChats.length === 0
        ? { kind: "none", reason: "no chats yet" }
        : {
            kind: "chats",
            epicId: EPIC_ID,
            ownerUserId: VIEWER_ID,
            chats: [...computerChats],
          },
  },
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "migration-wait",
  extra: {},
});

export function Page(): ReactNode {
  const [cloudChats, setCloudChats] = useState<CloudChatListAnswer>({
    errorUpdateCount: 0,
    isFetching: false,
    refetch: PENDING_CLOUD_CHATS.refetch,
    data: {
      chats: [],
      lastRead: {
        chats: [],
        askedIn: handle.store.getState().ingestFenceIdentity,
        failuresBefore: 0,
      },
    },
  });
  useEffect(() => {
    setAnswer = setCloudChats;
    refreshComputerChats = () => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(
          HOST_ID,
          "epic.listChatsDuringMigration",
        ),
      });
    };
    return () => {
      setAnswer = () => undefined;
      refreshComputerChats = () => undefined;
    };
  }, []);
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ThemeProvider>
        <Ready>
          <EpicSessionContext value={handle}>
            <EpicSessionHostClientContext value={sessionHostClient}>
              <div className="relative h-safe-dvh w-full bg-background text-foreground">
                <div data-epic-shell-root className="h-full w-full bg-canvas" />
                <EpicMigrationModal tabId="task" cloudChats={cloudChats} />
              </div>
            </EpicSessionHostClientContext>
          </EpicSessionContext>
        </Ready>
      </ThemeProvider>
    </FixtureProviders>
  );
}

mountFixturePage(Page);
