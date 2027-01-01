import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor as waitForPage,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, expect, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostMethodVersionUnsatisfiedError,
  HostTransportFailureError,
  type IHostMessenger,
  negotiatedVersionMeetsRequirement,
  type HostRequestOptions,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  markMayHaveReachedHost,
  markRequestNotSent,
  markTargetAnswer,
  HostRpcError,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { unsupportedHostMethodError } from "@traycer-clients/shared/host-transport/unavailable-method-degrade";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  changeChatRoleResponseSchema,
  previewChatRoleChangeResponseSchema,
  type ChangeChatRoleRequest,
  type ChangeChatRoleResponse,
  type PreviewChatRoleChangeRequest,
  type PreviewChatRoleChangeResponse,
} from "@traycer/protocol/host/epic/chat-role-change";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";
import { TaskChatsWindow } from "@/components/chat-role-change/task-chats-window";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  lessonSnapshot,
  makeRig,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import {
  invalidateEpicChatRecords,
  useEpicSyncChatRecords,
} from "@/hooks/chats/use-epic-chat-records";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ASK_METHOD,
  CHANGE_METHOD,
} from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeStore } from "@/lib/chat-role-change/role-change-store";
import { changeChatRole } from "@/lib/chat-role-change/change-chat-role";
import type { RoleChange } from "@/lib/chat-role-change/role-change-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: (entry: { readonly hostId: string }) =>
    globalThis.__roleChangeAvailability?.get(entry.hostId) ?? null,
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) =>
    globalThis.__roleChangeBinding?.hostClients.get(hostId) ?? null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => globalThis.__roleChangeBinding?.binding ?? null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => {
    let label = "Other computer";
    if (hostId === mockLocalHostEntry.hostId) label = "Studio Mac";
    else if (hostId === ROLE_CHANGE_OFFICE_HOST_ID) label = "Office PC";
    return { ...mockLocalHostEntry, hostId, label };
  },
}));

export const ROLE_CHANGE_HOST_ID = mockLocalHostEntry.hostId;
export const ROLE_CHANGE_OFFICE_HOST_ID = "role-change-office-host";
export const ROLE_CHANGE_VIEWER = "role-change-viewer";

export type RoleChangeHostAnswer =
  | PreviewChatRoleChangeResponse
  | ChangeChatRoleResponse;

type ChangePreviewRequest = Extract<
  PreviewChatRoleChangeRequest,
  { readonly kind: "change" }
>;

export interface RoleChangeHostDouble {
  readonly requests: ReadonlyArray<{
    readonly method: string;
    readonly params: unknown;
  }>;
  readonly previewRequests: ReadonlyArray<PreviewChatRoleChangeRequest>;
  /** The previews that ask what a change would do. */
  readonly asked: ReadonlyArray<ChangePreviewRequest>;
  readonly changeRequests: ReadonlyArray<ChangeChatRoleRequest>;
  /** The most change requests that were without an answer at one time. */
  readonly mostChangesAtOnce: number;
  readonly listRequests: number;
  readonly listeners: number;
  readonly replaceStream: () => void;
  readonly reconnectOldStream: () => void;
  readonly respondNext: (answer: RoleChangeHostAnswer) => void;
  readonly failNext: (kind: "arrived" | "not-sent" | "refused") => void;
  readonly setListChats: (chats: readonly ChatRecordSummaryV116[]) => void;
  readonly holdNextList: () => void;
  readonly failNextList: () => void;
  readonly releaseList: (chats: readonly ChatRecordSummaryV116[]) => void;
  readonly setSupported: (
    epicId: string,
    answer: PreviewChatRoleChangeResponse,
  ) => void;
  /** Keeps "What can you do?" without an answer until the result is called. */
  readonly holdSupported: () => () => void;
  readonly reconnect: () => void;
  readonly turnOff: () => void;
  readonly turnOn: () => void;
  readonly serveOnly: (
    methods: ReadonlyArray<
      "epic.previewChatRoleChange" | "epic.changeChatRole"
    >,
  ) => void;
}

export interface RoleChangeRig {
  readonly epicId: string;
  readonly chatRecord: (chatId: string) => ChatProjection | undefined;
  readonly sayNextLesson: () => Promise<void>;
  readonly startTaskMigration: () => Promise<void>;
  readonly queryClient: QueryClient;
  readonly host: RoleChangeHostDouble;
  readonly office: RoleChangeHostDouble;
  readonly render: () => Promise<RenderResult>;
  readonly renderWithoutSupported: () => Promise<RenderResult>;
  /** Has the task read its chats, for a window that opens without the lesson. */
  readonly listChats: () => Promise<void>;
  /** Waits until the open window knows what the computer can change. */
  readonly hearSupported: () => Promise<void>;
  readonly reconnect: (hostId: string) => void;
  readonly startChange: (change: RoleChange) => Promise<void>;
  readonly officeStartChange: (change: RoleChange) => Promise<void>;
  /** Another program answers on the computer now, with these methods of the two. */
  readonly serveOnly: (
    methods: ReadonlyArray<
      "epic.previewChatRoleChange" | "epic.changeChatRole"
    >,
  ) => void;
  readonly turnComputerOff: () => void;
  readonly turnComputerOn: () => void;
  readonly setPermissionRole: (role: "owner" | "editor" | null) => void;
  /** What stands around the window, to render something else in the task. */
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly dispose: () => void;
}

/** Refuses before it sends, as the real ones do, what a computer does not serve. */
class VersionCheckingMessenger extends MockHostMessenger<HostRpcRegistry> {
  constructor(
    private readonly hostId: string,
    options: ConstructorParameters<
      typeof MockHostMessenger<HostRpcRegistry>
    >[0],
  ) {
    super(options);
  }

  override async request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    const requestId = "role-change-rejected-before-send";
    const requirement = options.requiredHostMethodVersion;
    const negotiated =
      requirement === null
        ? undefined
        : (getNegotiatedHostMethodVersion(this.hostId, requirement.method) ??
          undefined);
    if (
      requirement !== null &&
      !negotiatedVersionMeetsRequirement(negotiated, requirement)
    )
      throw new HostMethodVersionUnsatisfiedError({
        requirement,
        negotiated,
        requestId,
        method,
        hostId: this.hostId,
      });
    if (getNegotiatedHostMethodVersion(this.hostId, method) === null)
      throw unsupportedHostMethodError(method, requestId);
    return super.request(method, params, options);
  }
}

class ComputerRoutingMessenger implements IHostMessenger<HostRpcRegistry> {
  constructor(
    private readonly computers: ReadonlyMap<string, VersionCheckingMessenger>,
  ) {}

  request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    const hostId = options.authority.endpoint.hostId;
    const messenger = this.computers.get(hostId);
    if (messenger === undefined) throw new Error(`unknown computer: ${hostId}`);
    return messenger.request(method, params, options);
  }

  requestWithResponseTimeout<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    responseTimeoutMs: number,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    const hostId = options.authority.endpoint.hostId;
    const messenger = this.computers.get(hostId);
    if (messenger === undefined) throw new Error(`unknown computer: ${hostId}`);
    return messenger.requestWithResponseTimeout(
      method,
      params,
      responseTimeoutMs,
      options,
    );
  }
}

interface QueuedAnswer {
  readonly answer: RoleChangeHostAnswer | null;
  readonly failure: "arrived" | "not-sent" | "refused" | null;
}

const openRigs = new Set<RoleChangeRig>();
let migrations = 0;

/**
 * Waits for what the computers were asked or the stores hold, too. The one of
 * Testing Library hears the page at once, and looks at the rest every 50 ms.
 */
export function waitFor<T>(check: () => T): Promise<T> {
  return waitForPage(check, { interval: 2 });
}

/**
 * A clock the test moves on, which also runs by itself. It ticks each
 * millisecond: a wait ends on a tick, and they are 20 ms apart by default.
 */
export function startClock(): void {
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1 });
}

/** The window, open over a task with `chats`. */
export async function openRoleChangeWindow(
  chats: readonly ChatRecordSummaryV116[],
): Promise<RoleChangeRig> {
  const rig = await makeRoleChangeRig(chats);
  await rig.render();
  return rig;
}

/** "Bots, threads and workers", open over a task with `chats`. */
export async function openTaskChatsWindow(
  chats: readonly ChatRecordSummaryV116[],
): Promise<RoleChangeRig> {
  const rig = await makeRoleChangeRig(chats);
  await rig.listChats();
  await renderTaskWindow(rig, taskTab(rig));
  await rig.hearSupported();
  return rig;
}

export async function closeLessonWindow(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "What changed in this task" }),
    ).toBeNull(),
  );
}

export function taskTab(rig: RoleChangeRig): string {
  return useEpicCanvasStore
    .getState()
    .openEpicTabInBackground(rig.epicId, undefined);
}

export async function renderTaskWindow(
  rig: RoleChangeRig,
  tabId: string,
): Promise<void> {
  const view = render(
    createElement(TaskChatsWindow, {
      epicId: rig.epicId,
      tabId,
      onClose: () => view.unmount(),
    }),
    { wrapper: rig.wrapper },
  );
  await screen.findByRole("dialog", { name: "Bots, threads and workers" });
}

export async function makeRoleChangeRig(
  initialChats: readonly ChatRecordSummaryV116[],
): Promise<RoleChangeRig> {
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: ROLE_CHANGE_VIEWER,
      userName: ROLE_CHANGE_VIEWER,
      email: `${ROLE_CHANGE_VIEWER}@example.test`,
    },
    contextMetadata: {
      userId: ROLE_CHANGE_VIEWER,
      username: ROLE_CHANGE_VIEWER,
    },
  });
  const { rig, transport } = await makeRig(6);
  // The app keeps what the person did in the window of one migration.
  migrations += 1;
  const lesson: EpicMigrationLesson = {
    state: "due",
    migratedAt: 1_000 + migrations,
    hideForOtherTasks: "off",
  };
  const epicId = rig.handle.epicId;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryDelay: 0 },
      mutations: { retry: false },
    },
  });
  const defaultSupported: PreviewChatRoleChangeResponse = {
    kind: "supported",
    changes: [{ from: "agent", to: "bot" }],
    undo: true,
  };
  const availabilityListeners = new Map<
    string,
    Set<(kind: "reconnect") => void>
  >();
  const availabilityBindings = new Map<
    string,
    {
      readonly client: {
        readonly subscribeAvailabilityRecovered: (
          listener: (kind: "reconnect") => void,
        ) => () => void;
      };
      readonly pin: () => void;
      readonly unpin: () => void;
    }
  >();
  const recover = (hostId: string, kind: "reconnect"): void => {
    for (const listener of availabilityListeners.get(hostId) ?? [])
      listener(kind);
  };
  function transportFailure(
    kind: "arrived" | "not-sent",
    method: string,
  ): HostTransportFailureError {
    const error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message:
        kind === "arrived"
          ? "connection ended after the call"
          : "connection ended before the call",
      requestId: "role-change-transport-failure",
      method,
      fatalDetails: null,
    });
    if (kind === "arrived") markMayHaveReachedHost(error);
    else markRequestNotSent(error);
    return error;
  }
  function throwFailure(
    kind: "arrived" | "not-sent" | "refused",
    method: string,
  ): never {
    if (kind !== "refused") throw transportFailure(kind, method);
    const error = new HostRpcError({
      code: "FORBIDDEN",
      message: "computer refused the change",
      requestId: "role-change-refused",
      method,
      fatalDetails: null,
    });
    markTargetAnswer(error);
    throw error;
  }
  function answerList(
    chats: readonly ChatRecordSummaryV116[],
    params: RequestOfMethod<HostRpcRegistry, "epic.listChatRecords"> | null,
  ) {
    const select =
      params !== null && "select" in params ? params.select : undefined;
    if (select?.kind === "ids") {
      const selected = new Set(select.ids);
      const found = chats.filter((chat) => selected.has(chat.chatId));
      const foundIds = new Set(found.map(({ chatId }) => chatId));
      return {
        kind: "rows" as const,
        chats: found,
        absent: select.ids.filter((id) => !foundIds.has(id)),
        notChat: [],
        undecided: [],
      };
    }
    const withoutAgents = select?.kind === "without-agents";
    return {
      kind: "snapshot" as const,
      publicationRedirectRevision: null,
      listStamp: null,
      ...(withoutAgents ? { appliedSelect: "without-agents" as const } : {}),
      chats: withoutAgents
        ? chats.filter((chat) => chat.chatKind !== "agent")
        : [...chats],
    };
  }
  const authority = mountTestSelectionAuthority({
    accountId: ROLE_CHANGE_VIEWER,
    hosts: [
      {
        hostId: ROLE_CHANGE_HOST_ID,
        // The app takes its own computer for starting, not for off.
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
      {
        hostId: ROLE_CHANGE_OFFICE_HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: null,
    readyComputers: [ROLE_CHANGE_HOST_ID, ROLE_CHANGE_OFFICE_HOST_ID],
  });
  for (const hostId of [ROLE_CHANGE_HOST_ID, ROLE_CHANGE_OFFICE_HOST_ID]) {
    const listeners = new Set<(kind: "reconnect") => void>();
    availabilityListeners.set(hostId, listeners);
  }
  globalThis.__roleChangeAvailability = availabilityBindings;
  function makeComputer(
    hostId: string,
    label: string,
    chats: readonly ChatRecordSummaryV116[],
  ): {
    readonly double: RoleChangeHostDouble;
    readonly entry: typeof mockLocalHostEntry;
    readonly messenger: VersionCheckingMessenger;
  } {
    const requests: { method: string; params: unknown }[] = [];
    const previews: PreviewChatRoleChangeRequest[] = [];
    const changes: ChangeChatRoleRequest[] = [];
    const queued: QueuedAnswer[] = [];
    const waiters: Array<(answer: QueuedAnswer) => void> = [];
    const supportedByTask = new Map<string, PreviewChatRoleChangeResponse>();
    let listedChats = [...chats];
    let listRequests = 0;
    let changesNow = 0;
    let mostChangesAtOnce = 0;
    let supportedMayAnswer: Promise<undefined> = Promise.resolve(undefined);
    let streamListeners = new Set<(kind: "reconnect") => void>();
    let previousStreamListeners: Set<(kind: "reconnect") => void> | null = null;
    const makeStreamBinding = (
      listeners: Set<(kind: "reconnect") => void>,
    ) => ({
      client: {
        subscribeAvailabilityRecovered: (
          listener: (kind: "reconnect") => void,
        ) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      pin: () => undefined,
      unpin: () => undefined,
    });
    let holdList = false;
    let failList = false;
    let listWaiter:
      | ((answer: readonly ChatRecordSummaryV116[]) => void)
      | null = null;
    let heldListParams: RequestOfMethod<
      HostRpcRegistry,
      "epic.listChatRecords"
    > | null = null;
    function takeAnswer(): Promise<QueuedAnswer> {
      const next = queued.shift();
      if (next !== undefined) {
        return next.answer === null && next.failure === null
          ? new Promise<QueuedAnswer>((resolve) => waiters.push(resolve))
          : Promise.resolve(next);
      }
      return new Promise((resolve) => waiters.push(resolve));
    }
    const messenger = new VersionCheckingMessenger(hostId, {
      registry: hostRpcRegistry,
      requestId: (() => {
        let next = 0;
        return () => `${hostId}-role-change-request-${String(++next)}`;
      })(),
      handlers: {
        "epic.previewChatRoleChange": async (params) => {
          requests.push({ method: "epic.previewChatRoleChange", params });
          previews.push(params);
          if (params.kind === "supported") {
            await supportedMayAnswer;
            return supportedByTask.get(params.epicId) ?? defaultSupported;
          }
          const answer = await takeAnswer();
          if (answer.failure !== null)
            throwFailure(answer.failure, "epic.previewChatRoleChange");
          if (answer.answer === null)
            throw new Error("host answer unavailable");
          return previewChatRoleChangeResponseSchema.parse(answer.answer);
        },
        "epic.changeChatRole": async (params) => {
          requests.push({ method: "epic.changeChatRole", params });
          changes.push(params);
          changesNow += 1;
          mostChangesAtOnce = Math.max(mostChangesAtOnce, changesNow);
          const answer = await takeAnswer().finally(() => {
            changesNow -= 1;
          });
          if (answer.failure !== null)
            throwFailure(answer.failure, "epic.changeChatRole");
          if (answer.answer === null)
            throw new Error("host answer unavailable");
          return changeChatRoleResponseSchema.parse(answer.answer);
        },
        "epic.closeMigrationLesson": () => ({ outcome: "saved" as const }),
        "epic.listChatRecords": (params) => {
          listRequests += 1;
          requests.push({ method: "epic.listChatRecords", params });
          if (failList) {
            failList = false;
            throw transportFailure("arrived", "epic.listChatRecords");
          }
          if (holdList) {
            holdList = false;
            heldListParams = params;
            return new Promise((resolve) => {
              listWaiter = (nextChats) =>
                resolve(answerList(nextChats, heldListParams));
            });
          }
          return answerList(listedChats, params);
        },
      },
    });
    const entry = { ...mockLocalHostEntry, hostId, label };
    streamListeners = availabilityListeners.get(hostId) ?? new Set();
    availabilityListeners.set(hostId, streamListeners);
    availabilityBindings.set(hostId, makeStreamBinding(streamListeners));
    const double: RoleChangeHostDouble = {
      get requests() {
        return requests;
      },
      get previewRequests() {
        return previews;
      },
      get asked() {
        return previews.flatMap((request) =>
          request.kind === "change" ? [request] : [],
        );
      },
      get changeRequests() {
        return changes;
      },
      get mostChangesAtOnce() {
        return mostChangesAtOnce;
      },
      get listRequests() {
        return listRequests;
      },
      get listeners() {
        return streamListeners.size;
      },
      replaceStream: () => {
        previousStreamListeners = streamListeners;
        streamListeners = new Set();
        availabilityListeners.set(hostId, streamListeners);
        availabilityBindings.set(hostId, makeStreamBinding(streamListeners));
      },
      reconnectOldStream: () => {
        for (const listener of previousStreamListeners ?? [])
          listener("reconnect");
      },
      respondNext: (answer) => {
        const waiter = waiters.shift();
        const next = { answer, failure: null } as const;
        if (waiter === undefined) queued.push(next);
        else waiter(next);
      },
      failNext: (kind) => {
        const waiter = waiters.shift();
        const next = { answer: null, failure: kind } as const;
        if (waiter === undefined) queued.push(next);
        else waiter(next);
      },
      setListChats: (nextChats) => {
        listedChats = [...nextChats];
      },
      holdNextList: () => {
        holdList = true;
      },
      failNextList: () => {
        failList = true;
      },
      releaseList: (nextChats) => {
        if (listWaiter === null) throw new Error("no list answer is held");
        const answer = listWaiter;
        listWaiter = null;
        listedChats = [...nextChats];
        answer(listedChats);
      },
      setSupported: (taskId, answer) => {
        supportedByTask.set(
          taskId,
          previewChatRoleChangeResponseSchema.parse(answer),
        );
      },
      holdSupported: () => {
        const { promise, resolve } = Promise.withResolvers<undefined>();
        supportedMayAnswer = promise;
        return () => resolve(undefined);
      },
      reconnect: () => recover(hostId, "reconnect"),
      turnOff: () => authority.goCold(hostId),
      turnOn: () => authority.connectComputer(hostId),
      serveOnly: (methods) => {
        act(() => serveRoleChange(methods, hostId));
      },
    };
    return { double, entry, messenger };
  }
  const studio = makeComputer(ROLE_CHANGE_HOST_ID, "Studio Mac", initialChats);
  const office = makeComputer(ROLE_CHANGE_OFFICE_HOST_ID, "Office PC", []);
  globalThis.__roleChangeAvailability = availabilityBindings;
  const computers = new Map([
    [ROLE_CHANGE_HOST_ID, studio],
    [ROLE_CHANGE_OFFICE_HOST_ID, office],
  ]);
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => computers.get(hostId)?.entry ?? null,
    messenger: new ComputerRoutingMessenger(
      new Map([
        [ROLE_CHANGE_HOST_ID, studio.messenger],
        [ROLE_CHANGE_OFFICE_HOST_ID, office.messenger],
      ]),
    ),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "role-change-token",
    }),
  );
  const client = spine.createRequester(studio.entry);
  const hostClients = new Map<string, HostClient<HostRpcRegistry>>();
  const clientForHostId = (hostId: string): HostClient<HostRpcRegistry> => {
    const existing = hostClients.get(hostId);
    if (existing !== undefined) return existing;
    const next = spine.createRequesterForHostId(hostId);
    hostClients.set(hostId, next);
    return next;
  };
  clientForHostId(ROLE_CHANGE_HOST_ID);
  clientForHostId(ROLE_CHANGE_OFFICE_HOST_ID);
  globalThis.__roleChangeBinding = {
    binding: { hostId: null, hostClient: spine },
    hostClients,
  };
  handleHostIds.set(rig.handle, ROLE_CHANGE_HOST_ID);
  getOpenEpicRegistry().acquire(epicId, () => rig.handle);
  studio.double.serveOnly([
    "epic.previewChatRoleChange",
    "epic.changeChatRole",
  ]);
  office.double.serveOnly([
    "epic.previewChatRoleChange",
    "epic.changeChatRole",
  ]);
  const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        EpicSessionContext.Provider,
        { value: rig.handle },
        createElement(
          EpicSessionHostClientContext.Provider,
          { value: client },
          props.children,
        ),
      ),
    );
  function syncChats(): void {
    renderHook(() => useEpicSyncChatRecords(epicId), { wrapper });
  }
  async function listedChats(): Promise<void> {
    await act(async () => {
      transport.send(lessonSnapshot(lesson, "role-change-window-epoch", null));
      await opened.handle.flush();
    });
    const previousListRequests = studio.double.listRequests;
    invalidateEpicChatRecords(queryClient, ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(studio.double.listRequests).toBeGreaterThan(previousListRequests),
    );
    await waitFor(() => {
      const state = opened.handle.store.getState();
      expect(state.chatRecordListAuthoritative).toBe(true);
      expect(state.chatRecordListFailed).toBe(false);
      expect(state.chatRecordListCycle).toBe(state.statusCycle);
    });
  }
  async function hearSupported(): Promise<void> {
    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .some(({ state }) => {
            const answer = previewChatRoleChangeResponseSchema.safeParse(
              state.data,
            );
            return answer.success && answer.data.kind === "supported";
          }),
      ).toBe(true),
    );
  }
  function becomeOwner(): void {
    act(() =>
      opened.handle.store.setState({ confirmedPermissionRole: "owner" }),
    );
  }
  async function renderWindow(
    waitForSupported: boolean,
  ): Promise<RenderResult> {
    // The window does not open while the tour can still come first.
    useWhatsNewStore.getState().close();
    syncChats();
    const view = render(
      createElement(
        "div",
        { "data-testid": "epic-pane" },
        createElement("div", { "data-epic-shell-root": "true" }),
        createElement(EpicMigrationModal, {
          tabId: "role-change-tab",
          cloudChats: PENDING_CLOUD_CHATS,
        }),
      ),
      { wrapper },
    );
    await listedChats();
    const servesBoth = [ASK_METHOD, CHANGE_METHOD].every(
      (method) =>
        getNegotiatedHostMethodVersion(ROLE_CHANGE_HOST_ID, method) !== null,
    );
    if (servesBoth && waitForSupported) await hearSupported();
    await screen.findByRole("heading", { name: "What changed in this task" });
    becomeOwner();
    return view;
  }
  const opened = rig;
  await opened.handle.flush();
  transport.send(lessonSnapshot(lesson, "role-change-epoch", null));
  await opened.handle.flush();
  const roleChangeRig: RoleChangeRig = {
    epicId,
    chatRecord: (chatId) =>
      opened.handle.store.getState().chatRecords.byId[chatId],
    sayNextLesson: async () => {
      await act(async () => {
        transport.send(
          lessonSnapshot(
            { ...lesson, migratedAt: lesson.migratedAt + 1 },
            "role-change-window-epoch",
            null,
          ),
        );
        await opened.handle.flush();
      });
    },
    startTaskMigration: async () => {
      await act(async () => {
        transport.send({
          ...lessonSnapshot(lesson, "role-change-window-epoch", null),
          migration: {
            state: "running",
            progress: { phase: "upload", chunksDone: 1, chunksTotal: 2 },
          },
        });
        await opened.handle.flush();
      });
    },
    queryClient,
    host: studio.double,
    office: office.double,
    render: () => renderWindow(true),
    renderWithoutSupported: () => renderWindow(false),
    listChats: async () => {
      syncChats();
      await listedChats();
      becomeOwner();
    },
    hearSupported,
    reconnect: (hostId) => {
      if (
        hostId !== ROLE_CHANGE_HOST_ID &&
        hostId !== ROLE_CHANGE_OFFICE_HOST_ID
      )
        throw new Error("unknown host");
      recover(hostId, "reconnect");
    },
    startChange: (change) =>
      changeChatRole(change, {
        client,
        queryClient,
        viewerHostId: ROLE_CHANGE_HOST_ID,
      }),
    officeStartChange: (change) =>
      changeChatRole(change, {
        client: clientForHostId(ROLE_CHANGE_OFFICE_HOST_ID),
        queryClient,
        viewerHostId: ROLE_CHANGE_HOST_ID,
      }),
    serveOnly: (methods) => {
      studio.double.serveOnly(methods);
    },
    turnComputerOff: () => {
      studio.double.turnOff();
    },
    turnComputerOn: () => {
      studio.double.turnOn();
    },
    setPermissionRole: (role) => {
      opened.handle.store.setState({ confirmedPermissionRole: role });
    },
    wrapper,
    dispose: () => {
      if (!openRigs.delete(roleChangeRig)) return;
      cleanup();
      getOpenEpicRegistry().release(epicId, "discard", null);
      opened.handle.dispose();
      useRoleChangeStore.setState(useRoleChangeStore.getInitialState(), true);
      useAuthStore.setState(useAuthStore.getInitialState(), true);
      useWhatsNewStore.setState(useWhatsNewStore.getInitialState(), true);
      window.localStorage.clear();
      queryClient.clear();
      resetNegotiatedManifests();
      useSelectionAuthorityStore.getState().reset();
      globalThis.__roleChangeAvailability = undefined;
      globalThis.__roleChangeBinding = undefined;
    },
  };
  openRigs.add(roleChangeRig);
  return roleChangeRig;
}

export function roleChangeChat(
  chatId: string,
  options: Partial<ChatRecordSummaryV116>,
): ChatRecordSummaryV116 {
  const createdAt = 100;
  return {
    chatId,
    ownerUserId: ROLE_CHANGE_VIEWER,
    originHostId: ROLE_CHANGE_HOST_ID,
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    parentKind: "none",
    createdAt,
    updatedAt: createdAt + 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
    ...options,
  };
}

export function previewChange(
  epicId: string,
  chatIds: readonly string[],
): Extract<PreviewChatRoleChangeResponse, { kind: "change" }> {
  return {
    kind: "change",
    epicId,
    mark: "role-change-mark",
    maxChats: 200,
    stopped: null,
    chats: chatIds.map((chatId) => ({
      chatId,
      status: "can-change",
      workers: 0,
      threadsToBots: 0,
      archivedThreadsToBots: 0,
      threadsMovedUp: 0,
    })),
  };
}

export function changedAnswer(
  chatIds: readonly string[],
  options: {
    readonly statuses:
      | readonly ("changed" | "already-there" | "not-known")[]
      | undefined;
  },
): ChangeChatRoleResponse {
  return {
    results: chatIds.map((chatId, index) => ({
      chatId,
      status: options.statuses?.[index] ?? "changed",
    })),
    stopped: null,
    undo: null,
  };
}

function serveRoleChange(methods: readonly string[], hostId: string): void {
  recordNegotiatedHostManifest(
    hostId,
    manifestOf(
      [...BRANCH_COMPUTER_METHODS, "epic.closeMigrationLesson", ...methods],
      {
        // The role cases exercise the whole-list compatibility path. The
        // shared short-list fixture tests opening views that need the whole list.
        "epic.listChatRecords": { major: 1, minor: 17 },
      },
    ),
  );
}

/** The chat as its computer lists it once it is a bot of its own. */
export function asBot(chat: ChatRecordSummaryV116): ChatRecordSummaryV116 {
  return {
    ...movedOn(chat),
    chatKind: "bot",
    parentChatId: null,
    parentKind: "none",
    threadOf: undefined,
  };
}

/** The chat as its computer lists it once it is a worker of `botId`. */
export function asWorkerOf(
  chat: ChatRecordSummaryV116,
  botId: string,
): ChatRecordSummaryV116 {
  return {
    ...movedOn(chat),
    chatKind: "agent",
    parentChatId: botId,
    parentKind: "chat",
  };
}

/** The chat as its computer lists it once it is a thread of `botId`. */
export function asThreadUnder(
  chat: ChatRecordSummaryV116,
  botId: string,
  parentId: string,
): ChatRecordSummaryV116 {
  return {
    ...movedOn(chat),
    chatKind: "thread",
    parentChatId: parentId,
    parentKind: "chat",
    threadOf: botId,
  };
}

function movedOn(chat: ChatRecordSummaryV116): ChatRecordSummaryV116 {
  return {
    ...chat,
    revision: chat.revision + 1,
    oldHistory: chat.oldHistory ?? {
      version: 1,
      state: "unfolded",
      parentBefore: chat.parentChatId,
    },
  };
}

/** Opens the list of a chat's row, chooses in it, and says yes. */
export async function chooseFor(chat: string, place: string): Promise<void> {
  const name = `Change to… ${chat}`;
  fireEvent.click(await screen.findByRole("button", { name }));
  // Looks only in what has just opened: a look at the whole page is slow.
  const list = await screen.findByRole("dialog", { name });
  fireEvent.click(await within(list).findByRole("option", { name: place }));
  const question = await screen.findByRole("dialog", { name: /^Make “/ });
  fireEvent.click(
    within(question).getByRole("button", { name: place.replace("…", "") }),
  );
}

/** Opens the line the workers of a bot are folded under. */
export async function openWorkers(count: number): Promise<void> {
  const name = count === 1 ? "1 worker" : `${String(count)} workers`;
  fireEvent.click(
    await screen.findByRole("button", { name: new RegExp(name) }),
  );
}

/** The heading's sentence, whose names and words are elements of their own. */
export function querySentence(text: string): HTMLElement | null {
  return screen.queryByText(
    (_, element) => element?.tagName === "P" && element.textContent === text,
  );
}

export function findSentence(text: string): Promise<HTMLElement> {
  return screen.findByText(
    (_, element) => element?.tagName === "P" && element.textContent === text,
  );
}

declare global {
  var __roleChangeAvailability:
    | Map<
        string,
        {
          readonly client: {
            readonly subscribeAvailabilityRecovered: (
              listener: (kind: "reconnect") => void,
            ) => () => void;
          };
          readonly pin: () => void;
          readonly unpin: () => void;
        }
      >
    | undefined;
  var __roleChangeBinding:
    | {
        readonly binding: Pick<
          HostRuntimeBinding<HostRpcRegistry>,
          "hostId" | "hostClient"
        >;
        readonly hostClients: ReadonlyMap<string, HostClient<HostRpcRegistry>>;
      }
    | undefined;
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  for (const rig of openRigs) rig.dispose();
});
