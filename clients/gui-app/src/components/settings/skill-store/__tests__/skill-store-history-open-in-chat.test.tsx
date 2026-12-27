import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  chatProjection,
  coolAllEpics,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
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

/** The computer the worker's chat lives on, as the task's chat list names it. */
const OWNER_HOST = "host-of-the-worker";
/** The computer serving the task, which holds a published copy of the chat. */
const SESSION_HOST = "host-serving-the-task";
const TASK_ID = "task-7";
const CHAT_ID = "chat-worker-9";
const BLOCK_ID = "block-save-3";

const chatOpening = vi.hoisted(() => ({
  waitedFor: [] as { readonly taskId: string; readonly chatId: string }[],
  opened: [] as { readonly taskId: string; readonly chatId: string }[],
  /** Whether the task can open the chat, as its session holds it. */
  taskOpensIt: true,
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

// The task is open and holds the chat. The two calls that wait for its session
// and open the chat there are stood in: the wait hands over the chat as the
// task's list holds it (its owner and the computer serving the task), and the
// open answers whether the task's session took it. The tile the chat opens as,
// and the jump parked for it, are the app's own.
vi.mock("@/components/task-bots/task-panel/when-task-chat-ready", () => ({
  whenTaskChatReady: (
    taskId: string,
    chatId: string,
    act: (
      handle: { readonly hostId: string },
      chat: {
        readonly title: string;
        readonly hostId: string;
        readonly userId: string;
      },
    ) => void,
  ) => {
    chatOpening.waitedFor.push({ taskId, chatId });
    act(
      { hostId: SESSION_HOST },
      { title: "Reword steps", hostId: OWNER_HOST, userId: "user-owner" },
    );
  },
}));

vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  openTaskChat: (taskId: string, chatId: string): boolean => {
    chatOpening.opened.push({ taskId, chatId });
    return chatOpening.taskOpensIt;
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
  chatOpening.waitedFor.length = 0;
  chatOpening.opened.length = 0;
  chatOpening.taskOpensIt = true;
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  warmEpicAtHost(
    TASK_ID,
    [chatProjection(CHAT_ID, { hostId: OWNER_HOST, userId: "user-owner" })],
    SESSION_HOST,
  );
});

afterEach(() => {
  unmountSkillsPage();
  __resetTabNavigationControllerForTesting();
  resetHostOlderThanDataRefusalsForTests();
  coolAllEpics();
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
        taskId: TASK_ID,
        chatId: CHAT_ID,
        blockId: BLOCK_ID,
        name: "Reword steps",
      }),
    }),
  ]);
  for (const version of ["v1", "v2"])
    shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
  return shell;
}

async function pressOpenInChat(user: UserEvent): Promise<void> {
  mountSkillsPage(shellWithAWorkersSave(), "team", "admin");
  await user.click(await findListRow("notes"));
  const dialog = await screen.findByRole("dialog", { name: "notes" });
  await user.click(within(dialog).getByRole("tab", { name: "History" }));
  await user.click(
    await within(dialog).findByRole("button", { name: "Open in chat" }),
  );
}

/** Every jump parked, by the chat and host it is parked under. */
function parkedJumps(): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(useChatTranscriptJumpStore.getState().requestsByChatId).map(
      ([key, request]) => [key, request?.target],
    ),
  );
}

describe("Open in chat on a History entry saved by an agent", () => {
  it("waits for the agent's task to hold the chat, opens that chat as the task opens it, and parks a jump to the block of the save on the computer that owns it", async () => {
    await pressOpenInChat(userEvent.setup());

    expect(chatOpening.waitedFor).toEqual([
      { taskId: TASK_ID, chatId: CHAT_ID },
    ]);
    expect(chatOpening.opened).toEqual([{ taskId: TASK_ID, chatId: CHAT_ID }]);
    expect(parkedJumps()).toEqual({
      [chatTranscriptJumpKey(OWNER_HOST, CHAT_ID)]: {
        kind: "block",
        blockId: BLOCK_ID,
      },
    });
  });

  it("parks the jump on the computer serving the task when the owner refuses the task's store, so the chat opens as its published copy", async () => {
    recordHostOlderThanDataRefusal({
      hostId: OWNER_HOST,
      epicId: TASK_ID,
      hostVersion: null,
      now: Date.now(),
    });

    await pressOpenInChat(userEvent.setup());

    expect(chatOpening.opened).toEqual([{ taskId: TASK_ID, chatId: CHAT_ID }]);
    expect(parkedJumps()).toEqual({
      [chatTranscriptJumpKey(SESSION_HOST, CHAT_ID)]: {
        kind: "block",
        blockId: BLOCK_ID,
      },
    });
  });

  it("parks no jump when the task cannot open the chat", async () => {
    chatOpening.taskOpensIt = false;

    await pressOpenInChat(userEvent.setup());

    expect(chatOpening.opened).toEqual([{ taskId: TASK_ID, chatId: CHAT_ID }]);
    expect(parkedJumps()).toEqual({});
  });
});
