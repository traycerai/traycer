import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  chatChoicesResponseSchema,
  type ChatChoicesRequest,
  type ChatChoicePlace,
  type ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import {
  listChatsDuringMigrationResponseSchema,
  type ChatDuringMigration,
} from "@traycer/protocol/host/epic/chats-during-migration";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import { watchConnection } from "@/lib/chat-role-change/supported-changes";
import {
  CHOICES_METHOD,
  type ChoicesWay,
} from "@/lib/chat-choices/choose-chats";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudEpicTasksPagesStore } from "@/stores/epics/cloud-epic-tasks-pages-store";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";

export const HOST_ID = mockRemoteHostEntry.hostId;
export const PERSON_ID = "choices-person";

export function chat(
  chatId: string,
  fields: Partial<ChatDuringMigration>,
): ChatDuringMigration {
  return {
    chatId,
    title: chatId,
    parentChatId: null,
    createdAt: 1,
    archived: false,
    role: null,
    canChoose: true,
    ...fields,
  };
}

export function chatsOf(
  chats: readonly ChatDuringMigration[],
): ReadonlyMap<string, ChatDuringMigration> {
  listChatsDuringMigrationResponseSchema.parse({
    kind: "chats",
    epicId: "validated-fixture",
    ownerUserId: PERSON_ID,
    chats,
  });
  return new Map(chats.map((entry) => [entry.chatId, entry]));
}

export function answerFrom(
  mark: string,
  pairs: readonly (readonly [string, ChatChoicePlace])[],
  open: boolean,
): ChatChoicesResponse {
  return choicesAnswer(
    mark,
    pairs.map(([chatId, place]) => ({
      chatId,
      place,
      parentChatId: place.kind === "bot" ? null : place.botChatId,
      status: "waiting" as const,
    })),
    open,
  );
}

export function choicesAnswer(
  mark: string,
  choices: readonly {
    readonly chatId: string;
    readonly place: ChatChoicePlace;
    readonly parentChatId: string | null;
    readonly status: "waiting" | "changed";
  }[],
  open: boolean,
): Extract<ChatChoicesResponse, { readonly kind: "choices" }> {
  const parsed = chatChoicesResponseSchema.parse({
    kind: "choices",
    mark,
    open,
    choices,
    refused: [],
  });
  if (parsed.kind !== "choices")
    throw new Error("choices fixture did not produce choices");
  return parsed;
}

export function choicesRefusalAnswer(
  mark: string,
  choices: readonly {
    readonly chatId: string;
    readonly place: ChatChoicePlace;
    readonly parentChatId: string | null;
    readonly status: "waiting" | "changed";
  }[],
  open: boolean,
  refused: readonly {
    readonly chatId: string;
    readonly reason: string;
    readonly connections: readonly {
      readonly provider: string;
      readonly kind: "channel" | "trigger" | "conversation";
    }[];
  }[],
): ChatChoicesResponse {
  return chatChoicesResponseSchema.parse({
    kind: "choices",
    mark,
    open,
    choices,
    refused,
  });
}

export interface ChoiceComputer {
  answer(rig: ChatChoicesRig, index: number): void;
  serve(rig: ChatChoicesRig): void;
  saveFromOtherDevice(
    choices: readonly (readonly [string, ChatChoicePlace])[],
  ): void;
  close(): void;
  loseAnswer(rig: ChatChoicesRig, index: number): void;
  refuseNext(
    refused: readonly { readonly chatId: string; readonly reason: string }[],
  ): void;
}

function sameList(
  one: ReadonlyMap<string, ChatChoicePlace>,
  two: ReadonlyMap<string, ChatChoicePlace>,
): boolean {
  const placeKey = (place: ChatChoicePlace): string =>
    place.kind === "bot" ? "bot" : `${place.kind}:${place.botChatId}`;

  return (
    one.size === two.size &&
    [...one].every(([id, place]) => {
      const other = two.get(id);
      return other !== undefined && placeKey(other) === placeKey(place);
    })
  );
}

export function choiceComputer(initial: ChoicesListFixture): ChoiceComputer {
  let mark = Number(initial.mark.slice(1)) || 0;
  let open = initial.open;
  let choices = [...initial.choices];
  let refuse: readonly { readonly chatId: string; readonly reason: string }[] =
    [];

  const current = (
    refused: readonly {
      readonly chatId: string;
      readonly reason: string;
    }[],
  ): ChatChoicesResponse =>
    choicesRefusalAnswer(
      `m${String(mark)}`,
      choices,
      open,
      refused.map(({ chatId, reason }) => ({
        chatId,
        reason,
        connections: [],
      })),
    );

  const save = (request: ChatChoicesRequest): ChatChoicesResponse => {
    if (request.kind === "read") return current([]);
    const proposed = new Map(
      request.choices.map(({ chatId, place }) => [chatId, place]),
    );
    if (
      !open ||
      request.mark !== `m${String(mark)}` ||
      sameList(
        proposed,
        new Map(choices.map(({ chatId, place }) => [chatId, place])),
      )
    )
      return current([]);
    const refused = refuse;
    refuse = [];
    if (refused.length > 0) return current(refused);
    choices = request.choices.map(({ chatId, place }) => ({
      chatId,
      place,
      parentChatId: place.kind === "bot" ? null : place.botChatId,
      status: "waiting" as const,
    }));
    mark += 1;
    return current([]);
  };

  const answer = (rig: ChatChoicesRig, index: number): void => {
    const pending = rig.pending.at(index);
    if (pending === undefined) throw new Error(`no request ${String(index)}`);
    rig.respond(index, save(pending.request));
  };

  return {
    answer,
    serve: (rig) => {
      void (async () => {
        for (;;) {
          const pending = await rig.next();
          const index = rig.pending.indexOf(pending);
          if (index < 0) throw new Error("served request was not recorded");
          answer(rig, index);
        }
      })();
    },
    saveFromOtherDevice: (next) => {
      choices = next.map(([chatId, place]) => ({
        chatId,
        place,
        parentChatId: place.kind === "bot" ? null : place.botChatId,
        status: "waiting" as const,
      }));
      mark += 1;
    },
    close: () => {
      open = false;
      mark += 1;
    },
    loseAnswer: (rig, index) => {
      const pending = rig.pending.at(index);
      if (pending === undefined) throw new Error(`no request ${String(index)}`);
      save(pending.request);
    },
    refuseNext: (refused) => {
      refuse = refused;
    },
  };
}

interface ChoicesListFixture {
  readonly mark: string;
  readonly open: boolean;
  readonly choices: readonly {
    readonly chatId: string;
    readonly place: ChatChoicePlace;
    readonly parentChatId: string | null;
    readonly status: "waiting" | "changed";
  }[];
}

export type ChoicesRequest = RequestOfMethod<
  HostRpcRegistry,
  typeof CHOICES_METHOD
>;

type Pending = {
  readonly request: ChoicesRequest;
  readonly resolve: (answer: ChatChoicesResponse) => void;
  readonly reject: (error: Error) => void;
};

export interface ChatChoicesRig {
  readonly way: ChoicesWay;
  readonly requests: ChoicesRequest[];
  readonly methods: Array<{ readonly method: string }>;
  readonly pending: Pending[];
  next(): Promise<Pending>;
  respond(index: number, answer: ChatChoicesResponse): void;
  respondUnchecked(index: number, answer: ChatChoicesResponse): void;
  fail(index: number): void;
  connect(): void;
  reconnect(): void;
  disconnect(): void;
}

const streamWatchCleanups = new Set<() => void>();

export function makeRig(epicId: string): ChatChoicesRig {
  resetStores();
  const requests: ChoicesRequest[] = [];
  const pending: Pending[] = [];
  const nextWaiters: Array<(request: Pending) => void> = [];
  let nextUnread = 0;
  const queryClient = new QueryClient();
  let stopWatching: (() => void) | null = null;
  resetFakeDurableStreamTransports();
  fakeDurableStreamTransports().opener(HOST_ID);
  const stream = fakeDurableStreamTransports().records.at(-1);
  if (stream === undefined) throw new Error("stream fixture was not created");
  const binding = {
    client: stream.wsStreamClient,
    transportKey: HOST_ID,
    pin: () => undefined,
    unpin: () => undefined,
  };
  const disconnect = (): void => {
    stopWatching?.();
    stopWatching = null;
    streamWatchCleanups.delete(disconnect);
  };
  streamWatchCleanups.add(disconnect);
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: (() => {
      let sequence = 0;
      return () => `choices-${String(++sequence)}`;
    })(),
    handlers: {
      [CHOICES_METHOD]: (request) => {
        requests.push(request);
        return new Promise<ChatChoicesResponse>((resolve, reject) => {
          const scripted = { request, resolve, reject };
          pending.push(scripted);
          const waiter = nextWaiters.shift();
          if (waiter !== undefined) {
            nextUnread += 1;
            waiter(scripted);
          }
        });
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockRemoteHostEntry : null),
    schedulingPolicy: hostRpcSchedulingPolicy,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "choices-token",
    }),
  );
  const client = spine.createRequester(mockRemoteHostEntry);
  return {
    way: { epicId, hostId: HOST_ID, client },
    requests,
    methods: messenger.calls,
    pending,
    next: () => {
      const request = pending.at(nextUnread);
      if (request !== undefined) {
        nextUnread += 1;
        return Promise.resolve(request);
      }
      return new Promise((resolve) => nextWaiters.push(resolve));
    },
    respond: (index, answer) => {
      const request = pending.slice(index, index + 1).at(0);
      if (request === undefined) throw new Error(`no request ${String(index)}`);
      request.resolve(chatChoicesResponseSchema.parse(answer));
    },
    respondUnchecked: (index, answer) => {
      const request = pending.slice(index, index + 1).at(0);
      if (request === undefined) throw new Error(`no request ${String(index)}`);
      request.resolve(answer);
    },
    fail: (index) => {
      const request = pending.slice(index, index + 1).at(0);
      if (request === undefined) throw new Error(`no request ${String(index)}`);
      request.reject(new Error("scripted failure"));
    },
    connect: () => {
      stopWatching ??= watchConnection(HOST_ID, binding, queryClient);
      stream.recoverAvailability("reconnect");
    },
    reconnect: () => stream.recoverAvailability("reconnect"),
    disconnect,
  };
}

export function resetStores(): void {
  for (const disconnect of streamWatchCleanups) disconnect();
  streamWatchCleanups.clear();
  useChatChoicesStore.setState({ tasks: new Map() });
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: PERSON_ID,
      userName: PERSON_ID,
      email: "choices@example.test",
    },
    contextMetadata: { userId: PERSON_ID, username: PERSON_ID },
    subscriptionStatus: "FREE",
    cloudVerdictLoss: "unreachable",
    hostRefusedHeldBearer: false,
  });
  useCloudEpicTasksPagesStore.setState({
    pagesByIdentity: {},
    generationByIdentity: {},
    identitiesWithDisplacedRowsPage: new Set(),
    deletedEpicIdsByScope: {},
  });
}
