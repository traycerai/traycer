import * as fixture from "./task-panel-bots-list-fixtures";
import { act, cleanup, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { setCloudChats } from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { revealChatInTaskPanel } from "../task-panel-reveal";

describe("a reveal in the Bots panel", () => {
  it("highlights the task's own bot, not a teammate's worker with the same chat id", () => {
    const TB = fixture.cloudRow({ chatId: "tb", kind: "bot", parentId: null });
    const SAME_ID = fixture.cloudRow({
      chatId: "botB",
      kind: "agent",
      parentId: "tb",
    });
    setCloudChats([TB, SAME_ID]);
    fixture.testState.teammates = [fixture.teammateBot(TB)];
    fixture.mount(fixture.SEED);
    const handle = __getOpenEpicRegistryForTests().peek(fixture.EPIC_ID);
    if (handle === null) throw new Error(`${fixture.EPIC_ID} is not warm`);

    act(() => {
      revealChatInTaskPanel(handle, fixture.tabId, "botB");
    });

    const highlighted = document.querySelectorAll(
      '[data-sidebar-reveal-highlighted="true"]',
    );
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0].getAttribute("data-sidebar-node-id")).toBe("botB");
    expect(highlighted[0].getAttribute("data-testid")).toBe(
      "task-panel-bot-row",
    );
  });
});

describe("a bot's row reads what happens under it, with Show archived off and on", () => {
  describe.each([
    ["off", false],
    ["on", true],
  ] as const)("with Show archived %s", (_name, archivedShown) => {
    beforeEach(() => {
      if (archivedShown) fixture.setShowArchived(true);
    });

    it("says Working, with no count, while a worker of a thread of the bot is in a turn", () => {
      fixture.mount(fixture.SEED);
      fixture.setWorking(["w3"]);

      const row = fixture.botRow("botA");
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Working",
      );
      expect(row.textContent).not.toMatch(/worker/i);
      expect(
        within(row).queryByRole("button", { name: /workers|open bot/i }),
      ).toBeNull();
      expect(
        within(fixture.botRow("botB")).getByTestId("bot-activity-word")
          .textContent,
      ).toMatch(/^Idle/);
    });

    it("says Waiting while a worker only works in the background", () => {
      fixture.mount(fixture.SEED);
      fixture.setBackground(["w2x"]);

      const marks = within(fixture.botRow("botA")).getByTestId(
        "bot-state-marks",
      );
      expect(marks.getAttribute("data-bot-activity")).toBe("waiting");
      expect(marks.querySelector(".working-dots")).toBeNull();
      expect(within(marks).getByTestId("bot-activity-word").textContent).toBe(
        "Waiting",
      );
    });

    it("says Failed beside Working for a failed thread of a bot that works", () => {
      fixture.testState.unreadFailures = new Set(["th1"]);
      fixture.mount(fixture.SEED);
      fixture.setWorking(["w1"]);

      const row = fixture.botRow("botA");
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Working",
      );
      expect(fixture.failedChipsOn(row)).toBe(1);
    });

    it.each([
      ["directly under the bot", "w1"],
      ["under a thread of the bot", "w3"],
      ["under another worker", "w2x"],
    ])("says Failed on a bot's row for a failed worker %s", (_where, id) => {
      fixture.testState.unreadFailures = new Set([id]);
      fixture.mount(fixture.SEED);

      expect(fixture.failedChipsOn(fixture.botRow("botA"))).toBe(1);
      expect(fixture.failedChipsOn(fixture.botRow("botB"))).toBe(0);
    });

    it("says no Failed on a bot's row for an archived worker's failure", () => {
      fixture.testState.unreadFailures = new Set(["aw"]);
      fixture.mount([
        ...fixture.SEED,
        fixture.archived(fixture.worker("aw", "botA", 100)),
      ]);

      expect(fixture.failedChipsOn(fixture.botRow("botA"))).toBe(0);
      fixture.noWorkerIsDrawn();
    });
  });

  it("says no Failed on a bot's row once the worker's failure is read", () => {
    fixture.testState.unreadFailures = new Set(["w1"]);
    fixture.mount(fixture.SEED);
    expect(fixture.failedChipsOn(fixture.botRow("botA"))).toBe(1);
    cleanup();

    fixture.testState.unreadFailures = new Set();
    fixture.mount(fixture.SEED);
    expect(fixture.failedChipsOn(fixture.botRow("botA"))).toBe(0);
  });

  it("gives an archived bot's row its threads and no worker count", () => {
    fixture.setShowArchived(true);
    fixture.mount([
      ...fixture.SEED,
      fixture.archived(fixture.bot("botZ", 50)),
      fixture.archived(fixture.worker("zw", "botZ", 40)),
      fixture.archived(fixture.worker("zw2", "botZ", 30)),
      fixture.archived(fixture.thread("zt", "botZ", 20)),
    ]);

    const row = screen.getByTestId("task-panel-archived-bot-row");
    expect(row.textContent).toContain("1 thread");
    expect(row.textContent).not.toMatch(/worker/i);
  });
});
