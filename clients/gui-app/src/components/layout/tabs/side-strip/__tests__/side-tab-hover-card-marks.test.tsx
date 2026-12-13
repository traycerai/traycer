/**
 * The working agents on a task's hover card: each row keeps its status glyph
 * and wears the mark its chat has in the open task before its name.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { SideTabHoverCardBody } from "../side-tab-hover-card";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

const EPIC_ID = "epic-hover-marks";
const OWNER = "owner-1";

afterEach(() => {
  cleanup();
  coolAllEpics();
  __resetAgentActivityStoreForTests();
});

function chat(
  id: string,
  overrides: Parameters<typeof chatProjection>[1],
): ChatProjection {
  return chatProjection(id, { title: id, userId: OWNER, ...overrides });
}

function renderCard(working: ReadonlyArray<string>): void {
  __setAgentActivityStateForTests(
    { [EPIC_ID]: { working: [...working], turn: [...working] } },
    "local",
    "connected",
  );
  render(
    <SideTabHoverCardBody
      title="A task"
      epicId={EPIC_ID}
      badge={null}
      agents={{ turn: working.length, background: 0, coverage: "covered" }}
    />,
  );
}

function rowOf(name: string): HTMLElement {
  const label = within(screen.getByTestId("side-tab-hover-card-agents"))
    .getByText(name)
    .closest("li");
  if (label === null) throw new Error(`no row for ${name}`);
  return label;
}

describe("the working agents on a hover card", () => {
  it.each([
    ["bot", "bot-mark", "bot-mascot-bot-mark"],
    ["thread", "thread-mark-row", "thread-mark"],
    ["worker", "worker-mark-row", "worker-mark"],
  ])(
    "keeps a %s's status glyph and draws its mark before its name",
    (_kind, id, testId) => {
      warmEpic(EPIC_ID, [
        chat("bot-mark", { chatKind: "bot" }),
        chat("thread-mark-row", { chatKind: "thread", threadOf: "bot-mark" }),
        chat("worker-mark-row", { chatKind: "agent", parentId: "bot-mark" }),
      ]);
      renderCard([id]);

      const row = rowOf(id);
      const glyph = row.querySelector("[data-status-glyph]");
      const mark = within(row).getByTestId(testId);
      const name = row.querySelector(".header-tab-title-text");
      expect(glyph).not.toBeNull();
      expect(name).not.toBeNull();
      expect(
        glyph?.compareDocumentPosition(mark) ===
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(true);
      expect(
        mark.compareDocumentPosition(name as Node) ===
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(true);
    },
  );

  it("draws no mark for a chat the task does not place, keeping glyph and name", () => {
    warmEpic(EPIC_ID, [chat("orphan", { parentId: "not-yet" })]);
    renderCard(["orphan"]);

    const row = rowOf("orphan");
    expect(row.querySelector("[data-status-glyph]")).not.toBeNull();
    expect(row.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(row.querySelector('[data-testid="thread-mark"]')).toBeNull();
    expect(row.querySelector('[data-testid="worker-mark"]')).toBeNull();
  });
});
