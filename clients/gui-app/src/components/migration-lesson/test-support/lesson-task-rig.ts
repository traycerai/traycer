import { createElement, Fragment, type ReactNode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, onTestFinished, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  HostRequestAuthority,
  HostRequestOptions,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { PreviewChatRoleChangeResponse } from "@traycer/protocol/host/epic/chat-role-change";
import type { EpicMigrationStatus } from "@traycer/protocol/host/epic/status-subscribe";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { ChatMigrationProgressWindow } from "@/components/epic-canvas/chat-migration-progress-window";
import { EpicConversionLossDialog } from "@/components/epic-canvas/dialogs/epic-conversion-loss-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  invalidateEpicChatRecords,
  useEpicSyncChatRecords,
} from "@/hooks/chats/use-epic-chat-records";
import { useDictationInTask } from "@/lib/epics/writing-in-task";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import type { LaneRig } from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import {
  type HeldRetry,
  lessonSnapshot,
  makeRig,
  makeRigOfTask,
  openRigWithoutRecords,
  openRigWithoutRecordsOfTask,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";

export const HOST_ID = mockLocalHostEntry.hostId;
const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;

const activeNameObservers = new Set<MutationObserver>();

export function observeAddedName(name: string): {
  readonly start: () => void;
  readonly stop: () => boolean;
} {
  let observed = false;
  let tracking = false;
  const includesName = (node: Node): boolean =>
    node.textContent?.includes(name) ?? false;
  const observer = new MutationObserver((records) => {
    if (!tracking) return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (includesName(node)) observed = true;
      }
    }
    if (document.body.textContent.includes(name)) observed = true;
  });
  observer.observe(document.body, {
    characterData: true,
    childList: true,
    subtree: true,
  });
  activeNameObservers.add(observer);
  return {
    start: () => {
      tracking = true;
    },
    stop: () => {
      const records = observer.takeRecords();
      records.forEach((record) => {
        for (const node of record.addedNodes) {
          if (includesName(node)) observed = true;
        }
      });
      if (tracking && document.body.textContent.includes(name)) observed = true;
      observer.disconnect();
      activeNameObservers.delete(observer);
      return observed;
    },
  };
}

export function disconnectNameObservers(): void {
  for (const observer of activeNameObservers) observer.disconnect();
  activeNameObservers.clear();
}

/**
 * Lets the timers of a second or less run for real under fake timers. Every
 * delay is read as a browser reads it: its lowest 32 bits, signed, and 0 for
 * one below that. Node takes a delay below 0 for 1 ms.
 */
export function runShortTimersForReal(): void {
  const fakeSetTimeout = globalThis.setTimeout;
  const fakeClearTimeout = globalThis.clearTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) => {
    const ms = Math.max(0, (delay ?? 0) | 0);
    return ms <= 1_000
      ? REAL_SET_TIMEOUT(callback, ms)
      : fakeSetTimeout(callback, ms);
  });
  vi.spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
    REAL_CLEAR_TIMEOUT(id);
    fakeClearTimeout(id);
  });
}

export type ListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listChatRecords"
>;
export type CloudListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listCloudChats"
>;
export type CloseResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.closeMigrationLesson"
>;
export type ComputerChatsResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listChatsDuringMigration"
>;
export type MigrationChatChoicesResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.chatChoices"
>;
export type MigrationChatChoicesRequest = RequestOfMethod<
  HostRpcRegistry,
  "epic.chatChoices"
>;
const NO_CHAT_CHOICES: MigrationChatChoicesResponse = {
  kind: "none",
  reason: "not available",
};
export interface TaskProps {
  readonly revision: number;
  readonly dialogOpen: boolean;
  readonly tourOpen: boolean;
  readonly dictationEpicId: string | null;
  readonly dictationPending: boolean;
  readonly secondMigrationWindowMounted: boolean;
  readonly sessionPresentation: EpicSessionPresentation | null;
  readonly sessionHandle: LaneRig["handle"];
}

export interface WindowTaskOptions {
  readonly ignoreCloseAbort: boolean;
  readonly epicId: string | undefined;
  readonly firstFrameIsMigration: boolean;
  readonly queryRetry: boolean | number;
  readonly listAnswer: () => Promise<ListResponse>;
  readonly cloudListAnswer: () => Promise<CloudListResponse>;
  readonly computerChatsAnswer: () => Promise<ComputerChatsResponse>;
  readonly chatChoicesAnswer: (
    request: MigrationChatChoicesRequest,
  ) => Promise<MigrationChatChoicesResponse>;
  readonly closeAnswer: () => Promise<CloseResponse>;
}

export interface OpenedTask {
  readonly epicId: string;
  readonly rig: LaneRig;
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly transport: {
    readonly open: () => void;
    readonly reopen: () => void;
    readonly send: (frame: StreamFrameEnvelope) => void;
  };
  readonly closeCalls: () => readonly {
    readonly method: string;
    readonly params: unknown;
    readonly authority: HostRequestAuthority;
  }[];
  readonly listCalls: () => number;
  readonly retries: () => readonly HeldRetry[];
  readonly sendClicks: () => number;
  readonly setListAnswer: (answer: () => Promise<ListResponse>) => void;
  readonly setCloudListAnswer: (
    answer: () => Promise<CloudListResponse>,
  ) => void;
  readonly cloudListCalls: () => number;
  readonly computerChatsCalls: () => number;
  readonly chatChoicesCalls: () => number;
  readonly chatChoiceRequests: () => readonly MigrationChatChoicesRequest[];
  readonly setChatChoicesAnswer: (
    answer: (
      request: MigrationChatChoicesRequest,
    ) => Promise<MigrationChatChoicesResponse>,
  ) => void;
  readonly setChatChoicesSupport: () => void;
  readonly setComputerChatsAnswer: (
    answer: () => Promise<ComputerChatsResponse>,
  ) => void;
  readonly setCloseAnswer: (answer: () => Promise<CloseResponse>) => void;
  readonly setRoleChangeSupport: (
    methods: ReadonlyArray<
      "epic.previewChatRoleChange" | "epic.changeChatRole"
    >,
    answer: () => Extract<PreviewChatRoleChangeResponse, { kind: "supported" }>,
  ) => void;
  readonly roleChangeSupportCalls: () => number;
  readonly changeAccess: (
    permissionRole: "owner" | "editor" | null,
    securityEpoch: number,
    epoch: string,
  ) => Promise<void>;
  readonly waitForListFailure: () => Promise<void>;
  readonly waitForWholeList: () => Promise<void>;
  readonly refreshList: () => Promise<void>;
  readonly refreshListRequest: () => Promise<void>;
  readonly say: (lesson: unknown, epoch: string) => Promise<void>;
  readonly saySnapshot: (
    lesson: unknown,
    epoch: string,
    migration: EpicMigrationStatus | null,
  ) => Promise<void>;
  readonly drop: () => Promise<void>;
  readonly reconnect: (lesson: unknown, epoch: string) => Promise<void>;
  readonly reconnectFrame: (frame: StreamFrameEnvelope) => Promise<void>;
  readonly sendFrame: (frame: StreamFrameEnvelope) => Promise<void>;
  readonly deliverStateSnapshot: (
    epoch: string,
    reason: "cold" | "authorityEpochChanged",
    position: number,
  ) => Promise<void>;
  readonly renderAgain: (changes: Partial<TaskProps>) => void;
  readonly leave: () => void;
  readonly comeBack: () => void;
  readonly windowNode: () => HTMLElement | null;
}

class LateAnswerMessenger extends MockHostMessenger<HostRpcRegistry> {
  override request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    const authority: HostRequestAuthority = {
      ...options.authority,
      abortSignal: new AbortController().signal,
    };
    return super.request(method, params, { ...options, authority });
  }
}

export function listOf(chats: readonly ChatRecordSummaryV116[]): ListResponse {
  return {
    kind: "snapshot",
    publicationRedirectRevision: null,
    listStamp: null,
    chats: [...chats],
  };
}

export function recordFor(row: CloudChatSummaryV17): ChatRecordSummaryV116 {
  return {
    chatId: row.identity.chatId,
    ownerUserId: row.identity.ownerUserId,
    originHostId: row.ownerHostId,
    title: row.title ?? "Untitled agent",
    isTitleEditedByUser: false,
    parentChatId: row.parentChatId,
    parentKind: row.parentChatId === null ? "none" : "chat",
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
    archived: row.isArchived,
    archivedAt: row.isArchived ? row.createdAt : null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
  };
}

export function saved(): CloseResponse {
  return { outcome: "saved" };
}

export function lessonSnapshotAtSecurityEpoch(
  lesson: unknown,
  epoch: string,
  securityEpoch: number,
): StreamFrameEnvelope {
  const frame = lessonSnapshot(lesson, epoch, null);
  return { ...frame, securityEpoch };
}

export async function openTask(
  options: WindowTaskOptions,
): Promise<OpenedTask> {
  const originalCanvas = useEpicCanvasStore.getState();
  onTestFinished(() => {
    useEpicCanvasStore.setState(originalCanvas, true);
  });
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "lesson-viewer",
      userName: "lesson-viewer",
      email: "lesson-viewer@example.test",
    },
    contextMetadata: { userId: "lesson-viewer", username: "lesson-viewer" },
  });
  const opened = await (async () => {
    if (options.firstFrameIsMigration) {
      if (options.epicId === undefined) return openRigWithoutRecords(6);
      return openRigWithoutRecordsOfTask(6, options.epicId);
    }
    if (options.epicId === undefined) return makeRig(6);
    return makeRigOfTask(6, options.epicId);
  })();
  const { rig, transport, retries } = opened;
  const epicId = rig.handle.epicId;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: options.queryRetry, retryDelay: 0 },
      mutations: { retry: false },
    },
  });
  const calls = { list: 0 };
  const cloudCalls = { list: 0 };
  const computerCalls = { list: 0 };
  const choiceCalls = { list: 0 };
  const choiceRequests: MigrationChatChoicesRequest[] = [];
  let sendClicks = 0;
  const requestIds = { next: 0 };
  let listAnswer = options.listAnswer;
  let cloudListAnswer = options.cloudListAnswer;
  let computerChatsAnswer = options.computerChatsAnswer;
  let chatChoicesAnswer = options.chatChoicesAnswer;
  let closeAnswer = options.closeAnswer;
  let roleChangeSupportAnswer:
    | (() => Extract<PreviewChatRoleChangeResponse, { kind: "supported" }>)
    | null = null;
  let roleChangeSupportCalls = 0;
  const messengerOptions = {
    registry: hostRpcRegistry,
    requestId: () => {
      requestIds.next += 1;
      return `lesson-request-${String(requestIds.next)}`;
    },
    handlers: {
      "epic.listChatRecords": () => {
        calls.list += 1;
        return listAnswer();
      },
      "epic.listCloudChats": () => {
        cloudCalls.list += 1;
        return cloudListAnswer();
      },
      "epic.listChatsDuringMigration": () => {
        computerCalls.list += 1;
        return computerChatsAnswer();
      },
      "epic.chatChoices": (request: MigrationChatChoicesRequest) => {
        choiceCalls.list += 1;
        choiceRequests.push(request);
        return chatChoicesAnswer(request);
      },
      "epic.closeMigrationLesson": () => closeAnswer(),
      "epic.previewChatRoleChange": () => {
        roleChangeSupportCalls += 1;
        const answer = roleChangeSupportAnswer;
        if (answer === null)
          throw new Error("Role change support was not enabled in this rig");
        return answer();
      },
    },
  };
  const messenger = options.ignoreCloseAbort
    ? new LateAnswerMessenger(messengerOptions)
    : new MockHostMessenger<HostRpcRegistry>(messengerOptions);
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "lesson-token",
    }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  handleHostIds.set(rig.handle, HOST_ID);
  useAuthStore.setState({
    contextMetadata: { userId: "lesson-viewer", username: "lesson-viewer" },
  });
  useEpicCanvasStore.setState({
    tabsById: {
      "lesson-tab": {
        tabId: "lesson-tab",
        epicId,
        name: "Task",
        surfaceMode: { kind: "epic" },
      },
    },
    openTabOrder: ["lesson-tab"],
    activeTabId: "lesson-tab",
  });

  function Task(props: TaskProps): ReactNode {
    return createElement(
      EpicSessionContext.Provider,
      { value: props.sessionHandle },
      createElement(
        EpicSessionPresentationContext.Provider,
        { value: props.sessionPresentation },
        createElement(TaskContent, props),
      ),
    );
  }

  function TaskContent(props: TaskProps): ReactNode {
    const whatsNewPhase = useWhatsNewStore((state) => state.phase);
    const tourIsShown = props.tourOpen && whatsNewPhase === "over-app";
    useEpicSyncChatRecords(epicId);
    const cloudChats = useCloudChatList({
      client,
      taskId: epicId,
      enabled: true,
    });
    useDictationInTask(props.dictationEpicId, props.dictationPending);
    return createElement(
      Fragment,
      null,
      createElement(
        "button",
        { type: "button", "data-testid": "outside-app-control" },
        "Outside control",
      ),
      createElement(
        "div",
        {
          "data-testid": "epic-pane",
          className: "relative",
          "data-revision": props.revision,
        },
        createElement("div", {
          "data-testid": "epic-shell",
          "data-epic-shell-root": "true",
        }),
        createElement(EpicMigrationModal, { tabId: "lesson-tab", cloudChats }),
        props.secondMigrationWindowMounted
          ? createElement(EpicMigrationModal, {
              tabId: "lesson-tab-secondary",
              cloudChats,
            })
          : null,
        createElement(ChatMigrationProgressWindow),
        createElement(EpicConversionLossDialog, { epicId }),
        createElement("textarea", { "data-testid": "beside-window-textarea" }),
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "hosted-chat-control",
            "data-hosted-tile-instance-id": "tile-1",
            "data-hosted-canvas-pane-id": "pane-1",
            "data-hosted-view-tab-id": "lesson-tab",
            "data-hosted-view-tab-kind": "epic",
          },
          "Open chat input",
        ),
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "other-task-chat-control",
            "data-hosted-tile-instance-id": "tile-2",
            "data-hosted-canvas-pane-id": "pane-2",
            "data-hosted-view-tab-id": "other-tab",
            "data-hosted-view-tab-kind": "epic",
          },
          "Other task's chat input",
        ),
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "send-button",
            onClick: () => {
              sendClicks += 1;
            },
          },
          "Send",
        ),
        createElement(
          Dialog,
          { open: props.dialogOpen },
          createElement(
            DialogContent,
            null,
            createElement(DialogTitle, null, "Another task window"),
          ),
        ),
        createElement(
          Dialog,
          {
            open: tourIsShown,
            onOpenChange: (open: boolean) => {
              if (!open) useWhatsNewStore.getState().close();
            },
          },
          createElement(
            DialogContent,
            null,
            createElement(DialogTitle, null, "What's new"),
            createElement("p", null, "Tour content"),
          ),
        ),
      ),
    );
  }

  function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        EpicSessionContext.Provider,
        { value: rig.handle },
        createElement(
          EpicSessionPresentationContext.Provider,
          { value: null },
          createElement(
            EpicSessionHostClientContext.Provider,
            { value: client },
            props.children,
          ),
        ),
      ),
    );
  }

  let taskProps: TaskProps = {
    revision: 0,
    dialogOpen: false,
    tourOpen: false,
    dictationEpicId: null,
    dictationPending: false,
    secondMigrationWindowMounted: false,
    sessionPresentation: null,
    sessionHandle: rig.handle,
  };
  let view = render(createElement(Task, taskProps), { wrapper: Wrapper });
  const renderAgain = (changes: Partial<TaskProps>): void => {
    if (changes.sessionHandle !== undefined)
      handleHostIds.set(changes.sessionHandle, HOST_ID);
    taskProps = { ...taskProps, ...changes, revision: taskProps.revision + 1 };
    view.rerender(createElement(Task, taskProps));
  };
  const comeBack = (): void => {
    view.unmount();
    view = render(createElement(Task, taskProps), { wrapper: Wrapper });
  };
  const say = async (lesson: unknown, epoch: string): Promise<void> => {
    await act(async () => {
      transport.send(lessonSnapshot(lesson, epoch, null));
      await rig.handle.flush();
    });
  };
  const saySnapshot = async (
    lesson: unknown,
    epoch: string,
    migration: EpicMigrationStatus | null,
  ): Promise<void> => {
    await act(async () => {
      transport.send({ ...lessonSnapshot(lesson, epoch, null), migration });
      await rig.handle.flush();
    });
  };
  const drop = async (): Promise<void> => {
    await act(async () => {
      transport.drop();
      await rig.handle.flush();
    });
  };
  const reconnect = async (lesson: unknown, epoch: string): Promise<void> => {
    await act(async () => {
      transport.reconnect(6, lessonSnapshot(lesson, epoch, null));
      await rig.handle.flush();
    });
  };
  const reconnectFrame = async (frame: StreamFrameEnvelope): Promise<void> => {
    await act(async () => {
      transport.reconnect(6, frame);
      await rig.handle.flush();
    });
  };
  const sendFrame = async (frame: StreamFrameEnvelope): Promise<void> => {
    await act(async () => {
      transport.send(frame);
      await rig.handle.flush();
    });
  };
  const changeAccess = async (
    permissionRole: "owner" | "editor" | null,
    securityEpoch: number,
    epoch: string,
  ): Promise<void> => {
    await sendFrame({
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: epoch,
      securityEpoch,
      permissionRole,
    });
  };
  const deliverStateSnapshot = async (
    epoch: string,
    reason: "cold" | "authorityEpochChanged",
    position: number,
  ): Promise<void> => {
    await act(async () => {
      rig.deliverStateSnapshot(epoch, reason, position);
      await rig.handle.flush();
    });
  };
  const refreshListRequest = async (): Promise<void> => {
    const before = calls.list;
    invalidateEpicChatRecords(queryClient, HOST_ID);
    await waitFor(() => expect(calls.list).toBeGreaterThan(before));
  };
  const refreshList = async (): Promise<void> => {
    const before = calls.list;
    const stateBefore = taskProps.sessionHandle.store.getState();
    const answerBefore = stateBefore.chatRecordListAnswerSequence.getState();
    const failedBefore = stateBefore.chatRecordListFailed;
    invalidateEpicChatRecords(queryClient, HOST_ID);
    await waitFor(() => expect(calls.list).toBeGreaterThan(before));
    await waitFor(() => {
      const state = taskProps.sessionHandle.store.getState();
      expect(
        state.chatRecordListAnswerSequence.getState() > answerBefore ||
          (!failedBefore && state.chatRecordListFailed),
      ).toBe(true);
    });
    await waitFor(() => {
      const state = taskProps.sessionHandle.store.getState();
      expect(
        state.chatRecordListFailed ||
          (state.chatRecordListAuthoritative &&
            state.chatRecordListCycle === state.statusCycle),
      ).toBe(true);
    });
  };
  const waitForCurrentWholeList = async (): Promise<void> => {
    await waitFor(() => {
      const state = taskProps.sessionHandle.store.getState();
      expect(state.chatRecordListAuthoritative).toBe(true);
      expect(state.chatRecordListFailed).toBe(false);
      expect(state.chatRecordListCycle).toBe(state.statusCycle);
    });
  };
  return {
    epicId,
    rig,
    hostClient: client,
    queryClient,
    transport: {
      open: () => transport.open(),
      reopen: () => transport.reopen(),
      send: (frame) => {
        transport.send(frame);
      },
    },
    closeCalls: () =>
      messenger.calls.filter(
        ({ method }) => method === "epic.closeMigrationLesson",
      ),
    sendClicks: () => sendClicks,
    listCalls: () => calls.list,
    retries: () => retries,
    setListAnswer: (answer: () => Promise<ListResponse>) => {
      listAnswer = answer;
    },
    setCloudListAnswer: (answer: () => Promise<CloudListResponse>) => {
      cloudListAnswer = answer;
    },
    cloudListCalls: () => cloudCalls.list,
    computerChatsCalls: () => computerCalls.list,
    chatChoicesCalls: () => choiceCalls.list,
    chatChoiceRequests: () => choiceRequests,
    setChatChoicesAnswer: (answer) => {
      chatChoicesAnswer = answer;
    },
    setChatChoicesSupport: () => {
      recordNegotiatedHostManifest(
        HOST_ID,
        manifestOf(
          [
            ...BRANCH_COMPUTER_METHODS,
            "epic.listChatsDuringMigration",
            "epic.chatChoices",
          ],
          {
            "epic.listChatRecords": { major: 1, minor: 18 },
          },
        ),
      );
    },
    setComputerChatsAnswer: (answer) => {
      computerChatsAnswer = answer;
    },
    setCloseAnswer: (answer: () => Promise<CloseResponse>) => {
      closeAnswer = answer;
    },
    setRoleChangeSupport: (methods, answer) => {
      roleChangeSupportAnswer = answer;
      recordNegotiatedHostManifest(
        HOST_ID,
        manifestOf(
          [...BRANCH_COMPUTER_METHODS, "epic.closeMigrationLesson", ...methods],
          { "epic.listChatRecords": { major: 1, minor: 18 } },
        ),
      );
    },
    roleChangeSupportCalls: () => roleChangeSupportCalls,
    changeAccess,
    // The automatic read may already have failed. A second failure neither
    // changes the failure flag nor advances the successful answer sequence.
    waitForListFailure: async () => {
      const { store } = taskProps.sessionHandle;
      if (store.getState().chatRecordListFailed) return;
      await new Promise<void>((resolve) => {
        const unsubscribe = store.subscribe((state) => {
          if (!state.chatRecordListFailed) return;
          unsubscribe();
          resolve();
        });
      });
    },
    waitForWholeList: waitForCurrentWholeList,
    refreshList,
    refreshListRequest,
    say,
    saySnapshot,
    drop,
    reconnect,
    reconnectFrame,
    sendFrame,
    deliverStateSnapshot,
    renderAgain,
    leave: () => view.unmount(),
    comeBack,
    windowNode: () => screen.queryByTestId("epic-migration-modal"),
  };
}

export async function replaceWithExpectedSession(
  task: OpenedTask,
  epoch: string,
): Promise<LaneRig["handle"]> {
  const replacement = await openRigWithoutRecordsOfTask(6, task.epicId);
  await act(async () => {
    replacement.transport.send({
      ...lessonSnapshot({ state: "expected" }, epoch, null),
      migration: {
        state: "running",
        progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
      },
    });
    await replacement.rig.handle.flush();
  });
  task.renderAgain({
    sessionHandle: replacement.rig.handle,
    sessionPresentation: null,
  });
  await waitFor(() => {
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
  });
  return replacement.rig.handle;
}

export async function handOverToLesson(
  task: OpenedTask,
  recordRows: readonly ChatRecordSummaryV116[],
  epoch: string,
): Promise<HTMLElement | null> {
  const window = task.windowNode();
  task.setListAnswer(() => Promise.resolve(listOf(recordRows)));
  await task.say(
    { state: "due", migratedAt: 87, hideForOtherTasks: "off" },
    epoch,
  );
  await task.deliverStateSnapshot(epoch, "cold", 1);
  await task.refreshList();
  await waitFor(() => {
    // On a phone it is a tab.
    expect(
      screen.queryByRole("heading", { name: "Now" }) ??
        screen.queryByRole("tab", { name: "Now" }),
    ).not.toBeNull();
  });
  return window;
}

export function defaultTask(): WindowTaskOptions {
  return {
    ignoreCloseAbort: false,
    firstFrameIsMigration: false,
    queryRetry: false,
    epicId: undefined,
    listAnswer: () => Promise.resolve(listOf([])),
    cloudListAnswer: () => Promise.resolve({ chats: [] }),
    computerChatsAnswer: () =>
      Promise.resolve({ kind: "none", reason: "not available" }),
    chatChoicesAnswer: () => Promise.resolve(NO_CHAT_CHOICES),
    closeAnswer: () => Promise.resolve(saved()),
  };
}
