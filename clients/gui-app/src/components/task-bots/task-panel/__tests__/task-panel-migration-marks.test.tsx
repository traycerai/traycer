/**
 * Which rows of the task panel's Bots list carry a chat migration reason, and
 * which of them still offer New thread: the real bots model and the real Bots
 * tab over a real open-epic store. What a press and the keyboard reach on a
 * marked row is `task-panel-bot-row.spec.ts`, in Chrome.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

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
  taskPanelLayout.reset();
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

  it("offers no New thread under a top-level chat that could not be checked, and offers it once the chat is a stated bot", () => {
    renderBotsTab();
    setResult(HELD);

    expect(offersNewThread("unchecked")).toBe(false);

    setResult({});
    stateEveryKind();

    expect(offersNewThread("unchecked")).toBe(true);
  });

  it("offers no New thread for a nested unchecked chat, which has no row, or for a set-aside one", () => {
    renderBotsTab();
    setResult(HELD);

    expect(rows().map((row) => row.dataset.chatId)).not.toContain("nested");
    expect(offersNewThread("set-aside")).toBe(false);
  });
});

describe("the task panel's set-aside bot row keeps its Report in view", () => {
  /** The row's actions span: the controls pinned to its end. */
  function actionsOf(chatId: string): HTMLElement {
    const span = rowOf(chatId).querySelector<HTMLElement>(
      'span[class*="end-1.5"]',
    );
    if (span === null) throw new Error(`no actions on ${chatId}`);
    return span;
  }

  /** The column holding the row's title and line, which makes room for them. */
  function textColumnOf(chatId: string): HTMLElement {
    const column = rowOf(chatId).querySelector<HTMLElement>(
      'div[class*="flex-col"][class*="gap-px"]',
    );
    if (column === null) throw new Error(`no text column on ${chatId}`);
    return column;
  }

  it("shows the actions at full opacity with no hover or focus, and reserves one icon's room at once though the task starts threads", () => {
    renderBotsTab();
    setResult(HELD);

    const actions = actionsOf("set-aside");
    expect(actions.className).toContain("opacity-100");
    expect(actions.className).not.toContain("opacity-0");
    expect(actions.className).not.toContain("group-hover/bot:opacity-100");
    // Room for the controls with no hover to ask for it.
    const reserved = textColumnOf("set-aside").className.split(" ");
    expect(reserved).toContain("pe-7");
    expect(reserved).not.toContain("pe-14");
    expect(reserved.some((name) => name.startsWith("group-"))).toBe(false);
  });

  it("reserves one icon's room where the host starts no threads", () => {
    resetNegotiatedManifests();
    renderBotsTab();
    setResult(HELD);

    const reserved = textColumnOf("set-aside").className.split(" ");
    expect(reserved).toContain("pe-7");
    expect(reserved.some((name) => name.startsWith("group-"))).toBe(false);
    expect(actionsOf("set-aside").className).toContain("opacity-100");
  });

  it("leaves another bot row's actions hover-only, as before", () => {
    renderBotsTab();
    setResult(HELD);

    for (const chatId of ["unchecked", "updating"]) {
      const actions = actionsOf(chatId);
      expect(actions.className).toContain("opacity-0");
      expect(actions.className).toContain("group-hover/bot:opacity-100");
      expect(actions.className).toContain("group-focus-within/bot:opacity-100");
      // Room for the gear alone: neither row offers New thread while it is
      // being updated or could not be checked.
      expect(textColumnOf(chatId).className).toContain("group-hover/bot:pe-7");
    }
  });
});
