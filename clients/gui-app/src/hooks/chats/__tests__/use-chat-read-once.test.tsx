import { act, renderHook, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  attachChatLookupTransport,
  CHAT_READ_WAIT_MS,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import {
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useChatReadOnce, useRequestChatRead } from "../use-read-chats-by-id";

const CHAT = "chat-wanted";

interface Visit {
  readonly boundHostId: string | null;
  readonly visitKey: string | null;
}

let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  session.store.setState({ chatRecordListAuthoritative: true });
  host = createLookupHost(13, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
});

afterEach(() => {
  vi.useRealTimers();
  detach();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("a read by id settled for one visit and one bound host", () => {
  it.each([
    [
      "another bound host",
      { boundHostId: "host-a", visitKey: "visit" },
      { boundHostId: "host-b", visitKey: "visit" },
    ],
    [
      "another visit",
      { boundHostId: "host-a", visitKey: "visit-1" },
      { boundHostId: "host-a", visitKey: "visit-2" },
    ],
  ] as const)(
    "is not the answer of %s: it reads nothing until that one's read settles, then answers it",
    async (_name, first: Visit, second: Visit) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const gate = Promise.withResolvers<LookupReply>();
      let reads = 0;
      host.answer = () => {
        reads += 1;
        if (reads === 1) throw lookupFailure("RPC_ERROR");
        return gate.promise;
      };
      const { result, rerender } = renderHook(
        (visit: Visit) =>
          useChatReadOnce(
            session.store,
            CHAT,
            visit.boundHostId,
            visit.visitKey,
          ),
        { initialProps: first },
      );
      ensureChatsHeld(session.store, [CHAT]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
      });
      vi.useRealTimers();
      expect(result.current).toBe("failed");
      session.store.setState({
        chatRecordListAnswerSequence:
          session.store.getState().chatRecordListAnswerSequence + 1,
      });
      ensureChatsHeld(session.store, [CHAT]);
      await waitFor(() => {
        expect(host.requests.length).toBeGreaterThan(1);
      });

      rerender(second);

      expect(result.current).toBeNull();
      gate.resolve({
        kind: "rows",
        chats: [
          lookupRow(CHAT, {
            ownerUserId: LOOKUP_VIEWER,
            archived: true,
            archivedAt: 5,
          }),
        ],
        absent: [],
        notChat: [],
      });

      await waitFor(() => {
        expect(result.current).toBe("held");
      });
    },
  );
});

describe("a request's read by id", () => {
  it("starts again on a store that replaces the asking one: it reads nothing of the old chat and runs no wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = () => new Promise<LookupReply>(() => undefined);
    const replacement = openLookupSession();
    onTestFinished(() => {
      replacement.dispose();
    });
    replacement.store.setState({ chatListCoverage: "whole" });
    const initialProps: {
      readonly store: OpenedStoreForTest["store"];
      readonly pendingChatId: string | null;
    } = { store: session.store, pendingChatId: CHAT };
    const { result, rerender } = renderHook(
      (props) =>
        useRequestChatRead(props.store, "request", props.pendingChatId, null),
      { initialProps },
    );
    expect(result.current).toBeNull();

    rerender({ store: replacement.store, pendingChatId: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS + 1);
    });

    expect(result.current).toBeNull();
  });

  it("starts no wait on a return to a request key whose earlier demand was dropped when it asks for nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = () => new Promise<LookupReply>(() => undefined);
    const initialProps: {
      readonly requestKey: string;
      readonly pendingChatId: string | null;
    } = { requestKey: "visit-x", pendingChatId: CHAT };
    const { result, rerender } = renderHook(
      (props) =>
        useRequestChatRead(
          session.store,
          props.requestKey,
          props.pendingChatId,
          null,
        ),
      { initialProps },
    );
    expect(result.current).toBeNull();

    rerender({ requestKey: "visit-other", pendingChatId: null });
    rerender({ requestKey: "visit-x", pendingChatId: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS + 1);
    });

    expect(result.current).toBeNull();
  });

  it("does not hand a request key's earlier verdict back on a return to it that asks again: it waits on a read of its own", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = () => new Promise<LookupReply>(() => undefined);
    const initialProps: {
      readonly requestKey: string;
      readonly pendingChatId: string | null;
    } = { requestKey: "visit-x", pendingChatId: CHAT };
    const { result, rerender } = renderHook(
      (props) =>
        useRequestChatRead(
          session.store,
          props.requestKey,
          props.pendingChatId,
          null,
        ),
      { initialProps },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    expect(result.current).toBe("failed");

    rerender({ requestKey: "visit-other", pendingChatId: null });
    rerender({ requestKey: "visit-x", pendingChatId: CHAT });

    expect(result.current).toBeNull();
  });
});
