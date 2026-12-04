import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useSetAsideChat } from "@/lib/bots-in-tasks/use-set-aside-chat";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

const EPIC_ID = "epic-set-aside";
const HOST_ID = "host-a";
const OWNER_ID = "owner-1";
const CHAT_ID = "chat-1";

afterEach(() => {
  cleanup();
  getChatSessionRegistry().disposeAll();
  coolAllEpics();
});

/**
 * A session of the chat that a diff or a prewarm lease held and released: no
 * longer leased, warm, its stream still open.
 */
function warmSession(): { readonly closes: () => number } {
  let closes = 0;
  const registry = getChatSessionRegistry();
  const handle = registry.acquire(
    {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
      scopeKey: "set-aside",
    },
    (epicId, chatId) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: HOST_ID,
        epicId,
        chatId,
        userId: OWNER_ID,
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          close: () => {
            closes += 1;
          },
        }),
      }),
  );
  registry.releaseHandle(EPIC_ID, CHAT_ID, HOST_ID, handle);
  return { closes: () => closes };
}

function SetAsideProbe(): null {
  useSetAsideChat(CHAT_ID, HOST_ID);
  return null;
}

describe("useSetAsideChat", () => {
  it("ends a warm session of the chat when its set-aside reason arrives, with no tile of it mounted", () => {
    warmEpic(EPIC_ID, [
      chatProjection(CHAT_ID, { hostId: HOST_ID, userId: OWNER_ID }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST_ID);
    const session = warmSession();
    render(
      <EpicSessionContext value={handle}>
        <SetAsideProbe />
      </EpicSessionContext>,
    );
    expect(
      getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, HOST_ID),
    ).not.toBeNull();

    act(() => {
      handle.store.setState({
        chatMigration: {
          generation: "generation-1",
          seq: 1,
          result: {
            runId: 1,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: false,
            exemptChatIds: [],
            uncheckedChatIds: [],
            setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: CHAT_ID }],
            counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
          },
          lastFinished: null,
        },
      });
    });

    expect(session.closes()).toBe(1);
    expect(getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, HOST_ID)).toBeNull();
  });
});
