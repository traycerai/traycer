import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { takeComposerMention } from "@/lib/composer/composer-mention-request";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { MessageBotButton } from "../message-bot-button";

const EPIC_ID = "epic-message-bot";
const HOST = "host-1";
const WORKER_ID = "worker-1";
const RELEASE_ID = "bot-release";
const BUILD_ID = "bot-build";

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title,
    userId: "owner-1",
    hostId: HOST,
    ...overrides,
  });
}

const RELEASE = chat(RELEASE_ID, "Release helper", {
  chatKind: "bot",
  createdAt: 1,
});
const BUILD = chat(BUILD_ID, "Build runner", { chatKind: "bot", createdAt: 2 });
const WORKER = chat(WORKER_ID, "Fix the login redirect", {
  chatKind: "agent",
  parentId: RELEASE_ID,
  createdAt: 3,
});

function mount(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, chats);
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  handleHostIds.set(handle, HOST);
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  render(
    <ThemeProvider>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <MessageBotButton epicId={EPIC_ID} chatId={WORKER_ID} />
        </EpicSessionContext>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

function primaryLabel(): string | null {
  return screen.getByTestId("message-bot-primary").textContent;
}

/** The chats of the task's chat tabs, as the canvas holds them. */
function openChatIds(): ReadonlyArray<string> {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(EPIC_ID);
  const canvas = tabId === null ? undefined : store.canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile?.type === "chat" ? [tile.id] : [],
  );
}

function chipFor(chatId: string): JsonContent | null {
  return takeComposerMention({ epicId: EPIC_ID, chatId });
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  takeComposerMention({ epicId: EPIC_ID, chatId: RELEASE_ID });
  takeComposerMention({ epicId: EPIC_ID, chatId: BUILD_ID });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
});

describe("Message <bot>", () => {
  it("leaves the worker's chip for the bot it belongs to and opens that bot", () => {
    mount([RELEASE, BUILD, WORKER]);
    expect(primaryLabel()).toBe("Message Release helper");

    fireEvent.click(screen.getByTestId("message-bot-primary"));

    expect(chipFor(BUILD_ID)).toBeNull();
    expect(chipFor(RELEASE_ID)?.attrs).toMatchObject({
      contextType: "chat",
      epicId: EPIC_ID,
      chatId: WORKER_ID,
    });
    expect(openChatIds()).toEqual([RELEASE_ID]);
  });

  it("does the same for another bot picked from the menu, once the menu has closed", async () => {
    mount([RELEASE, BUILD, WORKER]);

    fireEvent.keyDown(screen.getByTestId("message-bot-more"), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Build runner" }));
    // The pick runs once the menu is gone.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(chipFor(RELEASE_ID)).toBeNull();
    expect(chipFor(BUILD_ID)?.attrs).toMatchObject({ chatId: WORKER_ID });
    expect(openChatIds()).toEqual([BUILD_ID]);
  });

  it("offers only the person's own live bots: not a teammate's, an archived one or one being moved", () => {
    mount([
      RELEASE,
      chat("bot-teammate", "Teammate's bot", {
        chatKind: "bot",
        ownedByViewer: false,
        createdAt: 4,
      }),
      chat("bot-archived", "Old bot", {
        chatKind: "bot",
        archivedAt: 500,
        createdAt: 5,
      }),
      chat("bot-moving", "Moving bot", {
        chatKind: "bot",
        pendingMove: true,
        createdAt: 6,
      }),
      WORKER,
    ]);

    expect(primaryLabel()).toBe("Message Release helper");
    // One bot is all there is to offer: no menu beside it.
    expect(screen.queryByTestId("message-bot-more")).toBeNull();
  });

  it("offers the person's other own bots in the menu", () => {
    mount([RELEASE, BUILD, WORKER]);

    fireEvent.keyDown(screen.getByTestId("message-bot-more"), {
      key: "ArrowDown",
    });

    expect(
      screen
        .getAllByTestId("message-bot-menu-item")
        .map((item) => item.getAttribute("data-chat-id")),
    ).toEqual([BUILD_ID]);
  });

  it("shows no button for a worker the task holds no record of", () => {
    mount([RELEASE, BUILD]);

    expect(screen.queryByTestId("message-bot-button")).toBeNull();
  });
});
