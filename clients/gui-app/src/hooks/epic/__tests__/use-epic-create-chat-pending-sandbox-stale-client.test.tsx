import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ClientFrame } from "@traycer/protocol/framework/ws-protocol";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRequestAbortedError,
  mayHaveReachedHost,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useEpicCreateChatForHostClient,
  useEpicCreateChatForPendingSandbox,
  type CreateChatMutationInput,
  type PendingChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";
import {
  acceptedCreateOpenAck,
  createQueuedEpicRequesterForIdentity,
  writeOpen,
  type CreateMutationSocket,
  type QueuedEpicRequester,
} from "@/hooks/epic/__tests__/queued-epic-create-fixture";
import { clearEpicCreateSeedPending } from "@/lib/worktree/pending-epic-create-seeds";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    message: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  }),
}));

const { putDraftBlobs } = vi.hoisted(() => ({
  putDraftBlobs: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));
vi.mock("@/lib/drafts/draft-blob-transport", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/drafts/draft-blob-transport")
  >()),
  currentDraftBlobOwnerId: () => "user-1",
  invalidateDraftBlobConfirmations: vi.fn(),
  putDraftBlobs,
}));
vi.mock("@/lib/chats/pending-chat-creations", () => ({
  beginPendingChatCreation: vi.fn(),
  clearPendingChatCreation: vi.fn(),
}));

const OWNER = "user-1";
const HOST_ID = "host-original";
const EPIC_ID = "epic-stale-client";
const CHAT_ID = "chat-stale-client";
const MISSING_BYTES = {
  chatId: CHAT_ID,
  refusal: {
    kind: "missing-attachment-bytes" as const,
    message: "The host could not find the image bytes.",
    remedy: "Retry the upload.",
  },
};

type Executing = HostClient<HostRpcRegistry> | null;
type Outcome =
  | { readonly kind: "resolved"; readonly value: unknown }
  | { readonly kind: "rejected"; readonly error: unknown };

afterEach(() => {
  putDraftBlobs.mockReset();
  putDraftBlobs.mockImplementation(() => Promise.resolve());
  clearEpicCreateSeedPending(EPIC_ID, CHAT_ID);
});

function hashOnlyDoc(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "img-1",
          fileName: "image.png",
          mimeType: "image/png",
          size: 10,
          hash: "a".repeat(64),
          b64content: null,
          byHashEligible: true,
        },
      },
    ],
  };
}

function createRequest(): CreateChatMutationInput {
  const settings = {
    ultracode: false,
    harnessId: "codex",
    model: "gpt-6.1-sol",
    permissionMode: "supervised",
    reasoningEffort: "high",
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  } as const;
  return {
    epicId: EPIC_ID,
    hostId: HOST_ID,
    parentId: null,
    title: "",
    chatId: CHAT_ID,
    settings,
    initialMessage: {
      messageId: "message-stale-client",
      clientActionId: "action-stale-client",
      content: sendable(hashOnlyDoc()),
      sender: { type: "user", userId: OWNER },
      settings,
      accountContext: { type: "PERSONAL" },
      attachmentsByHash: true,
      sentFromHostId: null,
    },
  };
}

function queue(): QueuedEpicRequester {
  return createQueuedEpicRequesterForIdentity({
    hostId: HOST_ID,
    userId: OWNER,
    retryPolicy: null,
  });
}

/** One mounted create hook over synthetic requesters, owning its teardown. */
function mount<Variables>(
  original: QueuedEpicRequester,
  others: readonly QueuedEpicRequester[],
  useCreate: (client: HostClient<HostRpcRegistry>) => {
    readonly mutateAsync: (variables: Variables) => Promise<unknown>;
  },
) {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: OWNER, userName: OWNER, email: `${OWNER}@example.com` },
      { userId: OWNER, username: OWNER },
      [],
    );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // The caller's live client: whichever one it last rendered the hook with.
  const live = { client: original.requester };
  const rendered = renderHook(
    ({ client }: { readonly client: HostClient<HostRpcRegistry> }) => {
      live.client = client;
      return useCreate(client);
    },
    {
      initialProps: { client: original.requester },
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  const pending: Promise<unknown>[] = [];
  onTestFinished(async () => {
    rendered.unmount();
    for (const item of [original, ...others]) {
      item.requester.dispose();
      for (const socket of item.sockets()) socket.drop();
    }
    await Promise.allSettled(pending);
    queryClient.clear();
    useAuthStore.getState().setSignedOut();
  });
  return {
    rendered,
    live: (): HostClient<HostRpcRegistry> => live.client,
    send: (variables: Variables): Promise<Outcome> => {
      const outcome = rendered.result.current.mutateAsync(variables).then(
        (value): Outcome => ({ kind: "resolved", value }),
        (error: unknown): Outcome => ({ kind: "rejected", error }),
      );
      pending.push(outcome);
      return outcome;
    },
  };
}

function mountPending(
  original: QueuedEpicRequester,
  others: readonly QueuedEpicRequester[],
) {
  return mount<PendingChatMutationInput>(original, others, (client) =>
    useEpicCreateChatForPendingSandbox(client, OWNER),
  );
}

/** The marked caller's check: the captured client executes, is still live, and its scope holds. */
function markedInput(input: {
  readonly captured: HostClient<HostRpcRegistry>;
  readonly live: () => HostClient<HostRpcRegistry>;
  readonly scopeCurrent: () => boolean;
  readonly checked: Executing[];
}): PendingChatMutationInput {
  return {
    request: createRequest(),
    onLeft: null,
    issueCurrent: (executing) => {
      input.checked.push(executing);
      return (
        executing === input.captured &&
        input.live() === input.captured &&
        input.scopeCurrent()
      );
    },
  };
}

function createChatFrames(
  ...queues: readonly QueuedEpicRequester[]
): ClientFrame[] {
  return queues.flatMap((item) =>
    item
      .sockets()
      .flatMap(({ sentFrames }) =>
        sentFrames.filter(
          (frame) =>
            frame.kind === "request" && frame.method === "epic.createChat",
        ),
      ),
  );
}

function createChatTransportRequests(
  ...queues: readonly QueuedEpicRequester[]
): readonly unknown[] {
  return queues.flatMap((item) =>
    item
      .requestCompletions()
      .filter(({ method }) => method === "epic.createChat"),
  );
}

interface HeldSession {
  readonly socket: CreateMutationSocket;
  /** Every frame this socket wrote, as the bytes it wrote them. */
  readonly wire: readonly string[];
}

/** Dial and OPEN, with the request frame still queued behind the ack. */
async function dialAndHoldFirstFrame(
  item: QueuedEpicRequester,
  outcome: Promise<Outcome>,
): Promise<HeldSession> {
  const first = await Promise.race([
    item.nextSocket().then((socket) => ({ socket })),
    outcome.then((settled) => ({ settled })),
  ]);
  if ("settled" in first) throw new Error("the send settled before dialing");
  const { socket } = first;
  const wire: string[] = [];
  const write = socket.send.bind(socket);
  socket.send = (data: string): void => {
    wire.push(data);
    write(data);
  };
  await writeOpen(socket);
  return { socket, wire };
}

function releaseFirstFrame(socket: CreateMutationSocket): Promise<ClientFrame> {
  const written = socket.nextSend();
  socket.fireMessage(acceptedCreateOpenAck());
  return written;
}

function respond(
  socket: CreateMutationSocket,
  frame: ClientFrame,
  result: unknown,
): void {
  if (frame.kind !== "request") throw new Error("expected a request frame");
  socket.fireMessage({
    kind: "response",
    requestId: frame.requestId,
    method: frame.method,
    schemaVersion: frame.schemaVersion,
    result,
    error: null,
  });
}

function wireParams(frame: ClientFrame): unknown {
  if (frame.kind !== "request") throw new Error("expected a request frame");
  return frame.params;
}

function expectTypedNotSent(settled: Outcome): void {
  if (settled.kind !== "rejected") throw new Error("the stale send resolved");
  expect(settled.error).toBeInstanceOf(HostRequestAbortedError);
  expect(mayHaveReachedHost(settled.error)).toBe(false);
}

/** One create through to its answer; the request frame's bytes. */
async function requestBytesOf<Variables>(
  send: (variables: Variables) => Promise<Outcome>,
  item: QueuedEpicRequester,
  variables: Variables,
): Promise<string> {
  const outcome = send(variables);
  const { socket, wire } = await dialAndHoldFirstFrame(item, outcome);
  const frame = await releaseFirstFrame(socket);
  respond(socket, frame, { chatId: CHAT_ID });
  expect((await outcome).kind).toBe("resolved");
  const bytes = wire.filter(
    (data) => (JSON.parse(data) as ClientFrame).kind === "request",
  );
  expect(bytes).toHaveLength(1);
  return bytes[0] ?? "";
}

describe("useEpicCreateChatForHostClient viewer fence over the real transport", () => {
  it("keeps viewer and modal draft metadata local when creating over the wire", async () => {
    const original = queue();
    const { send } = mount<CreateChatMutationInput>(original, [], (client) =>
      useEpicCreateChatForHostClient(client),
    );
    const request = { ...createRequest(), initialMessage: null };
    const variables: CreateChatMutationInput = {
      ...request,
      expectedViewerUserId: OWNER,
      modalDraft: { draftId: "draft-1", revision: 3, userId: OWNER },
    };

    const outcome = send(variables);
    const { socket } = await dialAndHoldFirstFrame(original, outcome);
    const frame = await releaseFirstFrame(socket);
    respond(socket, frame, { chatId: CHAT_ID });

    expect((await outcome).kind).toBe("resolved");
    expect(wireParams(frame)).toEqual(request);
    expect(variables).toMatchObject({
      expectedViewerUserId: OWNER,
      modalDraft: { draftId: "draft-1", revision: 3, userId: OWNER },
    });
  });

  it("does not write a queued create when its original viewer's RPC credential changes", async () => {
    const cancellation = Promise.withResolvers<void>();
    let holdCancellation = false;
    const original = createQueuedEpicRequesterForIdentity({
      hostId: HOST_ID,
      userId: OWNER,
      retryPolicy: null,
      cancelHostScope: () =>
        holdCancellation ? cancellation.promise : Promise.resolve(),
    });
    const { send } = mount<CreateChatMutationInput>(original, [], (client) =>
      useEpicCreateChatForHostClient(client),
    );
    try {
      const outcome = send({
        ...createRequest(),
        initialMessage: null,
        expectedViewerUserId: OWNER,
      });
      const { socket } = await dialAndHoldFirstFrame(original, outcome);
      expect(createChatFrames(original)).toEqual([]);

      holdCancellation = true;
      original.switchUser("other-user");
      expect(original.requester.getRequestContextUserId()).toBe("other-user");
      expect(socket.closeCalls).toEqual([]);
      socket.fireMessage(acceptedCreateOpenAck());

      expectTypedNotSent(await outcome);
      expect(socket.closeCalls).toEqual([]);
      expect(createChatFrames(original)).toEqual([]);
    } finally {
      cancellation.resolve();
    }
  });
});

describe("useEpicCreateChatForPendingSandbox issue fence over the real transport", () => {
  it("sends a legacy null input as the same bytes as the unfenced create", async () => {
    const reference = queue();
    const legacy = queue();
    const referenceHook = mount<CreateChatMutationInput>(
      reference,
      [],
      (client) => useEpicCreateChatForHostClient(client),
    );
    const pendingHook = mountPending(legacy, []);

    const expected = await requestBytesOf(
      referenceHook.send,
      reference,
      createRequest(),
    );
    const actual = await requestBytesOf(pendingHook.send, legacy, {
      request: createRequest(),
      issueCurrent: null,
      onLeft: null,
    });

    expect(actual).toBe(expected);
  });

  it("sends only the request on the captured client while its scope holds", async () => {
    const original = queue();
    const { live, send } = mountPending(original, []);
    const checked: Executing[] = [];
    const input = markedInput({
      captured: original.requester,
      live,
      scopeCurrent: () => true,
      checked,
    });

    const outcome = send(input);
    const { socket } = await dialAndHoldFirstFrame(original, outcome);
    const frame = await releaseFirstFrame(socket);
    respond(socket, frame, { chatId: CHAT_ID });

    expect((await outcome).kind).toBe("resolved");
    expect(wireParams(frame)).toEqual(input.request);
    expect(createChatFrames(original)).toEqual([frame]);
    expect(checked.length).toBeGreaterThan(0);
    expect(checked.every((client) => client === original.requester)).toBe(true);
  });

  it("sends nothing when the scope changes before the queued first frame", async () => {
    const original = queue();
    const { live, send } = mountPending(original, []);
    let scopeCurrent = true;
    const outcome = send(
      markedInput({
        captured: original.requester,
        live,
        scopeCurrent: () => scopeCurrent,
        checked: [],
      }),
    );
    const { socket } = await dialAndHoldFirstFrame(original, outcome);
    expect(createChatFrames(original)).toEqual([]);

    scopeCurrent = false;
    socket.fireMessage(acceptedCreateOpenAck());

    expectTypedNotSent(await outcome);
    expect(createChatFrames(original)).toEqual([]);
  });

  it("sends nothing on a same-host replacement client", async () => {
    const original = queue();
    const replacement = queue();
    const { rendered, live, send } = mountPending(original, [replacement]);
    expect(replacement.requester).not.toBe(original.requester);
    expect(replacement.requester.getActiveHostId()).toBe(
      original.requester.getActiveHostId(),
    );
    const checked: Executing[] = [];
    rendered.rerender({ client: replacement.requester });

    const settled = await send(
      markedInput({
        captured: original.requester,
        live,
        scopeCurrent: () => true,
        checked,
      }),
    );

    expectTypedNotSent(settled);
    expect(checked).toContain(replacement.requester);
    expect(createChatTransportRequests(original, replacement)).toEqual([]);
    expect(createChatFrames(original, replacement)).toEqual([]);
  });

  it.for(["scope-changed", "same-host-replacement", "same-client"] as const)(
    "decides the attachment redispatch at its own dispatch: %s",
    async (kind) => {
      const original = queue();
      const replacement = queue();
      const { rendered, live, send } = mountPending(original, [replacement]);
      let scopeCurrent = true;
      const upload = Promise.withResolvers<void>();
      const uploadStarted = Promise.withResolvers<void>();
      putDraftBlobs.mockImplementationOnce(() => {
        uploadStarted.resolve();
        return upload.promise;
      });
      const checked: Executing[] = [];
      const input = markedInput({
        captured: original.requester,
        live,
        scopeCurrent: () => scopeCurrent,
        checked,
      });

      const outcome = send(input);
      // A failed assertion must not leave the upload holding teardown's drain.
      try {
        const { socket } = await dialAndHoldFirstFrame(original, outcome);
        const first = await releaseFirstFrame(socket);
        respond(socket, first, MISSING_BYTES);
        await Promise.race([
          uploadStarted.promise,
          outcome.then((settled) => {
            throw new Error(`settled before the re-upload: ${settled.kind}`);
          }),
        ]);
        expect(putDraftBlobs).toHaveBeenCalledTimes(1);
        expect(createChatFrames(original)).toEqual([first]);

        if (kind !== "same-client") {
          if (kind === "scope-changed") scopeCurrent = false;
          else rendered.rerender({ client: replacement.requester });
          upload.resolve();
          expectTypedNotSent(await outcome);
          expect(createChatFrames(original, replacement)).toEqual([first]);
          if (kind === "same-host-replacement") {
            expect(createChatTransportRequests(replacement)).toEqual([]);
            // The redispatch still executes on the captured client, so only the
            // live-client half of the check can have stopped it.
            expect(checked.at(-1)).toBe(original.requester);
          }
          return;
        }
        const redispatched = socket.nextSend();
        upload.resolve();
        const second = await redispatched;
        respond(socket, second, { chatId: CHAT_ID });

        expect((await outcome).kind).toBe("resolved");
        expect(wireParams(first)).toEqual(input.request);
        expect(wireParams(second)).toEqual(input.request);
        expect(createChatFrames(original)).toEqual([first, second]);
      } finally {
        upload.resolve();
      }
    },
  );

  it("uploads nothing when the scope changes before the attachment re-upload", async () => {
    const original = queue();
    const { live, send } = mountPending(original, []);
    let scopeCurrent = true;
    const outcome = send(
      markedInput({
        captured: original.requester,
        live,
        scopeCurrent: () => scopeCurrent,
        checked: [],
      }),
    );
    const { socket } = await dialAndHoldFirstFrame(original, outcome);
    const first = await releaseFirstFrame(socket);

    scopeCurrent = false;
    respond(socket, first, MISSING_BYTES);

    expectTypedNotSent(await outcome);
    expect(putDraftBlobs).not.toHaveBeenCalled();
    expect(createChatFrames(original)).toEqual([first]);
  });
});
