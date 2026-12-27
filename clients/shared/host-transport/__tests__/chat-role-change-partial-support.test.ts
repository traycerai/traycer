import { describe, expect, it } from "vitest";
import {
  clientFrameSchema,
  type ClientRequestFrame,
  type HostFrame,
  type HostOpenAckFrame,
} from "@traycer/protocol/framework/ws-protocol";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { roleChangeResultsFor } from "@traycer/protocol/host/epic/chat-role-change";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { MutableBearerLease } from "../../auth/bearer-source";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
  type HostRequestAuthority,
  type RequestOfMethod,
  type RequiredHostMethodVersion,
  type ResponseOfMethod,
} from "../host-messenger";
import type { DialPriority } from "../dial-priority";
import { WsRpcClient } from "../ws-rpc-client";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "../ws-factory";

class FakeSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sent: ClientRequestFrame[] = [];
  private readonly requestWaiters: Array<(frame: ClientRequestFrame) => void> =
    [];

  send(data: string): void {
    const frame = clientFrameSchema.parse(JSON.parse(data));
    if (frame.kind !== "request") return;
    this.sent.push(frame);
    this.requestWaiters.shift()?.(frame);
  }

  close(): void {}

  open(): void {
    this.onopen?.({ type: "open" });
  }

  receive(frame: HostFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  nextRequest(): Promise<ClientRequestFrame> {
    const existing = this.sent[0];
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve) => this.requestWaiters.push(resolve));
  }
}

function makeClient<Registry extends VersionedRpcRegistry>(registry: Registry) {
  const sockets: FakeSocket[] = [];
  const waiters: Array<(socket: FakeSocket) => void> = [];
  const factory: IWebSocketFactory = {
    create(_url: string, _priority: DialPriority): WebSocketLike {
      const socket = new FakeSocket();
      sockets.push(socket);
      waiters.shift()?.(socket);
      return socket;
    },
  };
  const client = new WsRpcClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry,
    requestId: () => `req-${sockets.length + 1}`,
    webSocketFactory: factory,
    dialTimeoutMs: 1000,
    frameTimeoutMs: 1000,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
  const authority: HostRequestAuthority = {
    endpoint: {
      hostId: mockLocalHostEntry.hostId,
      websocketUrl: mockLocalHostEntry.websocketUrl,
    },
    bearer: new MutableBearerLease("token", "test-user"),
    abortSignal: new AbortController().signal,
  };
  return {
    client,
    authority,
    nextSocket: () =>
      new Promise<FakeSocket>((resolve) => waiters.push(resolve)),
  };
}

function ack(
  methods: Readonly<
    Record<string, { readonly major: number; readonly minor: number }>
  >,
): HostOpenAckFrame {
  return {
    kind: "openAck",
    manifest: { "host.status": { major: 1, minor: 12 } },
    optionalManifest: methods,
  };
}

async function sendOnFreshSocket<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
>(input: {
  readonly client: WsRpcClient<Registry>;
  readonly authority: HostRequestAuthority;
  readonly nextSocket: () => Promise<FakeSocket>;
  readonly method: Method;
  readonly params: RequestOfMethod<Registry, Method>;
  readonly requiredHostMethodVersion: RequiredHostMethodVersion | null;
  readonly openAck: HostOpenAckFrame;
}): Promise<{
  readonly socket: FakeSocket;
  readonly pending: Promise<ResponseOfMethod<Registry, Method>>;
}> {
  const socketPromise = input.nextSocket();
  const pending = input.client.request(input.method, input.params, {
    authority: input.authority,
    replayMustBeKeyed: false,
    requiredHostMethodVersion: input.requiredHostMethodVersion,
    idempotencyKey: null,
  });
  const socket = await socketPromise;
  socket.open();
  socket.receive(input.openAck);
  return { socket, pending };
}

const undoRequest = {
  kind: "undo" as const,
  epicId: "epic-1",
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  undoId: "undo-1",
};

function answer(
  socket: FakeSocket,
  request: ClientRequestFrame,
  result: unknown,
): void {
  socket.receive({
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result,
    error: null,
  });
}

describe("chat role change partial support", () => {
  it("refuses both calls on an older host and still sends Make bot", async () => {
    const rig = makeClient(hostRpcRegistry);
    const oldHost = ack({ "epic.reparentChat": { major: 1, minor: 1 } });
    for (const method of [
      "epic.previewChatRoleChange",
      "epic.changeChatRole",
    ] as const) {
      const { socket, pending } = await sendOnFreshSocket({
        ...rig,
        method,
        params:
          method === "epic.previewChatRoleChange"
            ? { kind: "supported", epicId: "epic-1" }
            : undoRequest,
        requiredHostMethodVersion: null,
        openAck: oldHost,
      });
      await expect(pending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED",
      );
      expect(socket.sent).toHaveLength(0);
    }
    const { socket, pending } = await sendOnFreshSocket({
      ...rig,
      method: "epic.reparentChat",
      params: {
        epicId: "epic-1",
        chatId: "chat-1",
        newParentId: null,
        threadAction: "promote",
      },
      requiredHostMethodVersion: null,
      openAck: oldHost,
    });
    const request = await socket.nextRequest();
    expect(request.method).toBe("epic.reparentChat");
    expect(request.params).toEqual({
      epicId: "epic-1",
      chatId: "chat-1",
      newParentId: null,
      threadAction: "promote",
    });
    answer(socket, request, { updated: true });
    await expect(pending).resolves.toEqual({ updated: true });
  });

  it("sends Ask when only Ask is stated and refuses Change", async () => {
    const rig = makeClient(hostRpcRegistry);
    const ask = await sendOnFreshSocket({
      ...rig,
      method: "epic.previewChatRoleChange",
      params: { kind: "supported", epicId: "epic-1" },
      requiredHostMethodVersion: null,
      openAck: ack({ "epic.previewChatRoleChange": { major: 1, minor: 0 } }),
    });
    const request = await ask.socket.nextRequest();
    expect(request.method).toBe("epic.previewChatRoleChange");
    expect(request.params).toEqual({ kind: "supported", epicId: "epic-1" });
    answer(ask.socket, request, {
      kind: "supported",
      changes: [],
      undo: false,
    });
    await expect(ask.pending).resolves.toEqual({
      kind: "supported",
      changes: [],
      undo: false,
    });

    const change = await sendOnFreshSocket({
      ...rig,
      method: "epic.changeChatRole",
      params: undoRequest,
      requiredHostMethodVersion: null,
      openAck: ack({ "epic.previewChatRoleChange": { major: 1, minor: 0 } }),
    });
    await expect(change.pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED",
    );
    expect(change.socket.sent).toHaveLength(0);
  });

  it("refuses Change before sending when the host states Change but not Ask", async () => {
    const rig = makeClient(hostRpcRegistry);
    const requirement = {
      method: "epic.previewChatRoleChange",
      version: { major: 1, minor: 0 },
    } as const;
    const change = await sendOnFreshSocket({
      ...rig,
      method: "epic.changeChatRole",
      params: undoRequest,
      requiredHostMethodVersion: requirement,
      openAck: ack({ "epic.changeChatRole": { major: 1, minor: 0 } }),
    });
    await expect(change.pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostMethodVersionUnsatisfiedError &&
        error.requirement.method === requirement.method &&
        error.requirement.version.major === requirement.version.major &&
        error.requirement.version.minor === requirement.version.minor,
    );
    expect(change.socket.sent).toHaveLength(0);
  });

  it("accepts Change with both names, then refuses the same call after reconnect", async () => {
    const rig = makeClient(hostRpcRegistry);
    const requiredHostMethodVersion = {
      method: "epic.previewChatRoleChange",
      version: { major: 1, minor: 0 },
    } as const;
    const bothNames = ack({
      "epic.previewChatRoleChange": { major: 1, minor: 0 },
      "epic.changeChatRole": { major: 1, minor: 0 },
    });
    const first = await sendOnFreshSocket({
      ...rig,
      method: "epic.changeChatRole",
      params: undoRequest,
      requiredHostMethodVersion,
      openAck: bothNames,
    });
    const request = await first.socket.nextRequest();
    expect(request.method).toBe("epic.changeChatRole");
    expect(request.params).toEqual(undoRequest);
    answer(first.socket, request, { stopped: null, results: [], undo: null });
    await expect(first.pending).resolves.toEqual({
      stopped: null,
      results: [],
      undo: null,
    });

    const second = await sendOnFreshSocket({
      ...rig,
      method: "epic.changeChatRole",
      params: undoRequest,
      requiredHostMethodVersion,
      openAck: ack({}),
    });
    await expect(second.pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostMethodVersionUnsatisfiedError &&
        error.requirement.method === requiredHostMethodVersion.method &&
        error.requirement.version.major ===
          requiredHostMethodVersion.version.major &&
        error.requirement.version.minor ===
          requiredHostMethodVersion.version.minor,
    );
    expect(second.socket.sent).toHaveLength(0);
  });

  it("lets an older registry handshake with a newer host and send Make bot", async () => {
    const {
      "epic.previewChatRoleChange": _preview,
      "epic.changeChatRole": _change,
      ...olderRegistry
    } = hostRpcRegistry;
    const rig = makeClient(olderRegistry);
    const { socket, pending } = await sendOnFreshSocket({
      ...rig,
      method: "epic.reparentChat",
      params: {
        epicId: "epic-1",
        chatId: "chat-1",
        newParentId: null,
        threadAction: "promote",
      },
      requiredHostMethodVersion: null,
      openAck: ack({
        "epic.previewChatRoleChange": { major: 1, minor: 0 },
        "epic.changeChatRole": { major: 1, minor: 0 },
        "epic.reparentChat": { major: 1, minor: 1 },
      }),
    });
    const request = await socket.nextRequest();
    expect(request.method).toBe("epic.reparentChat");
    expect(request.params).toEqual({
      epicId: "epic-1",
      chatId: "chat-1",
      newParentId: null,
      threadAction: "promote",
    });
    answer(socket, request, { updated: true });
    await expect(pending).resolves.toEqual({ updated: true });
  });

  it("sends the parent thread and fills an omitted chat result as not-known", async () => {
    const rig = makeClient(hostRpcRegistry);
    const requiredHostMethodVersion = {
      method: "epic.previewChatRoleChange",
      version: { major: 1, minor: 0 },
    } as const;
    const { socket, pending } = await sendOnFreshSocket({
      ...rig,
      method: "epic.changeChatRole",
      params: {
        kind: "change",
        epicId: "epic-1",
        chatIds: ["chat-1", "chat-2"],
        place: {
          kind: "thread",
          botChatId: "bot-1",
          parentChatId: "thread-1",
        },
        requestId: "123e4567-e89b-42d3-a456-426614174000",
        mark: "mark-1",
      },
      requiredHostMethodVersion,
      openAck: ack({
        "epic.previewChatRoleChange": { major: 1, minor: 0 },
        "epic.changeChatRole": { major: 1, minor: 0 },
      }),
    });
    const request = await socket.nextRequest();
    expect(request.method).toBe("epic.changeChatRole");
    expect(request.params).toEqual({
      kind: "change",
      epicId: "epic-1",
      chatIds: ["chat-1", "chat-2"],
      place: {
        kind: "thread",
        botChatId: "bot-1",
        parentChatId: "thread-1",
      },
      requestId: "123e4567-e89b-42d3-a456-426614174000",
      mark: "mark-1",
    });
    const partial = {
      stopped: null,
      results: [{ chatId: "chat-1", status: "changed" }],
      undo: null,
    };
    answer(socket, request, partial);
    const response = await pending;
    expect(response).toEqual(partial);
    expect(
      roleChangeResultsFor(["chat-1", "chat-2"], response, "change"),
    ).toEqual([
      { chatId: "chat-1", status: "changed" },
      { chatId: "chat-2", status: "not-known" },
    ]);
  });
});

describe("chat listing during migration support", () => {
  it("refuses an older computer and sends the request to one that states the method", async () => {
    const rig = makeClient(hostRpcRegistry);
    const oldComputer = await sendOnFreshSocket({
      ...rig,
      method: "epic.listChatsDuringMigration",
      params: { epicId: "epic-1" },
      requiredHostMethodVersion: null,
      openAck: ack({ "epic.retryChatMigration": { major: 1, minor: 0 } }),
    });
    await expect(oldComputer.pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED",
    );
    expect(oldComputer.socket.sent).toHaveLength(0);

    const currentComputer = await sendOnFreshSocket({
      ...rig,
      method: "epic.listChatsDuringMigration",
      params: { epicId: "epic-1" },
      requiredHostMethodVersion: null,
      openAck: ack({
        "epic.listChatsDuringMigration": { major: 1, minor: 0 },
      }),
    });
    const request = await currentComputer.socket.nextRequest();
    expect(request.method).toBe("epic.listChatsDuringMigration");
    expect(request.params).toEqual({ epicId: "epic-1" });
    const result = {
      kind: "chats",
      epicId: "epic-1",
      ownerUserId: "user-1",
      chats: [],
    };
    answer(currentComputer.socket, request, result);
    await expect(currentComputer.pending).resolves.toEqual(result);
  });
});

describe("chat choices partial support", () => {
  it("refuses an older computer and preserves a save and answer on one that states the method", async () => {
    const rig = makeClient(hostRpcRegistry);
    const params: RequestOfMethod<typeof hostRpcRegistry, "epic.chatChoices"> =
      {
        kind: "save",
        epicId: "epic-1",
        life: "life-1",
        requestId: "123e4567-e89b-42d3-a456-426614174000",
        place: { kind: "bot" },
        chats: [{ chatId: "chat-1", seen: 0, threadsTold: true }],
      };
    const oldComputer = await sendOnFreshSocket({
      ...rig,
      method: "epic.chatChoices",
      params,
      requiredHostMethodVersion: null,
      openAck: ack({ "epic.retryChatMigration": { major: 1, minor: 0 } }),
    });
    await expect(oldComputer.pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED",
    );
    expect(oldComputer.socket.sent).toHaveLength(0);

    const currentComputer = await sendOnFreshSocket({
      ...rig,
      method: "epic.chatChoices",
      params,
      requiredHostMethodVersion: null,
      openAck: ack({ "epic.chatChoices": { major: 1, minor: 0 } }),
    });
    const request = await currentComputer.socket.nextRequest();
    expect(request.method).toBe("epic.chatChoices");
    expect(request.params).toEqual(params);
    const result = {
      kind: "choices",
      life: "life-1",
      number: 1,
      open: true,
      places: ["bot", "agent", "thread"],
      results: [{ chatId: "chat-1", status: "saved", number: 1 }],
      choices: [
        {
          chatId: "chat-1",
          number: 1,
          status: "waiting",
          place: { kind: "bot" },
          threadsTold: true,
        },
      ],
      undo: [],
    };
    answer(currentComputer.socket, request, result);
    await expect(currentComputer.pending).resolves.toEqual(result);
  });
});
