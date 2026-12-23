import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import {
  HOST_ID,
  OWNER_KEY,
  createReferenceHostClient,
  referencedAgent,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { LocatedAgentReferenceChip } from "@/components/chat/located-agent-reference-chip";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

const located = vi.hoisted(() => ({ agent: null as ReferencedAgent | null }));

// The host's answer is not under test: the chip draws the agent it is given.
vi.mock("@/hooks/agent/use-agent-reference-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-agent-reference-query")
  >()),
  useAgentReferenceQuery: () => ({
    isEnabled: true,
    isError: false,
    data:
      located.agent === null
        ? { result: { match: "none" } }
        : { result: { match: "agent", agent: located.agent } },
  }),
}));
vi.mock("@/components/chat/use-agent-address-open", () => ({
  useAgentAddressOpen: () => () => undefined,
}));

const SURROUNDING_EPIC = "epic-located-surrounding";
const OTHER_EPIC = "epic-located-other";
const CLOSED_EPIC = "epic-located-closed";
const FALLBACK_TESTID = "located-fallback";

beforeEach(() => {
  located.agent = null;
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function openTasks(): void {
  for (const epicId of [SURROUNDING_EPIC, OTHER_EPIC]) {
    warmEpic(epicId, [
      chatProjection("bot", {
        chatKind: "bot",
        userId: OWNER_KEY,
        hostId: HOST_ID,
      }),
      chatProjection("thread", {
        chatKind: "thread",
        threadOf: "bot",
        userId: OWNER_KEY,
        hostId: HOST_ID,
      }),
      chatProjection("worker", {
        chatKind: "agent",
        parentId: "bot",
        userId: OWNER_KEY,
        hostId: HOST_ID,
      }),
    ]);
  }
}

function renderChip(agent: Parameters<typeof referencedAgent>[0]) {
  located.agent = referencedAgent({ title: "Located agent", ...agent });
  const queryClient = new QueryClient();
  const session = __getOpenEpicRegistryForTests().peek(SURROUNDING_EPIC);
  function Providers(props: { readonly children: ReactNode }): ReactNode {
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
    <LocatedAgentReferenceChip
      publicId="0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
      hostClient={createReferenceHostClient(vi.fn(), HOST_ID)}
      fallback={<span data-testid={FALLBACK_TESTID} />}
    />,
    { wrapper: Providers },
  );
}

function expectDefaultIcon(): void {
  expect(screen.queryByTestId(FALLBACK_TESTID)).toBeNull();
  expect(document.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  expect(screen.queryByTestId("thread-mark")).toBeNull();
  expect(screen.queryByTestId("worker-mark")).toBeNull();
  expect(
    screen.getByRole("button").querySelector("svg.lucide-message-square"),
  ).not.toBeNull();
}

describe.each([
  ["the surrounding open task", SURROUNDING_EPIC],
  ["another task open in this window", OTHER_EPIC],
])("a located agent chip of %s", (_name, taskId) => {
  it("draws a bot's mascot", () => {
    openTasks();
    renderChip({ taskId, chatId: "bot" });
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
  });

  it("draws a thread's mark", () => {
    openTasks();
    renderChip({ taskId, chatId: "thread" });
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
  });

  it("draws a worker's mark", () => {
    openTasks();
    renderChip({ taskId, chatId: "worker" });
    expect(screen.queryByTestId("worker-mark")).not.toBeNull();
  });
});

describe("a located agent chip with no mark to draw", () => {
  it("keeps the default icon for a task not open in this window", () => {
    openTasks();
    renderChip({ taskId: CLOSED_EPIC, chatId: "bot" });
    expectDefaultIcon();
  });

  it("keeps the default icon when the owner is not the record's owner", () => {
    openTasks();
    renderChip({ taskId: OTHER_EPIC, chatId: "bot", ownerUserId: "other" });
    expectDefaultIcon();
  });

  it("keeps the default icon when the owner's host is not the record's host", () => {
    openTasks();
    renderChip({
      taskId: OTHER_EPIC,
      chatId: "bot",
      ownerHostId: "other-host",
    });
    expectDefaultIcon();
  });
});
