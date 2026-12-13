/**
 * What an active-agent row draws before its title: its activity dot, then the
 * mark its chat wears in the task the panel sits in.
 */
import type { ReactNode } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentStopList } from "@/components/chat/chat-agent-stop-list";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: vi.fn() }),
}));
vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: () => null,
}));

const EPIC_ID = "epic-stop-list-marks";
const HOST_ID = "host-a";
const OWNER = "owner-1";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function row(id: string, activity: AgentRow["activity"]): AgentRow {
  return { id, title: `title-${id}`, activity, hostId: HOST_ID };
}

function chat(id: string, overrides: Parameters<typeof chatProjection>[1]) {
  return chatProjection(id, {
    title: id,
    userId: OWNER,
    hostId: HOST_ID,
    ...overrides,
  });
}

function renderList(
  self: AgentRow,
  descendants: ReadonlyArray<AgentRow>,
): void {
  warmEpic(EPIC_ID, [
    chat("bot-a", { chatKind: "bot" }),
    chat("thread-a", { chatKind: "thread", threadOf: "bot-a" }),
    chat("worker-a", { chatKind: "agent", parentId: "bot-a" }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  }
  render(
    <AgentStopList
      epicId={EPIC_ID}
      viewTabId="tab-1"
      self={self}
      descendants={descendants}
    />,
    { wrapper: Session },
  );
}

function rowButton(id: string): HTMLElement {
  return screen.getByRole("button", { name: `Open title-${id}` });
}

describe("an active agent's row", () => {
  it.each([
    ["bot-a", "bot-mascot-bot-a"],
    ["thread-a", "thread-mark"],
    ["worker-a", "worker-mark"],
  ])(
    "keeps its activity dot and draws %s's mark before its title",
    (id, testId) => {
      renderList(row("self", "turn"), [row(id, "background")]);
      const button = rowButton(id);
      const dot = within(button).getByTestId(
        `active-agent-background-activity-${id}`,
      );
      const mark = within(button).getByTestId(testId);
      const title = within(button).getByText(`title-${id}`);
      expect(
        dot.compareDocumentPosition(mark) === Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(true);
      expect(
        mark.compareDocumentPosition(title) ===
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(true);
    },
  );

  it("keeps the spinner of a running agent before its mark", () => {
    renderList(row("bot-a", "turn"), []);
    const button = rowButton("bot-a");
    const spinner = button.querySelector('span[aria-hidden="true"].font-mono');
    expect(spinner).not.toBeNull();
    const mark = within(button).getByTestId("bot-mascot-bot-a");
    expect(
      spinner?.compareDocumentPosition(mark) ===
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(true);
  });

  it("draws no mark for an agent the task does not place, keeping its dot and title", () => {
    renderList(row("bot-a", "turn"), [row("stranger", "background")]);
    const button = rowButton("stranger");
    expect(
      within(button).getByTestId("active-agent-background-activity-stranger"),
    ).not.toBeNull();
    expect(button.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(button.querySelector('[data-testid="thread-mark"]')).toBeNull();
    expect(button.querySelector('[data-testid="worker-mark"]')).toBeNull();
    expect(within(button).getByText("title-stranger")).not.toBeNull();
  });
});
