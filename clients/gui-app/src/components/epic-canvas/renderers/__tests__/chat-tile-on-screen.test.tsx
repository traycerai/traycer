import { FirstChatInstance, useFirstChatCover } from "../../first-chat-pending";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderManagedInstallState } from "@traycer/protocol/host/provider-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  KEPT_CHATS_HOST_ID,
  keptChatsHost,
} from "@/components/chat/composer/__tests__/kept-chats-host";
import { createChatSurfaceAttention } from "@/components/chat/chat-surface-attention-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import type { BackgroundTranscriptWork } from "@/hooks/chats/use-background-transcript";
import type { MeasuredElement } from "@/hooks/ui/use-measured-element-height";
import type { HostRpcRegistry } from "@/lib/host";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { answersShown } from "@/lib/query/answers-shown";
import { queryClient } from "@/lib/query-client";
import {
  background,
  COMPLETE,
  focused,
  readAtTheNewest,
  removeIdleQueue,
} from "@/stores/chats/__tests__/background-transcript-fixtures";
import { liveChatFolder } from "@/stores/chats/__tests__/live-chat-folder-fixtures";
import { ChatTileOnScreen } from "../chat-tile-on-screen";
import type { DrawnAgentInstall } from "../use-chat-agent-install";

/**
 * What a chat's tile does only while it is on screen, by the part that does
 * it. That the tile itself is not drawn for it: `kept-chat-tile.test.tsx`.
 */

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => keptChatsHost.client,
}));
const skillRounds = vi.hoisted(() => ({ reading: false }));
vi.mock(
  "@/hooks/skill-store/use-worker-skill-changes",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/skill-store/use-worker-skill-changes")
    >()),
    useWorkerSkillChanges: (input: { readonly reading: boolean }) => {
      skillRounds.reading = input.reading;
    },
  }),
);

const loadsBehind = vi.hoisted(() => ({ running: 0 }));
vi.mock("@/stores/chats/background-transcript", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/chats/background-transcript")
  >()),
  loadTranscriptInBackground: () => {
    loadsBehind.running += 1;
    return {
      readerScrolled: () => undefined,
      stop: () => {
        loadsBehind.running -= 1;
      },
    };
  },
}));

const TAB = "tab-1";
const COMMANDS = {
  harnessId: "claude" as const,
  profileId: null,
  workingDirectories: ["/repo"],
  agentSkills: {
    epicId: "task-1",
    chat: { kind: "existing" as const, chatId: "chat-1" },
  },
};

const BINDING = { entries: [liveChatFolder("/repo").entry] };

const session = {
  setSurfaceVisibility: vi.fn(),
  clearSurfaceVisibility: vi.fn(),
  setSurfaceAttending: vi.fn(),
};
const refreshMissingWorktreePaths = vi.fn();
const drawInstallsAgain = vi.fn();
/** The next steps' agent and the one of a queued message's Send now. */
const BOTH_INSTALLS = 2;
const INSTALLED: DrawnAgentInstall = {
  harnessId: "claude",
  installing: false,
  reason: null,
};
const LOAD_BEHIND: BackgroundTranscriptWork["loadRef"] = { current: null };
let attention = createChatSurfaceAttention(TAB);
let views = background(focused(COMPLETE));

interface Shown {
  readonly visible: boolean;
  readonly focused: boolean;
}
const FOCUSED: Shown = { visible: true, focused: true };
const BESIDE: Shown = { visible: true, focused: false };
const AWAY: Shown = { visible: false, focused: false };

interface Tile {
  readonly isCopy: boolean;
  readonly courierChat: boolean;
  /** Its list has drawn, so its other view may load. */
  readonly drawn: boolean;
  readonly dock: MeasuredElement;
}
const CHAT: Tile = {
  isCopy: false,
  courierChat: false,
  drawn: false,
  dock: {
    element: null,
    height: 0,
    setElement: () => undefined,
    setHeight: () => undefined,
  },
};

function tile(shown: Shown, chat: Tile): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeTestProvider>
        <TabHostContext value={KEPT_CHATS_HOST_ID}>
          <KeptSurface {...shown}>
            <ChatTileOnScreen
              handle={session}
              epicId="task-1"
              chatId="chat-1"
              viewTabId={TAB}
              isActive
              isCopy={chat.isCopy}
              readOnlyNotice={null}
              asksAccess={false}
              worktreeBinding={BINDING}
              refreshMissingWorktreePaths={refreshMissingWorktreePaths}
              courierChat={chat.courierChat}
              surfaceAttention={attention}
              dock={chat.dock}
              commands={COMMANDS}
              installs={{
                nextStep: INSTALLED,
                sendNow: INSTALLED,
                onMoved: drawInstallsAgain,
              }}
              otherView={{
                store: views.screenStore,
                transcripts: views.transcripts,
                exchangePeers: NO_EXCHANGE_PEERS,
                readOpening: readAtTheNewest,
                onScreen: "focused",
                due: chat.drawn,
                loadRef: LOAD_BEHIND,
              }}
            />
          </KeptSurface>
        </TabHostContext>
      </HostRuntimeTestProvider>
    </QueryClientProvider>
  );
}

function renderTile(first: Shown, chat: Tile) {
  const view = render(tile(first, chat));
  return {
    show: (next: Shown) => view.rerender(tile(next, chat)),
    unmount: view.unmount,
  };
}

/** The lists and folders asked for since the last call, each once. */
async function asked(): Promise<ReadonlyArray<string>> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  return keptChatsHost
    .takeReads()
    .map(({ method }) => method)
    .toSorted();
}

/** The chat's computer says how far the agent's install is. */
async function answerInstall(
  managedInstallState: ProviderManagedInstallState,
): Promise<void> {
  await act(async () => {
    queryClient.setQueriesData<
      ResponseOfMethod<HostRpcRegistry, "providers.list">
    >(
      { predicate: ({ queryKey }) => queryKey.includes("providers.list") },
      (list) =>
        list && {
          ...list,
          providers: list.providers.map((provider) => ({
            ...provider,
            managedInstallState,
          })),
        },
    );
    await answersShown();
  });
}

const COMMANDS_READ = "agent.gui.listCommands";
const ACCOUNTS_READ = "providers.list";
const FOLDERS_READ = "worktree.getBinding";

beforeEach(() => {
  keptChatsHost.reset();
  attention = createChatSurfaceAttention(TAB);
  views = background(focused(COMPLETE));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  removeIdleQueue();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  DeliverableResizeObserver.instances.clear();
});

describe("what a chat's tile does while it is on screen", () => {
  it("tells the session whether it is seen, until it is closed", () => {
    const view = renderTile(FOCUSED, CHAT);
    expect(session.setSurfaceVisibility).toHaveBeenLastCalledWith(TAB, true);

    view.show(AWAY);
    expect(session.setSurfaceVisibility).toHaveBeenLastCalledWith(TAB, false);

    view.show(BESIDE);
    expect(session.setSurfaceVisibility).toHaveBeenLastCalledWith(TAB, true);

    session.clearSurfaceVisibility.mockClear();
    view.unmount();
    expect(session.clearSurfaceVisibility).toHaveBeenCalledWith(TAB);
  });

  it("keeps a covered surface measuring without reporting attention to the host", () => {
    function Surface({ covered }: { readonly covered: boolean }) {
      useFirstChatCover(covered ? "test-instance" : null);
      return (
        <FirstChatInstance value="test-instance">
          {tile(FOCUSED, CHAT)}
        </FirstChatInstance>
      );
    }
    const view = render(<Surface covered />);
    expect(session.setSurfaceVisibility).toHaveBeenLastCalledWith(TAB, true);
    expect(session.setSurfaceAttending).not.toHaveBeenCalledWith(TAB, true);
    expect(attention.getAttending()).toBe(false);
    view.rerender(<Surface covered={false} />);
    expect(session.setSurfaceAttending).toHaveBeenLastCalledWith(TAB, true);
    expect(attention.getAttending()).toBe(true);
  });

  it("is attended while it has the focus and the window has it", () => {
    const view = renderTile(FOCUSED, CHAT);
    expect(session.setSurfaceAttending).toHaveBeenLastCalledWith(TAB, true);
    expect(attention.getAttending()).toBe(true);

    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(attention.getAttending()).toBe(false);

    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(attention.getAttending()).toBe(true);

    for (const shown of [BESIDE, AWAY]) {
      view.show(shown);
      expect(session.setSurfaceAttending).toHaveBeenLastCalledWith(TAB, false);
      expect(attention.getAttending()).toBe(false);
      view.show(FOCUSED);
      expect(attention.getAttending()).toBe(true);
    }
  });

  it("asks for its folders on every return, and for its lists once", async () => {
    const view = renderTile(FOCUSED, CHAT);
    expect(await asked()).toEqual([COMMANDS_READ, ACCOUNTS_READ, FOLDERS_READ]);
    expect(refreshMissingWorktreePaths).toHaveBeenLastCalledWith([]);

    view.show(AWAY);
    expect(await asked()).toEqual([]);

    keptChatsHost.setMissingFolders(["/repo"]);
    view.show(FOCUSED);
    expect(await asked()).toEqual([FOLDERS_READ]);
    expect(refreshMissingWorktreePaths).toHaveBeenLastCalledWith(["/repo"]);
  });

  it("asks for its chat's own skills beside the commands, for what its replies name", async () => {
    keptChatsHost.offerAgentSkills();
    renderTile(FOCUSED, CHAT);
    expect(await asked()).toEqual([
      "agent.gui.listAgentSkills",
      COMMANDS_READ,
      ACCOUNTS_READ,
      FOLDERS_READ,
    ]);
  });

  it("asks for no commands as the unfocused half of a split", async () => {
    keptChatsHost.offerAgentSkills();
    renderTile(BESIDE, CHAT);
    expect(await asked()).toEqual([ACCOUNTS_READ, FOLDERS_READ]);
  });

  it("asks for nothing behind the screen", async () => {
    renderTile(AWAY, CHAT);
    expect(await asked()).toEqual([]);
  });

  it("asks a published copy's computer for the accounts alone", async () => {
    renderTile(FOCUSED, { ...CHAT, isCopy: true });
    expect(await asked()).toEqual([ACCOUNTS_READ]);
  });

  it("holds the dock's height from the commit that hides it", () => {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    const element = document.createElement("div");
    const box = vi.spyOn(element, "getBoundingClientRect");
    let height = 0;
    const setHeight = (update: (current: number) => number): void => {
      height = update(height);
    };
    const deliver = (dockHeight: number): void => {
      box.mockReturnValue(new DOMRect(0, 0, 400, dockHeight));
      act(() => DeliverableResizeObserver.deliver());
    };
    box.mockReturnValue(new DOMRect(0, 0, 400, 100));
    const view = renderTile(FOCUSED, {
      ...CHAT,
      dock: { ...CHAT.dock, element, setHeight },
    });
    deliver(140);
    expect(height).toBe(140);

    view.show(AWAY);
    deliver(90);
    expect(height).toBe(140);

    view.show(FOCUSED);
    deliver(120);
    expect(height).toBe(120);
  });

  it("has the tile drawn again as its agent's install moves on, while it is on screen", async () => {
    const view = renderTile(BESIDE, CHAT);
    await asked();
    expect(drawInstallsAgain).not.toHaveBeenCalled();
    await answerInstall({ status: "downloading", percent: 40 });
    expect(drawInstallsAgain).toHaveBeenCalledTimes(BOTH_INSTALLS);

    view.show(AWAY);
    drawInstallsAgain.mockClear();
    await answerInstall({ status: "downloading", percent: 60 });
    expect(drawInstallsAgain).not.toHaveBeenCalled();

    view.show(FOCUSED);
    expect(drawInstallsAgain).toHaveBeenCalledTimes(BOTH_INSTALLS);
  });

  it("reads what a bot's workers changed in skills only while it is on screen", () => {
    const view = renderTile(BESIDE, { ...CHAT, courierChat: true });
    expect(skillRounds.reading).toBe(true);
    view.show(AWAY);
    expect(skillRounds.reading).toBe(false);
    view.unmount();

    renderTile(FOCUSED, CHAT);
    expect(skillRounds.reading).toBe(false);
  });

  it("loads the chat's other view only while it is on screen", () => {
    const view = renderTile(BESIDE, { ...CHAT, drawn: true });
    expect(loadsBehind.running).toBe(1);
    view.show(AWAY);
    expect(loadsBehind.running).toBe(0);
    view.show(FOCUSED);
    expect(loadsBehind.running).toBe(1);
    view.unmount();
    expect(loadsBehind.running).toBe(0);

    renderTile(FOCUSED, CHAT);
    expect(loadsBehind.running).toBe(0);
  });
});
