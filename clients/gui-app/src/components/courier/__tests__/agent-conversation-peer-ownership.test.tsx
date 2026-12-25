import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import {
  conversationSideOf,
  useCourierExchangePeers,
} from "@/components/courier/use-courier-exchange-peers";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  EMPTY_CHAT_RECORD_REFS,
  type ChatRecordRefs,
} from "@/stores/epics/open-epic/chat-record-refs";

const EPIC_ID = "conversation-peer-ownership";
const localRecord = {
  chatId: "shared-bot",
  ownerUserId: "me",
  hostId: "host-a",
  ownerEpoch: 0,
  title: "Shared bot",
  publicId: null,
  pendingMove: false,
  listedHarnessId: null,
  runSettingsSummary: null,
  deltaSeq: null,
  readById: null,
};
const foreignRecord = {
  ...localRecord,
  ownerUserId: "other",
  hostId: "host-b",
  title: "Other owner's copy",
};

function recordRefs(includeForeign: boolean): ChatRecordRefs {
  return {
    ...EMPTY_CHAT_RECORD_REFS,
    byKey: includeForeign
      ? { local: localRecord, foreign: foreignRecord }
      : { local: localRecord },
  };
}

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("conversation peer ownership", () => {
  it("omits a bot id also held by another owner, while a task-only id is a peer", () => {
    warmEpic(EPIC_ID, [
      chatProjection("own-bot", {
        title: "Own bot",
        chatKind: "bot",
        userId: "me",
        hostId: "host-a",
      }),
      chatProjection("shared-bot", {
        title: "Shared bot",
        chatKind: "bot",
        userId: "me",
        hostId: "host-a",
      }),
      chatProjection("shared-thread", {
        title: "Listed thread",
        chatKind: "thread",
        threadOf: "shared-bot",
        userId: "me",
        hostId: "host-a",
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task missing");
    handle.store.setState({ chatRecordRefs: recordRefs(true) });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    function Providers(props: { readonly children: ReactNode }): ReactNode {
      return (
        <QueryClientProvider client={client}>
          <EpicSessionContext value={handle}>
            <CourierChatScopeContext
              value={{
                taskId: EPIC_ID,
                chatId: "own-bot",
                hostId: "host-a",
                botChatId: "own-bot",
                botName: "Own bot",
                botTitle: "Own bot",
                canCreateThread: false,
              }}
            >
              {props.children}
            </CourierChatScopeContext>
          </EpicSessionContext>
        </QueryClientProvider>
      );
    }

    const { result } = renderHook(() => useCourierExchangePeers(), {
      wrapper: Providers,
    });
    expect(result.current.has("shared-bot")).toBe(false);
    expect(
      conversationSideOf(handle.store.getState(), "shared-bot", "own-bot"),
    ).toEqual(["shared-bot"]);

    act(() => handle.store.setState({ chatRecordRefs: recordRefs(false) }));
    expect(result.current.get("shared-bot")).toBe("shared-bot");
  });
});
