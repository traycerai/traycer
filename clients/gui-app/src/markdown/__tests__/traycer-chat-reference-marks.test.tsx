import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TraycerChatReference } from "@/markdown/components/traycer-chat-reference";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

// Opening the chat is not under test.
vi.mock("@/markdown/components/use-traycer-reference-open", () => ({
  useTraycerReferenceOpenHandler: () => ({
    onOpen: () => undefined,
    sameEpicNodeRef: null,
  }),
}));

// A task this window has not opened is looked up, and nothing answers.
vi.mock("@/hooks/chats/use-epic-chat-title-query", () => ({
  useEpicChatTitleQuery: () => ({ data: { chat: null } }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => ({}),
}));

const SAME_EPIC = "epic-chat-marks-same";
const OTHER_EPIC = "epic-chat-marks-other";
const CLOSED_EPIC = "epic-chat-marks-closed";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function openTasks(): void {
  for (const epicId of [SAME_EPIC, OTHER_EPIC]) {
    warmEpic(epicId, [
      chatProjection("bot", { chatKind: "bot", title: "Helper" }),
      chatProjection("thread", { chatKind: "thread", threadOf: "bot" }),
      chatProjection("worker", { chatKind: "agent", parentId: "bot" }),
    ]);
  }
}

function renderChip(epicId: string, chatId: string): void {
  const queryClient = new QueryClient();
  function Providers(props: { readonly children: ReactNode }): ReactNode {
    const session = __getOpenEpicRegistryForTests().peek(SAME_EPIC);
    return (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <EpicSessionContext.Provider value={session}>
            {props.children}
          </EpicSessionContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    );
  }
  render(
    <TraycerChatReference data-epic-id={epicId} data-chat-id={chatId}>
      written label
    </TraycerChatReference>,
    { wrapper: Providers },
  );
}

function expectNoMark(): void {
  expect(document.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  expect(screen.queryByTestId("thread-mark")).toBeNull();
  expect(screen.queryByTestId("worker-mark")).toBeNull();
  expect(
    screen.getByRole("button").querySelector("svg.lucide-message-square"),
  ).not.toBeNull();
}

describe.each([
  ["the surrounding open task", SAME_EPIC],
  ["another task open in this window", OTHER_EPIC],
])("a <traycer-chat> chip of %s", (_name, epicId) => {
  it("draws a bot's mascot", () => {
    openTasks();
    renderChip(epicId, "bot");
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
  });

  it("draws a thread's mark", () => {
    openTasks();
    renderChip(epicId, "thread");
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
  });

  it("draws a worker's mark", () => {
    openTasks();
    renderChip(epicId, "worker");
    expect(screen.queryByTestId("worker-mark")).not.toBeNull();
  });
});

describe("a <traycer-chat> chip of a task not open in this window", () => {
  it("keeps the default chat icon", () => {
    openTasks();
    renderChip(CLOSED_EPIC, "bot");
    expectNoMark();
  });
});
