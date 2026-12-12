import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { taskBotRows } from "@/components/task-bots/message-bot-about-chat";
import { openBotWithMention } from "@/components/task-bots/task-panel/task-panel-open";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { MessageBotButton } from "../message-bot-button";

const EPIC_ID = "epic-message-bot";
const LOCAL_HOST = "host-local";
const REMOTE_HOST = "host-remote";
const OWNER = "owner-1";
const WORKER_ID = "worker-1";
const REMOTE_BOT_ID = "bot-remote";
const LOCAL_BOT_ID = "bot-local";

const MENTION: JsonContent = {
  type: "mention",
  attrs: { contextType: "chat", epicId: EPIC_ID, chatId: WORKER_ID },
};

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title,
    userId: OWNER,
    hostId: LOCAL_HOST,
    ...overrides,
  });
}

/** The worker's own bot is on a remote computer; a second bot is on this one. */
const REMOTE_BOT = chat(REMOTE_BOT_ID, "Remote helper", {
  chatKind: "bot",
  hostId: REMOTE_HOST,
  createdAt: 1,
});
const LOCAL_BOT = chat(LOCAL_BOT_ID, "Local helper", {
  chatKind: "bot",
  createdAt: 2,
});
const WORKER = chat(WORKER_ID, "Fix the login redirect", {
  chatKind: "agent",
  hostId: REMOTE_HOST,
  parentId: REMOTE_BOT_ID,
  createdAt: 3,
});

function warm(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, chats);
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  handleHostIds.set(handle, LOCAL_HOST);
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

function Mounted(): ReactNode {
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  return (
    <ThemeProvider>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <MessageBotButton epicId={EPIC_ID} chatId={WORKER_ID} />
        </EpicSessionContext>
      </TooltipProvider>
    </ThemeProvider>
  );
}

function primaryLabel(): string | null {
  return screen.getByTestId("message-bot-primary").textContent;
}

function draftChatIds(botId: string): ReadonlyArray<string> {
  const ids: string[] = [];
  const visit = (node: JsonContent): void => {
    if (node.type === "mention" && typeof node.attrs?.chatId === "string") {
      ids.push(node.attrs.chatId);
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(readComposerDraftSnapshot({ epicId: EPIC_ID, chatId: botId }).content);
  return ids;
}

function openTiles(): ReadonlyArray<{
  readonly id: string;
  readonly published: boolean;
}> {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(EPIC_ID);
  const canvas = tabId === null ? undefined : store.canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile === undefined
      ? []
      : [
          {
            id: isPublishedChatTileRef(tile) ? tile.chatId : tile.id,
            published: isPublishedChatTileRef(tile),
          },
        ],
  );
}

/** The chat as the tab of an open bot holds it, over a stream that goes nowhere. */
function openSession(botId: string, hostId: string) {
  return getChatSessionRegistry().acquire(
    { epicId: EPIC_ID, chatId: botId, hostId, scopeKey: "message-bot" },
    () =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId,
        epicId: EPIC_ID,
        chatId: botId,
        userId: OWNER,
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => false,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          close: () => undefined,
        }),
      }),
  );
}

beforeEach(() => {
  useComposerDraftStore.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  getChatSessionRegistry().disposeAll();
  coolAllEpics();
  resetHostOlderThanDataRefusalsForTests();
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
  useComposerDraftStore.setState({ drafts: {} });
});

describe("Message <bot> where the worker's own bot cannot take the message", () => {
  it("offers the live bot and writes only its box when the worker's computer has refused the task's store", async () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    // Eligible until its computer says otherwise.
    const { unmount } = render(<Mounted />);
    expect(primaryLabel()).toBe("Message Remote helper");
    unmount();

    act(() => {
      recordHostOlderThanDataRefusal({
        hostId: REMOTE_HOST,
        epicId: EPIC_ID,
        hostVersion: null,
        now: 1,
      });
    });
    render(<Mounted />);
    const primary = screen.getByTestId("message-bot-primary");
    expect(primaryLabel()).toBe("Message Local helper");
    expect(screen.queryByTestId("message-bot-more")).toBeNull();

    await userEvent.click(primary);

    expect(draftChatIds(LOCAL_BOT_ID)).toEqual([WORKER_ID]);
    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
    expect(openTiles()).toEqual([{ id: LOCAL_BOT_ID, published: false }]);
  });

  it("does not offer a bot whose open chat has a refusal of the person's write", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    const session = openSession(REMOTE_BOT_ID, REMOTE_HOST);
    session.store.setState({
      personWrite: {
        chatKind: null,
        refusal: { code: "agent-chat", reason: "Agents take their work." },
      },
    });
    render(<Mounted />);

    expect(primaryLabel()).toBe("Message Local helper");
    expect(screen.queryByTestId("message-bot-more")).toBeNull();
  });

  it("takes a bot off the list when its open chat refuses after the button showed", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    const session = openSession(REMOTE_BOT_ID, REMOTE_HOST);
    render(<Mounted />);
    expect(primaryLabel()).toBe("Message Remote helper");

    act(() => {
      session.store.setState({
        personWrite: {
          chatKind: null,
          refusal: { code: "agent-chat", reason: "Agents take their work." },
        },
      });
    });

    expect(primaryLabel()).toBe("Message Local helper");
  });

  it("writes nothing and opens nothing, and answers false, for a bot that would open as its published copy", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    recordHostOlderThanDataRefusal({
      hostId: REMOTE_HOST,
      epicId: EPIC_ID,
      hostVersion: null,
      now: 1,
    });
    const task = getOpenEpicRegistry().peek(EPIC_ID);
    if (task === null) throw new Error("task not warm");
    const remote = taskBotRows(task.store.getState()).find(
      (bot) => bot.id === REMOTE_BOT_ID,
    );
    if (remote === undefined) throw new Error("no remote bot row");
    const tilesBefore = openTiles();

    expect(openBotWithMention(EPIC_ID, remote, LOCAL_HOST, MENTION)).toBe(
      false,
    );

    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(openTiles()).toEqual(tilesBefore);
  });
});

describe("Message <bot> as computers are found to run an older Traycer", () => {
  it("drops the bot of a computer whose handshake shows an older Traycer, and a press writes the other bot's box", async () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    render(<Mounted />);
    expect(primaryLabel()).toBe("Message Remote helper");

    // A complete handshake that lacks the call a labelling host serves.
    act(() => {
      recordNegotiatedHostManifest(REMOTE_HOST, {
        "epic.listChatRecords": { major: 1, minor: 0 },
      });
    });

    const primary = screen.getByTestId("message-bot-primary");
    expect(primaryLabel()).toBe("Message Local helper");
    await userEvent.click(primary);
    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
    expect(draftChatIds(LOCAL_BOT_ID)).toEqual([WORKER_ID]);
  });
});

describe("Message <bot> for a worker the task holds no record of", () => {
  it("shows no button", () => {
    warm([REMOTE_BOT, LOCAL_BOT]);
    render(<Mounted />);

    expect(screen.queryByTestId("message-bot-button")).toBeNull();
  });
});
