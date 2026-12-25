/**
 * A new-conversation create the host refuses with TASK_UPDATING (the task's
 * chat file is held at its old format) stays pending, and is sent again once,
 * unchanged, when the status stream says the file is ready. Every way the wait
 * ends without sending clears the draft's pause so the caller's normal failure
 * applies. The wait is `sendWhenChatFileReady` over the real status client on
 * a fake socket, and the pause is the real handoff store.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import { toast } from "sonner";
import { sendWhenChatFileReady } from "@/lib/chats/held-file-create";
import { toastFromHostError } from "@/lib/host-error-toast";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { HostRpcError as HostRpcErrorClass } from "@traycer-clients/shared/host-transport/host-messenger";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
  },
}));

const OWNER_ID = "viewer-held-file-create";
const TASK_ID = "task-held-file-create";
const HOST_ID = "host-held-file-create";
const CHAT_ID = "chat-held-create";
const MESSAGE_ID = "message-held-create";
const ACTION_ID = "action-held-create";
const SETTINGS = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
} as const;
const CONTENT = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
} satisfies JsonContent;

function snapshot(
  generation: string | undefined,
  overrides: {
    readonly permissionRole: "owner" | null;
    readonly dirty: boolean | null;
    readonly deletion: { readonly state: "none" | "unknown" };
  },
) {
  return {
    kind: "snapshot",
    authorityEpoch: "epoch",
    securityEpoch: 0,
    cloudSyncStatus: "connected",
    durability: "cloud",
    artifactSync: { rooms: "current", waitingNewArtifacts: 0 },
    migration: null,
    hasBinaryPayload: false,
    ...(generation === undefined
      ? {}
      : { chatMigrationGeneration: generation }),
    ...overrides,
  } as const;
}

/** An opened task: a role, a clean document and a generation. */
const openedSnapshot = (generation: string | undefined) =>
  snapshot(generation, {
    permissionRole: "owner",
    dirty: false,
    deletion: { state: "none" },
  });

function result(
  generation: string,
  seq: number,
  chatCreateReadiness: "ready" | "file-converting",
) {
  return {
    kind: "chatMigrationResult",
    authorityEpoch: "epoch",
    generation,
    seq,
    runId: 1,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    chatCreateReadiness,
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    hasBinaryPayload: false,
  } as const;
}

function nextEventLoopTurn(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

type CreateSettlement =
  | { readonly settled: "sent"; readonly value: string }
  | { readonly settled: "failed"; readonly error: unknown };

interface HeldCreate {
  readonly session: FakeStreamSession;
  readonly send: Mock<() => Promise<string>>;
  readonly outcome: Promise<CreateSettlement>;
  readonly abort: AbortController;
  /** The draft's handoff pause: `file-converting`, or none. */
  readonly unsent: () => true | "file-converting" | undefined;
  readonly refused: () => HostRpcError;
  readonly switchHost: () => void;
  readonly signInAsSomeoneElse: () => void;
}

beforeEach(() => {
  localStorage.clear();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: OWNER_ID, userName: OWNER_ID, email: `${OWNER_ID}@test.dev` },
      { userId: OWNER_ID, username: OWNER_ID },
      [],
    );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast.error).mockClear();
  getEpicSessionController().__resetForTests();
  useInitialChatHandoffStore.getState().resetForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  localStorage.clear();
});

/**
 * One create refused `refusals` times with TASK_UPDATING, under a registered
 * handoff, waiting on the status stream the test drives. Its settlement is
 * `outcome`; `send` counts the sends.
 */
async function pendingCreate(
  refusals: number,
  minor: number,
): Promise<HeldCreate> {
  showAsSent();
  return createWaiting(refusals, minor);
}

const scope = { hostId: HOST_ID, userId: OWNER_ID, epicId: TASK_ID };

/** Shows the message as sent, as its box does. */
function showAsSent(): void {
  useInitialChatHandoffStore.getState().register({
    ...scope,
    chatId: CHAT_ID,
    content: CONTENT,
    settings: SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: MESSAGE_ID,
    clientActionId: ACTION_ID,
    createdAt: Date.now(),
  });
}

async function createWaiting(
  refusals: number,
  minor: number,
): Promise<HeldCreate> {
  const request: Pick<
    CreateChatRequestV18,
    "hostId" | "epicId" | "chatId" | "initialMessage"
  > = {
    hostId: HOST_ID,
    epicId: TASK_ID,
    chatId: CHAT_ID,
    initialMessage: {
      messageId: MESSAGE_ID,
      clientActionId: ACTION_ID,
      content: CONTENT,
      sender: { type: "user", userId: OWNER_ID },
      settings: SETTINGS,
      accountContext: { type: "PERSONAL" },
      attachmentsByHash: true,
      sentFromHostId: null,
    },
  };
  let activeHostId = HOST_ID;
  const sent: CreateChatRequestV18["chatId"][] = [];
  const refused = () =>
    new HostRpcErrorClass({
      code: "TASK_UPDATING",
      message: "The host refused this create. Nothing was changed.",
      requestId: "held-create",
      method: "epic.createChat",
      fatalDetails: null,
    });
  const send = vi.fn((): Promise<string> => {
    sent.push(request.chatId);
    return sent.length <= refusals
      ? Promise.reject(refused())
      : Promise.resolve("created");
  });

  const socket = new FakeStreamClient(true);
  const subscribed = Promise.withResolvers<FakeStreamSession>();
  const subscribe = socket.subscribe.bind(socket);
  vi.spyOn(socket, "subscribe").mockImplementation((method, params) => {
    const session = subscribe(method, params);
    subscribed.resolve(session);
    return session;
  });
  vi.spyOn(getEpicSessionController(), "openStatusTransport").mockReturnValue({
    wsStreamClient: socket,
    close: () => undefined,
    closeWithReason: () => undefined,
  });

  const abort = new AbortController();
  const outcome = sendWhenChatFileReady(
    {
      getActiveHostId: () => activeHostId,
      getRequestContextUserId: () => OWNER_ID,
    },
    request,
    send,
    abort.signal,
  ).then(
    (value): CreateSettlement => ({ settled: "sent", value }),
    (error: unknown): CreateSettlement => ({ settled: "failed", error }),
  );
  const session = await subscribed.promise;
  session.negotiatedSchemaVersion = { major: 1, minor };
  const unsent = () =>
    selectInitialChatHandoff(useInitialChatHandoffStore.getState(), scope)
      ?.unsent;
  return {
    session,
    send,
    outcome,
    abort,
    unsent,
    refused,
    switchHost: () => {
      activeHostId = "another-host";
    },
    signInAsSomeoneElse: () =>
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "someone-else", userName: "x", email: "x@test.dev" },
          { userId: "someone-else", username: "x" },
          [],
        ),
  };
}

describe("a create refused while the task's chat file converts", () => {
  it("stays pending as file-converting, then goes out again once, unchanged, on the ready result", async () => {
    const held = await pendingCreate(1, 3);
    expect(held.unsent()).toBe("file-converting");

    held.session.emit(openedSnapshot("g1"), null);
    held.session.emit(result("g1", 1, "file-converting"), null);
    await nextEventLoopTurn();
    expect(held.send).toHaveBeenCalledTimes(1);
    held.session.emit(result("g1", 2, "ready"), null);
    held.session.emit(result("g1", 3, "ready"), null);

    expect(await held.outcome).toEqual({ settled: "sent", value: "created" });
    expect(held.send).toHaveBeenCalledTimes(2);
    expect(held.unsent()).toBeUndefined();
  });

  it("pauses a message that is shown as sent only after its request has left", async () => {
    const waiting = createWaiting(1, 3);
    showAsSent();
    const held = await waiting;

    expect(held.unsent()).toBe("file-converting");
    held.session.emit(openedSnapshot("g1"), null);
    held.session.emit(result("g1", 1, "ready"), null);
    expect(await held.outcome).toEqual({ settled: "sent", value: "created" });
    expect(held.unsent()).toBeUndefined();
  });

  it("keeps waiting across the snapshot a host sends before the task opens, and sends on the restated one", async () => {
    const held = await pendingCreate(1, 3);

    held.session.emit(
      snapshot(undefined, {
        permissionRole: null,
        dirty: null,
        deletion: { state: "unknown" },
      }),
      null,
    );
    await nextEventLoopTurn();
    expect(held.unsent()).toBe("file-converting");
    expect(held.send).toHaveBeenCalledTimes(1);

    held.session.emit(openedSnapshot("g1"), null);
    held.session.emit(result("g1", 1, "ready"), null);

    expect(await held.outcome).toEqual({ settled: "sent", value: "created" });
    expect(held.send).toHaveBeenCalledTimes(2);
  });

  it("fails an opened snapshot that carries no generation, and unpauses the draft", async () => {
    const held = await pendingCreate(1, 3);

    held.session.emit(openedSnapshot(undefined), null);

    expect(await held.outcome).toMatchObject({ settled: "failed" });
    expect(held.send).toHaveBeenCalledTimes(1);
    expect(held.unsent()).toBeUndefined();
  });

  it("fails a status lane negotiated below 1.3 on its first snapshot, and unpauses the draft", async () => {
    const held = await pendingCreate(1, 2);

    held.session.emit(openedSnapshot("g1"), null);
    held.session.emit(result("g1", 1, "ready"), null);

    expect(await held.outcome).toMatchObject({ settled: "failed" });
    expect(held.send).toHaveBeenCalledTimes(1);
    expect(held.unsent()).toBeUndefined();
  });

  it("reaches the caller with the host's refusal when a second TASK_UPDATING follows the resend, and sends no third time", async () => {
    const held = await pendingCreate(2, 3);

    held.session.emit(openedSnapshot("g1"), null);
    held.session.emit(result("g1", 1, "ready"), null);

    const outcome = await held.outcome;
    expect(outcome).toMatchObject({ settled: "failed" });
    expect(held.send).toHaveBeenCalledTimes(2);
    // What the person is shown for it is the app's own words, never the host's.
    if (outcome.settled !== "failed") throw new Error("expected a failure");
    toastFromHostError(held.refused(), "Couldn't create the chat.");
    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
      TASK_UPDATING_MESSAGE,
    ]);
  });

  it("ignores stale-generation ready frames while reconnecting, keeps the pause intact, and sends once on reconnect", async () => {
    const held = await pendingCreate(1, 3);

    held.session.emit(openedSnapshot("g1"), null);
    held.session.emit(result("g1", 1, "file-converting"), null);
    await nextEventLoopTurn();
    expect(held.unsent()).toBe("file-converting");
    expect(held.send).toHaveBeenCalledTimes(1);

    held.session.emitStatus("reconnecting");
    held.session.emit(result("g1", 2, "ready"), null);
    await nextEventLoopTurn();
    expect(held.send).toHaveBeenCalledTimes(1);
    expect(held.unsent()).toBe("file-converting");

    held.session.emitStatus("open");
    held.session.emit(openedSnapshot("g2"), null);
    held.session.emit(result("g2", 1, "ready"), null);
    held.session.emit(result("g2", 2, "ready"), null);

    expect(await held.outcome).toEqual({ settled: "sent", value: "created" });
    expect(held.send).toHaveBeenCalledTimes(2);
    expect(held.unsent()).toBeUndefined();
  });
});

describe("a wait for the chat file that ends without sending", () => {
  const ENDS = [
    [
      "the viewer changes",
      (held: HeldCreate) => {
        held.signInAsSomeoneElse();
      },
    ],
    [
      "the active host changes",
      (held: HeldCreate) => {
        held.switchHost();
        held.session.emit(openedSnapshot("g1"), null);
        held.session.emit(result("g1", 1, "ready"), null);
      },
    ],
    [
      "the request is aborted",
      (held: HeldCreate) => {
        held.abort.abort();
      },
    ],
    [
      "the stream closes",
      (held: HeldCreate) => {
        held.session.emitStatus("closed");
      },
    ],
    [
      "the role is revoked",
      (held: HeldCreate) => {
        held.session.emit(openedSnapshot("g1"), null);
        held.session.emit(
          {
            kind: "permissionChanged",
            authorityEpoch: "epoch",
            securityEpoch: 1,
            permissionRole: null,
            hasBinaryPayload: false,
          },
          null,
        );
      },
    ],
    [
      "the task is deleted",
      (held: HeldCreate) => {
        held.session.emit(openedSnapshot("g1"), null);
        held.session.emit(
          {
            kind: "epicDeleted",
            authorityEpoch: "epoch",
            attribution: {
              deletedByDisplayName: null,
              deletedByTraycerUserId: null,
            },
            hasBinaryPayload: false,
          },
          null,
        );
      },
    ],
  ] as const;

  it.each(ENDS)(
    "ends in the caller's failure when %s: the pause is cleared and nothing is sent again",
    async (_name, end) => {
      const held = await pendingCreate(1, 3);
      expect(held.unsent()).toBe("file-converting");

      end(held);

      expect(await held.outcome).toMatchObject({ settled: "failed" });
      expect(held.send).toHaveBeenCalledTimes(1);
      expect(held.unsent()).toBeUndefined();
    },
  );
});
