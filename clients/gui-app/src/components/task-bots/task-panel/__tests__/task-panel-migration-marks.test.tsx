/**
 * Which rows of the task panel's Bots list carry a chat migration reason, and
 * which of them still offer New thread: the real bots model and the real Bots
 * tab over a real open-epic store. What a press and the keyboard reach on a
 * marked row is `task-panel-bot-row.spec.ts`, in Chrome.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { useOpenTaskBots } from "../use-task-bots";

const freshThreads = vi.hoisted(() => ({ startedFor: [] as string[] }));

vi.mock("@/lib/bots-in-tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bots-in-tasks")>()),
  startFreshThread: (_taskId: string, botChatId: string) => {
    freshThreads.startedFor.push(botChatId);
  },
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-migration-marks";
const HOST = "host-a";
const OWNER = "owner-1";

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

function named(chatId: string) {
  return { ownerUserId: OWNER, chatId };
}

/** A chat of the task with no stated kind, top-level unless parented. */
function kindless(
  id: string,
  overrides: { readonly parentId?: string; readonly hostId?: string },
) {
  return chatProjection(id, {
    title: id,
    userId: OWNER,
    hostId: HOST,
    ...overrides,
  });
}

function warmTask(): void {
  warmEpic(EPIC_ID, [
    kindless("unchecked", {}),
    kindless("updating", {}),
    kindless("exempt", {}),
    kindless("elsewhere", { hostId: "host-b" }),
    kindless("set-aside", {}),
    kindless("nested", { parentId: "unchecked" }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  recordNegotiatedHostManifest(HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
  recordNegotiatedHostManifest("host-b", {
    "epic.createChat": { major: 1, minor: 6 },
  });
}

function setResult(result: Partial<ChatMigrationResult>): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

/** Every chat's own host has labelled it: a bot, or an agent under a parent. */
function stateEveryKind(): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  const { chats } = handle.store.getState();
  act(() => {
    handle.store.setState({
      chats: {
        ...chats,
        byId: Object.fromEntries(
          Object.entries(chats.byId).map(([id, chat]) => [
            id,
            { ...chat, chatKind: chat.parentId === null ? "bot" : "agent" },
          ]),
        ),
      },
    });
  });
}

const HELD: Partial<ChatMigrationResult> = {
  kindlessAreUpdating: true,
  exemptChatIds: [named("exempt")],
  uncheckedChatIds: [named("unchecked"), named("nested")],
  setAsideChatIds: [named("set-aside")],
};

function BotsTab(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId="tab-1"
      sessionHostId={HOST}
      bots={bots}
      frontBotId={null}
    />
  );
}

function renderBotsTab(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext
          value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
        >
          <BotsTab />
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function rows(): HTMLElement[] {
  return screen.getAllByTestId("task-panel-bot-row");
}

function rowOf(chatId: string): HTMLElement {
  const row = rows().find((entry) => entry.dataset.chatId === chatId);
  if (row === undefined) throw new Error(`no row for ${chatId}`);
  return row;
}

function marks(): Readonly<Record<string, string | undefined>> {
  return Object.fromEntries(
    rows().map((row) => [row.dataset.chatId ?? "", row.dataset.chatPowers]),
  );
}

function offersNewThread(chatId: string): boolean {
  return (
    within(rowOf(chatId)).queryByRole("button", { name: "New thread" }) !== null
  );
}

beforeEach(() => {
  freshThreads.startedFor = [];
  warmTask();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("the task panel's Bots list while chats carry a reason", () => {
  it("marks each top-level kind-less chat where it already lists it: with its reason, or not ready on another computer, and open only when exempt", () => {
    renderBotsTab();
    setResult(HELD);

    expect(marks()).toEqual({
      unchecked: "unchecked",
      updating: "updating",
      exempt: "full",
      elsewhere: "unknown",
      "set-aside": "set-aside",
    });
    expect(
      within(rowOf("elsewhere")).getByText("Not ready yet"),
    ).not.toBeNull();
    expect(
      within(rowOf("unchecked")).getByText("Couldn't be checked"),
    ).not.toBeNull();
    expect(
      within(rowOf("updating")).getByText("Read-only until updated"),
    ).not.toBeNull();
    expect(
      within(rowOf("set-aside")).getByText("Couldn't be updated"),
    ).not.toBeNull();
  });

  it("drops a row's mark once its own host states its kind", () => {
    renderBotsTab();
    setResult(HELD);

    stateEveryKind();
    setResult({});

    expect(Object.values(marks())).toEqual([
      "full",
      "full",
      "full",
      "full",
      "full",
    ]);
    expect(screen.queryByText("Read-only until updated")).toBeNull();
    expect(offersNewThread("set-aside")).toBe(true);
  });

  it("still offers New thread under a top-level chat that could not be checked", () => {
    renderBotsTab();
    setResult(HELD);

    fireEvent.click(
      within(rowOf("unchecked")).getByRole("button", { name: "New thread" }),
    );

    expect(freshThreads.startedFor).toEqual(["unchecked"]);
  });

  it("offers no New thread for a nested unchecked chat, which has no row, or for a set-aside one", () => {
    renderBotsTab();
    setResult(HELD);

    expect(rows().map((row) => row.dataset.chatId)).not.toContain("nested");
    expect(offersNewThread("set-aside")).toBe(false);
  });
});
