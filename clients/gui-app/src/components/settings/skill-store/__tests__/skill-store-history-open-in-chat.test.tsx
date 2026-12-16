import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  SkillStoreShell,
  byAgent,
  byPerson,
  findListRow,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";

/** The computer the worker's chat lives on, which the task's chat list names. */
const CHAT_HOST = "host-of-the-worker";

const chatOpening = vi.hoisted(() => ({
  asked: [] as { readonly taskId: string; readonly chatId: string }[],
}));
const routerNavigation = vi.hoisted(() => ({
  navigate: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => routerNavigation.navigate,
  useRouter: () => ({
    navigate: routerNavigation.navigate,
    history: { back: vi.fn() },
    state: { location: { state: undefined } },
  }),
  useRouterState: () => false,
}));

// Waiting for a task to open its session is the one part of opening a chat
// that needs a live task; once the task has the chat, this hands it over at
// once, and everything after it runs as the app runs it.
vi.mock("@/components/task-bots/task-panel/when-task-chat-ready", () => ({
  whenTaskChatReady: (
    taskId: string,
    chatId: string,
    act: (handle: object, chat: { readonly hostId: string }) => void,
  ) => {
    chatOpening.asked.push({ taskId, chatId });
    act({}, { hostId: CHAT_HOST });
  },
}));

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  routerNavigation.navigate.mockClear();
  chatOpening.asked.length = 0;
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

afterEach(() => {
  unmountSkillsPage();
  __resetTabNavigationControllerForTesting();
});

function shellWithAWorkersSave(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    listedSkill({
      skillId: "notes",
      shared: "v2",
      inUse: {
        version: "v2",
        name: "notes",
        description: null,
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(10),
        usedInstead: null,
      },
    }),
  ];
  shell.histories.set("notes", [
    historyVersion({
      version: "v1",
      reason: "First draft",
      by: byPerson("Dana"),
    }),
    historyVersion({
      version: "v2",
      reason: "Reworded the steps",
      by: byAgent({
        taskId: "task-7",
        chatId: "chat-worker-9",
        blockId: "block-save-3",
        name: "Reword steps",
      }),
    }),
  ]);
  for (const version of ["v1", "v2"])
    shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
  return shell;
}

describe("Open in chat on a History entry saved by an agent", () => {
  it("asks for the agent's own task and chat, and parks a jump to the block its save left there", async () => {
    mountSkillsPage(shellWithAWorkersSave(), "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await user.click(within(dialog).getByRole("tab", { name: "History" }));

    await user.click(
      await within(dialog).findByRole("button", { name: "Open in chat" }),
    );

    expect(chatOpening.asked).toEqual([
      { taskId: "task-7", chatId: "chat-worker-9" },
    ]);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(CHAT_HOST, "chat-worker-9")
      ]?.target,
    ).toEqual({ kind: "block", blockId: "block-save-3" });
  });
});
