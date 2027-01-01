import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { RecordListStamp } from "@traycer/protocol/host/epic/record-list-revision";
import {
  useChatGoneFact,
  useChatLookupSender,
  useRequestedChat,
  type RequestedChat,
} from "@/hooks/chats/use-chat-lookups";
import {
  allAbsent,
  LOOKUP_EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  lookupFailure,
  lookupRequestContext,
  lookupRow,
  negotiateChatList,
  openLookupSession,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  attachChatLookupSender,
  ensureChatsHeld,
  noteChatListAnswered,
} from "@/lib/chats/ensure-chats-held";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const mounted = vi.hoisted(
  (): {
    session: OpenedStoreForTest | null;
    computer: LookupComputer | null;
  } => ({ session: null, computer: null }),
);

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => mounted.session,
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mounted.computer?.client ?? null,
}));

const STAMP: RecordListStamp = {
  epoch: "epoch-1",
  revision: 3,
  touchRevision: 0,
};

let session: OpenedStoreForTest;
let computer: LookupComputer;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(17);
  session = openLookupSession();
  computer = lookupComputer(LOOKUP_VIEWER);
  mounted.session = session;
  mounted.computer = computer;
});

afterEach(() => {
  cleanup();
  session.dispose();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

async function advance(milliseconds: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

/** A read that stays out until the case answers it. */
function holdAnswers(): (reply: LookupReply) => Promise<void> {
  let release: (reply: LookupReply) => void = () => undefined;
  computer.answer = () =>
    new Promise<LookupReply>((resolve) => {
      release = resolve;
    });
  return async (reply) => {
    release(reply);
    await advance(0);
  };
}

function request(overrides: Partial<RequestedChat>): RequestedChat {
  return {
    key: "request-1",
    chatId: "chat-1",
    hostId: LOOKUP_HOST_ID,
    optional: true,
    ...overrides,
  };
}

describe("useRequestedChat", () => {
  let detach: () => void;

  beforeEach(() => {
    detach = attachChatLookupSender(session, {
      client: computer.client,
      viewerUserId: LOOKUP_VIEWER,
    });
    session.store.getState().markChatRecordListAuthoritative();
  });

  afterEach(() => {
    detach();
  });

  function renderRequest(initial: RequestedChat | null) {
    return renderHook(
      (props: { readonly request: RequestedChat | null }) =>
        useRequestedChat(session, props.request).waiting,
      { initialProps: { request: initial } },
    );
  }

  it.each([
    ["absent", () => rowsAnswer({ absent: ["chat-1"] })],
    ["notChat", () => rowsAnswer({ notChat: ["chat-1"] })],
    ["undecided", () => rowsAnswer({ undecided: ["chat-1"] })],
    [
      "failed",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
  ])(
    "waits while nothing has answered, and stops on %s",
    async (_label, answer) => {
      let release: () => void = () => undefined;
      const answered = new Promise<void>((resolve) => {
        release = resolve;
      });
      computer.answer = () => answered.then(answer);
      const hook = renderRequest(request({}));
      await advance(0);
      expect(hook.result.current).toBe(true);

      release();
      await advance(0);

      expect(hook.result.current).toBe(false);
    },
  );

  it("still waits once the row has arrived", async () => {
    computer.answer = () => rowsAnswer({ chats: [lookupRow("chat-1", {})] });
    const hook = renderRequest(request({}));

    await advance(0);

    expect(session.store.getState().chats.byId["chat-1"]).toBeDefined();
    expect(hook.result.current).toBe(true);
  });

  it("gives up after 2 seconds, and the read goes on", async () => {
    const release = holdAnswers();
    const hook = renderRequest(request({}));

    await advance(1_999);
    expect(hook.result.current).toBe(true);
    await advance(1);
    expect(hook.result.current).toBe(false);
    await release(rowsAnswer({ chats: [lookupRow("chat-1", {})] }));

    expect(session.store.getState().chats.byId["chat-1"]).toBeDefined();
    expect(hook.result.current).toBe(false);
  });

  it("reads the chat again for a new request, which the earlier answer does not end", async () => {
    const hook = renderRequest(request({}));
    await advance(0);
    expect(hook.result.current).toBe(false);
    const release = holdAnswers();

    hook.rerender({ request: request({ key: "request-2" }) });

    expect(hook.result.current).toBe(true);
    await advance(0);
    expect(computer.asked()).toEqual([["chat-1"], ["chat-1"]]);
    expect(hook.result.current).toBe(true);
    await release(allAbsent(["chat-1"]));
    expect(hook.result.current).toBe(false);
  });

  it("reads the chat again when an earlier request comes back", async () => {
    computer.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    const first = request({});
    const hook = renderRequest(first);
    await advance(0);
    hook.rerender({
      request: request({ key: "request-2", chatId: "chat-2" }),
    });
    await advance(0);
    holdAnswers();

    hook.rerender({ request: first });

    expect(hook.result.current).toBe(true);
    await advance(0);
    expect(computer.asked()).toEqual([["chat-1"], ["chat-2"], ["chat-1"]]);
  });

  it("asks for another chat the same request comes to name", async () => {
    const hook = renderRequest(request({}));
    await advance(0);

    hook.rerender({ request: request({ chatId: "chat-2" }) });
    await advance(0);

    expect(computer.asked()).toEqual([["chat-1"], ["chat-2"]]);
  });

  it("wants the chat no longer once the request has gone", async () => {
    computer.answer = () => rowsAnswer({ undecided: ["chat-1"] });
    noteChatListAnswered(session, STAMP, []);
    const hook = renderRequest(request({}));
    await advance(0);
    hook.unmount();

    noteChatListAnswered(session, { ...STAMP, revision: 4 }, null);
    await advance(0);

    expect(computer.asked()).toHaveLength(1);
  });

  it("reads the chat once the request names it on another computer", async () => {
    session.store.getState().applyChatRecordDeltas([
      {
        kind: "remove",
        epicId: LOOKUP_EPIC_ID,
        chatId: "chat-1",
        ownerUserId: LOOKUP_VIEWER,
        originHostId: LOOKUP_HOST_ID,
        ownerEpoch: 0,
        reason: "deleted",
      },
    ]);
    const hook = renderRequest(request({}));
    await advance(0);
    expect(computer.asked()).toEqual([]);

    hook.rerender({ request: request({ hostId: "host-elsewhere" }) });
    await advance(0);

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("asks nothing and waits for nothing without a chat", async () => {
    const hook = renderRequest(request({ chatId: null }));
    await advance(0);
    expect(hook.result.current).toBe(false);

    hook.rerender({ request: null });
    await advance(0);

    expect(hook.result.current).toBe(false);
    expect(computer.asked()).toEqual([]);
  });

  it("asks for the chat once a request comes to name it", async () => {
    const hook = renderRequest(request({ chatId: null }));
    await advance(0);

    hook.rerender({ request: request({}) });
    await advance(0);

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("does not wait again when undecided is read again", async () => {
    computer.answer = () => rowsAnswer({ undecided: ["chat-1"] });
    noteChatListAnswered(session, STAMP, []);
    const hook = renderRequest(request({}));
    await advance(0);
    expect(hook.result.current).toBe(false);
    holdAnswers();

    await act(async () => {
      noteChatListAnswered(session, { ...STAMP, revision: 4 }, null);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(computer.asked()).toHaveLength(2);
    expect(hook.result.current).toBe(false);
  });

  it("leaves no timer behind once unmounted", async () => {
    holdAnswers();
    const hook = renderRequest(request({}));
    await advance(0);
    const timers = vi.getTimerCount();

    hook.unmount();

    expect(vi.getTimerCount()).toBe(timers - 1);
  });
});

describe("useChatLookupSender", () => {
  beforeEach(() => {
    session.store.getState().markChatRecordListAuthoritative();
  });

  async function ask(chatId: string): Promise<void> {
    ensureChatsHeld(session, [chatId], LOOKUP_HOST_ID);
    await advance(0);
  }

  it("sends the session's reads while mounted", async () => {
    const hook = renderHook(() => useChatLookupSender());
    await ask("chat-1");
    expect(computer.asked()).toEqual([["chat-1"]]);

    hook.unmount();
    await ask("chat-2");

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("sends what waited once the computer reads by id", async () => {
    negotiateChatList(16);
    renderHook(() => useChatLookupSender());
    await ask("chat-1");
    expect(computer.asked()).toEqual([]);

    act(() => negotiateChatList(17));
    await advance(0);

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it.each([
    [
      "the computer can be dialled",
      () => {
        computer.reachable = false;
      },
      () => {
        computer.reachable = true;
      },
    ],
    [
      "the client sends as the viewer",
      () => {
        computer.client.setRequestContext(lookupRequestContext("user-b"));
      },
      () => {
        computer.client.setRequestContext(lookupRequestContext(LOOKUP_VIEWER));
      },
    ],
  ])("sends what waited once %s", async (_label, block, unblock) => {
    block();
    const hook = renderHook(() => useChatLookupSender());
    await ask("chat-1");
    expect(computer.asked()).toEqual([]);

    unblock();
    hook.rerender();
    await advance(0);

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("does nothing outside a task", async () => {
    mounted.session = null;
    renderHook(() => useChatLookupSender());

    await ask("chat-1");

    expect(computer.asked()).toEqual([]);
  });
});

describe("useChatGoneFact", () => {
  it("follows what the session knows of the chat", () => {
    session.store.getState().markChatRecordListAuthoritative();
    const hook = renderHook(() => useChatGoneFact("chat-1"));
    expect(hook.result.current).toBeNull();

    act(() => {
      session.store.getState().applyChatRecordDeltas([
        {
          kind: "remove",
          epicId: LOOKUP_EPIC_ID,
          chatId: "chat-1",
          ownerUserId: LOOKUP_VIEWER,
          originHostId: LOOKUP_HOST_ID,
          ownerEpoch: 0,
          reason: "deleted",
        },
      ]);
    });

    expect(hook.result.current).toBe("removed");
  });

  it("says nothing outside a task", () => {
    mounted.session = null;

    const hook = renderHook(() => useChatGoneFact("chat-1"));

    expect(hook.result.current).toBeNull();
  });
});
