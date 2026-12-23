import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useSetAsideChat } from "@/lib/bots-in-tasks/use-set-aside-chat";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  getChatSessionRegistry,
  noteChatSessionChatHost,
} from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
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
 * A session of the chat, read on `hostId`, that a diff or a prewarm lease held
 * and released: no longer leased, warm, its stream still open.
 */
function warmSession(hostId: string): {
  readonly handle: ChatSessionStoreHandle;
  readonly closes: () => number;
} {
  let closes = 0;
  const registry = getChatSessionRegistry();
  const handle = registry.acquire(
    {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId,
      scopeKey: "set-aside",
    },
    (epicId, chatId) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId,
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
          heldRecordsLine: () => null,
          close: () => {
            closes += 1;
          },
        }),
      }),
  );
  registry.releaseHandle(EPIC_ID, CHAT_ID, hostId, handle);
  return { handle, closes: () => closes };
}

function SetAsideProbe(): null {
  useSetAsideChat(CHAT_ID, HOST_ID);
  return null;
}

/** The task's chat `CHAT_ID` on `HOST_ID`, open in the task registry. */
function warmTask(): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, [
    chatProjection(CHAT_ID, { hostId: HOST_ID, userId: OWNER_ID }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  return handle;
}

function setAside(handle: OpenEpicStoreHandle): void {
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
          chatCreateReadiness: "ready",
          uncheckedChatIds: [],
          setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: CHAT_ID }],
          counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
        },
        lastFinished: null,
      },
    });
  });
}

describe("a set-aside chat's sessions", () => {
  it("end with a surface of the chat mounted when the reason arrives", () => {
    const handle = warmTask();
    const session = warmSession(HOST_ID);
    render(
      <EpicSessionContext value={handle}>
        <SetAsideProbe />
      </EpicSessionContext>,
    );
    expect(
      getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, HOST_ID),
    ).not.toBeNull();

    setAside(handle);

    expect(session.closes()).toBe(1);
    expect(getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, HOST_ID)).toBeNull();
  });

  it("end with nothing of the chat mounted when the reason arrives", () => {
    const handle = warmTask();
    const session = warmSession(HOST_ID);

    setAside(handle);

    expect(session.closes()).toBe(1);
    expect(getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, HOST_ID)).toBeNull();
  });

  it("end when read from another host by the host the chat lives on, and another host's chat of the same id stays", () => {
    const handle = warmTask();
    const ofThisChat = warmSession(POOL_HOST_ID);
    noteChatSessionChatHost(ofThisChat.handle, HOST_ID);
    const ofAnother = warmSession("host-b");

    setAside(handle);

    expect(ofThisChat.closes()).toBe(1);
    expect(
      getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, POOL_HOST_ID),
    ).toBeNull();
    expect(ofAnother.closes()).toBe(0);
  });
});
