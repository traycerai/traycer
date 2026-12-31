/**
 * Prewarm takes no chat session for a chat set aside, and gives up the one it
 * holds when the reason arrives. A chat with another reason is prewarmed as
 * before.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatStreamPrewarm } from "@/components/epic-canvas/chat-stream-prewarm";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

const prewarm = vi.hoisted(() => ({
  canvas: null as EpicCanvasState | null,
  mobile: false,
  /** The chats a prewarm lease holds a session for now. */
  held: new Set<string>(),
  /** Every chat a lease ever took a session for. */
  taken: new Set<string>(),
}));

vi.mock("@/components/epic-tabs/pane-visibility-context", () => ({
  usePaneVisible: () => true,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => prewarm.mobile,
}));
vi.mock("@/lib/epics/epic-parking", async () => ({
  ...(
    await import("@/lib/registries/test-support/session-controller-load-stubs")
  ).EPIC_PARKING_LOAD_STUBS,
  useEpicParked: () => false,
}));
vi.mock("@/lib/registries/chat-session-registry", async () => {
  const React = await import("react");
  return {
    // No session is warm here for a set-aside chat to end.
    getChatSessionRegistry: () => ({ forceRelease: () => undefined }),
    useChatPrewarmSessionHandle: (
      _epicId: string,
      chatId: string,
      _hostId: string,
      enabled: boolean,
    ) => {
      React.useEffect(() => {
        if (!enabled) return;
        prewarm.held.add(chatId);
        prewarm.taken.add(chatId);
        return () => {
          prewarm.held.delete(chatId);
        };
      }, [chatId, enabled]);
      return null;
    },
  };
});
vi.mock("@/stores/epics/canvas/store", () => ({
  useEpicCanvas: () => prewarm.canvas,
  useEpicCanvasStore: (selector: (state: unknown) => unknown) =>
    selector({
      pendingCreateArtifactIds: new Set<string>(),
      selfDeletedArtifactIds: new Set<string>(),
    }),
}));

const EPIC_ID = "epic-prewarm";
const HOST = "host-a";
const OWNER = "owner-1";
const CHATS = ["chat-aside", "chat-updating"];

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

/** `chat-aside` set aside, and `chat-updating` read-only while it updates. */
const REASONS: Partial<ChatMigrationResult> = {
  kindlessAreUpdating: true,
  setAsideChatIds: [{ ownerUserId: OWNER, chatId: "chat-aside" }],
};

/** One pane per chat, each its pane's active tab. */
function canvas(): EpicCanvasState {
  return {
    root: {
      kind: "group",
      id: "root",
      direction: "horizontal",
      children: CHATS.map((id) => ({
        kind: "pane",
        id: `pane-${id}`,
        tabInstanceIds: [`tab-${id}`],
        activeTabId: `tab-${id}`,
        previewTabId: null,
        activationHistory: [],
      })),
    },
    activePaneId: `pane-${CHATS[0]}`,
    tilesByInstanceId: Object.fromEntries(
      CHATS.map((id) => [
        `tab-${id}`,
        {
          id,
          instanceId: `tab-${id}`,
          type: "chat",
          name: id,
          hostId: HOST,
        },
      ]),
    ),
    sizesByGroupId: {},
  };
}

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected the task's session");
  return handle;
}

function setResult(result: Partial<ChatMigrationResult>): void {
  act(() => {
    liveHandle().store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

/** Prewarm as it runs for a task still waiting for its snapshot. */
function startPrewarm(): void {
  render(
    <EpicSessionContext value={liveHandle()}>
      <ChatStreamPrewarm
        epicId={EPIC_ID}
        tabId="tab-1"
        snapshotLoaded={false}
      />
    </EpicSessionContext>,
  );
}

beforeEach(() => {
  prewarm.canvas = canvas();
  prewarm.mobile = false;
  prewarm.held = new Set();
  prewarm.taken = new Set();
  warmEpic(
    EPIC_ID,
    CHATS.map((id) => chatProjection(id, { hostId: HOST, userId: OWNER })),
  );
  handleHostIds.set(liveHandle(), HOST);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("chat stream prewarm and the chat migration's reasons", () => {
  it("takes no session for a chat set aside, and prewarms one being updated", () => {
    setResult(REASONS);

    startPrewarm();

    expect([...prewarm.taken]).toEqual(["chat-updating"]);
  });

  it("takes none on the phone either, where the chat on screen is set aside", () => {
    prewarm.mobile = true;
    setResult(REASONS);

    startPrewarm();

    expect([...prewarm.taken]).toEqual([]);
  });

  it("gives up the session it holds when the chat is set aside", () => {
    startPrewarm();
    expect([...prewarm.held].sort()).toEqual(CHATS);

    setResult(REASONS);

    expect([...prewarm.held]).toEqual(["chat-updating"]);
  });
});
