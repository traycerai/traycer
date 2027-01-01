import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { hostOwnerAtPress, type HostOwnerRead } from "@/lib/host/host-owner";
import { heldBackForNewOwner } from "@/lib/host/host-owner-notice";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { FloorEnforcingMessenger } from "@/hooks/config/__tests__/floor-enforcing-messenger";
import { useEpicSendChatDraft } from "@/hooks/epic/use-epic-chat-mutations";
import { OlderComputerError } from "@/lib/bots-in-tasks/older-computer";
import {
  BASE_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { chatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import type { SendableMessage } from "@/lib/composer/message-files";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    message: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  }),
}));

/**
 * The first Send of a draft goes out only on a connection whose handshake
 * read `epic.createChat@1.8`, from the account and computer that started the
 * draft, and never to a computer that runs an older Traycer. Menus keep
 * offering thread creation from 1.6; the dispatch needs 1.8.
 */

const HOST_ID = mockLocalHostEntry.hostId;
const USER_ID = "user-1";

type SendableChatCreate = CreateChatRequestV18 & {
  readonly initialMessage: SendableMessage;
  readonly hostOwner?: HostOwnerRead | null;
};

const REQUEST: SendableChatCreate = {
  hostId: HOST_ID,
  epicId: "epic-1",
  chatId: "thread-1",
  parentId: "bot-1",
  title: "",
  thread: { botChatId: "bot-1", anchorMessageId: null, anchorAt: null },
  initialMessage: {
    messageId: "message-1",
    clientActionId: "action-1",
    sender: { type: "user", userId: USER_ID },
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    content: sendable({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
      ],
    }),
  },
  overrideMask: {
    harnessId: false,
    model: false,
    permissionMode: false,
    reasoningEffort: false,
    serviceTier: false,
    agentMode: false,
    profileId: false,
    ultracode: false,
  },
};

function fixtureAt(
  minor: number,
  response: CreateChatResponseV18 | undefined,
): {
  readonly messenger: FloorEnforcingMessenger<HostRpcRegistry>;
  readonly received: ReadonlyArray<CreateChatRequestV18>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly client: HostClient<HostRpcRegistry>;
} {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const handshake = new Map<string, SchemaVersion>([
    ["epic.createChat", { major: 1, minor }],
  ]);
  const received: CreateChatRequestV18[] = [];
  const messenger = new FloorEnforcingMessenger<HostRpcRegistry>(
    {
      registry: hostRpcRegistry,
      requestId: () => "req-send-draft",
      handlers: {
        "epic.createChat": (request: CreateChatRequestV18) => {
          received.push(request);
          return response ?? { chatId: request.chatId };
        },
      },
    },
    handshake,
  );
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: USER_ID, username: USER_ID, providerHandle: null },
      origin: "renderer",
    }),
  );
  return {
    messenger,
    received,
    client: spine.createRequester(mockLocalHostEntry),
    Wrapper: (props) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
  };
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: USER_ID, email: "a@example.com" },
      { userId: USER_ID, username: USER_ID },
      [],
    );
  vi.mocked(toast.error).mockClear();
});
afterEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useEpicSendChatDraft", () => {
  function mount(
    minor: number,
    userId: string,
    response: CreateChatResponseV18 | undefined,
  ) {
    const fixture = fixtureAt(minor, response);
    const hook = renderHook(
      () => useEpicSendChatDraft(fixture.client, userId),
      {
        wrapper: fixture.Wrapper,
      },
    );
    return { fixture, hook };
  }

  async function attempt(
    hook: {
      result: {
        current: {
          mutateAsync: (request: SendableChatCreate) => Promise<unknown>;
        };
      };
    },
    request: SendableChatCreate,
  ): Promise<unknown> {
    let failure: unknown = null;
    await act(async () => {
      failure = await hook.result.current.mutateAsync(request).then(
        () => null,
        (error: unknown) => error,
      );
    });
    return failure;
  }

  it.each([5, 6, 7])(
    "sends nothing to a connection at 1.%s, though thread menus are offered from 1.6",
    async (minor) => {
      const { fixture, hook } = mount(minor, USER_ID, undefined);

      const failure = await attempt(hook, REQUEST);

      expect(failure).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
      expect(fixture.messenger.dispatched).toEqual([]);
    },
  );

  it("sends the request as it is at 1.8", async () => {
    const { fixture, hook } = mount(8, USER_ID, undefined);

    expect(await attempt(hook, REQUEST)).toBeNull();

    expect(fixture.messenger.dispatched).toEqual(["epic.createChat"]);
    expect(fixture.received).toHaveLength(1);
    expect(fixture.received[0]).toMatchObject({
      thread: REQUEST.thread,
      overrideMask: REQUEST.overrideMask,
      initialMessage: {
        messageId: "message-1",
        clientActionId: "action-1",
        content: REQUEST.initialMessage.content,
      },
    });
  });

  it("sends a bot's request with no thread at 1.8 too", async () => {
    const { fixture, hook } = mount(8, USER_ID, undefined);
    const botSettings = {
      harnessId: "claude" as const,
      model: "claude-sonnet",
      permissionMode: "supervised" as const,
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular" as const,
      profileId: null,
      ultracode: false,
    };

    expect(
      await attempt(hook, {
        ...REQUEST,
        parentId: null,
        thread: undefined,
        overrideMask: undefined,
        workspaceMode: "inherit",
        settings: botSettings,
      }),
    ).toBeNull();

    expect(fixture.messenger.dispatched).toEqual(["epic.createChat"]);
    expect(fixture.received).toHaveLength(1);
    expect(fixture.received[0]).toMatchObject({
      parentId: null,
      workspaceMode: "inherit",
      settings: botSettings,
      initialMessage: {
        messageId: "message-1",
        clientActionId: "action-1",
        content: REQUEST.initialMessage.content,
      },
    });
    expect(fixture.received[0]?.thread).toBeUndefined();
    expect(fixture.received[0]?.overrideMask).toBeUndefined();
  });

  it.each([
    { owner: "another owner", team: { id: "team-1", name: "Team" } },
    { owner: "the same owner", team: null },
  ])(
    "holds back, as never sent, only what was pressed for an earlier owner: $owner",
    async ({ team }) => {
      onTestFinished(resetHostDirectoryRows);
      const { fixture, hook } = mount(8, USER_ID, undefined);
      installHostDirectoryRows([sandboxHostEntry(HOST_ID, null)]);
      const hostOwner = hostOwnerAtPress(HOST_ID);
      installHostDirectoryRows([sandboxHostEntry(HOST_ID, team)]);

      const failure = await attempt(hook, { ...REQUEST, hostOwner });

      expect(heldBackForNewOwner(failure, hostOwner, HOST_ID)).toBe(
        team !== null,
      );
      expect(fixture.messenger.dispatched).toEqual(
        team === null ? ["epic.createChat"] : [],
      );
    },
  );

  function draftSession(parentChatId: string | null) {
    const { epicId } = REQUEST;
    const { handle } = newEmptyEpicSessionForUser(epicId, HOST_ID, USER_ID);
    onTestFinished(() => {
      getOpenEpicRegistry().release(epicId, "discard", null);
    });
    expect(getOpenEpicRegistry().peek(epicId)?.store).toBe(handle.store);
    const state = handle.store.getState;
    function push(chatId: string) {
      const {
        docResident: _home,
        evicted: _evicted,
        ...row
      } = listedChatRecord({
        chatId,
        ownerUserId: "env_team",
        originHostId: HOST_ID,
        parentChatId,
        title: "",
        docResident: false,
      });
      state().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId,
          record: { ...row, ownerEpoch: 0, publicId: null },
        },
      ]);
    }
    return { state, push };
  }

  it.each([
    { first: "stream", thread: false },
    { first: "receipt", thread: false },
    { first: "receipt", thread: true },
  ])(
    "confirms a real row without opening the draft early ($first first, thread $thread)",
    async ({ first, thread }) => {
      const { chatId } = REQUEST;
      const request = thread
        ? REQUEST
        : {
            ...REQUEST,
            parentId: null,
            thread: undefined,
            overrideMask: undefined,
          };
      const { hook } = mount(8, USER_ID, { chatId, resolution: "created" });
      const { state, push } = draftSession(request.parentId);
      if (first === "stream") {
        push(chatId);
        expect(state().chats.byId[chatId].docResident).toBeNull();
      }
      expect(await attempt(hook, request)).toBeNull();
      expect(chatCreatedHere(chatId)).toBe(false);
      expect(state().recordStandIns.pendingChatIds).toEqual([]);
      if (first === "receipt") {
        expect(state().chats.byId[chatId]).toBeUndefined();
        push(chatId);
      }
      expect(state().chats.byId[chatId]).toMatchObject({
        userId: "env_team",
        docResident: false,
      });
    },
  );

  it.each([
    { chatId: REQUEST.chatId },
    { chatId: "redirected", resolution: "appended" as const },
    {
      chatId: REQUEST.chatId,
      refusal: {
        kind: "local-store-unavailable" as const,
        message: "Store closed",
        remedy: "Reopen it",
      },
    },
  ])("does not infer a registry home from %o", async (response) => {
    const { hook } = mount(8, USER_ID, response);
    const { state, push } = draftSession(REQUEST.parentId);
    expect(await attempt(hook, REQUEST)).toBeNull();
    expect(state().chats.allIds).toEqual([]);
    for (const id of new Set([REQUEST.chatId, response.chatId])) {
      push(id);
      expect(state().chats.byId[id].docResident).toBeNull();
    }
  });

  it("sends nothing from a connection of another account than the draft's", async () => {
    const { fixture, hook } = mount(8, "user-2", undefined);

    const failure = await attempt(hook, REQUEST);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      message: "Reconnect to the computer and account that started this draft.",
    });
    expect(fixture.messenger.dispatched).toEqual([]);
  });

  it("sends nothing to a computer other than the one the draft named", async () => {
    const { fixture, hook } = mount(8, USER_ID, undefined);

    const failure = await attempt(hook, { ...REQUEST, hostId: "another-host" });

    expect(failure).toBeInstanceOf(Error);
    expect(fixture.messenger.dispatched).toEqual([]);
  });

  describe("on a computer that runs an older Traycer", () => {
    afterEach(() => {
      resetNegotiatedManifests();
    });

    it("sends nothing, and says why before the request leaves", async () => {
      recordNegotiatedHostManifest(
        HOST_ID,
        manifestOf(BASE_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor: 8 },
        }),
      );
      const { fixture, hook } = mount(8, USER_ID, undefined);

      const failure = await attempt(hook, REQUEST);

      expect(failure).toBeInstanceOf(OlderComputerError);
      expect(fixture.messenger.dispatched).toEqual([]);
    });
  });
});
