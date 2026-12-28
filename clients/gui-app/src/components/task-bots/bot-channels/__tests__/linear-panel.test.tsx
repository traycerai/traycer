/**
 * What "Linear settings" opens in a bot's Channels. Over the fake connector
 * server.
 */
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  BOT,
  EDITABLE,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ADDED,
  ENGINEERING,
  ISSUE,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import { openBotListening } from "@/components/task-bots/bot-settings-dialog-store";
import {
  chooseOption,
  openCombobox,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { show, openPanel, rowsOf } from "./linear-row-support";

describe("Linear's panel", () => {
  it("says, with nothing set, who hears what, then Teams, then who can message", async () => {
    const user = userEvent.setup();
    await show(ADDED, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual(["Mentions and repliesReviewer"]);
    const list = within(panel).getByRole("list", { name: "What it hears" });
    const teams = within(panel).getByRole("button", {
      name: "Teams All teams",
    });
    const people = within(panel).getByRole("heading", {
      name: "Who can message",
    });
    expect(list.compareDocumentPosition(teams)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(teams.compareDocumentPosition(people)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(panel.textContent).not.toContain("In no channels yet");
    expect(panel.textContent).not.toContain("Everywhere");
  });

  it("names a team and an issue, their receivers and levels", async () => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: [ENGINEERING, ISSUE] }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual([
      "EngineeringIssue triage · 12 todayAll comments",
      "ENG-42 Checkout fails on expired cardsIts own threadEvery reply",
      "Everywhere elseReviewer · Mentions and replies",
    ]);
  });

  it.each([{ how: "set" as const }, { how: "asked" as const }])(
    "names nobody under a team or an issue whose level was $how",
    async ({ how }) => {
      const user = userEvent.setup();
      const setBy = { how, name: "Ana" };
      await show(
        {
          ...ADDED,
          rows: [
            { ...ENGINEERING, setBy },
            { ...ISSUE, setBy },
          ],
        },
        EDITABLE,
      );
      const panel = await openPanel(user);

      expect(rowsOf(panel)).toEqual([
        "EngineeringIssue triage · 12 todayAll comments",
        "ENG-42 Checkout fails on expired cardsIts own threadEvery reply",
        "Everywhere elseReviewer · Mentions and replies",
      ]);
    },
  );

  it.each([
    {
      shows: "that there were more posts",
      row: { ...ENGINEERING, posts: { count: 12, more: true } },
      text: "12+ today",
    },
    {
      shows: "an issue without a title",
      row: { ...ISSUE, name: "" },
      text: "An issue",
    },
  ])("says $shows", async ({ row, text }) => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: [row] }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)[0]).toContain(text);
  });

  it.each([
    {
      name: "Engineering",
      choices: ["All comments", "Mentions and replies"],
      picked: "Mentions and replies",
      row: ENGINEERING,
      level: "mentions",
    },
    {
      name: ISSUE.name,
      choices: ["All comments", "Every reply", "Mentions only"],
      picked: "Mentions only",
      row: ISSUE,
      level: "mentions",
    },
  ])(
    "saves the level picked for $name against the row it read",
    async ({ name, choices, picked, row, level }) => {
      const user = userEvent.setup();
      const { server } = await show({ ...ADDED, rows: [row] }, EDITABLE);
      await openPanel(user);

      openCombobox(`What it hears in ${name}`);
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(choices);
      chooseOption(picked);

      await waitFor(() =>
        expect(opsOf(server, "places.update")).toMatchObject([
          {
            write: {
              place: row.place,
              thread: row.thread,
              level,
              updatedAt: row.updatedAt,
            },
          },
        ]),
      );
    },
  );

  it("opens on a server without the list", async () => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: null }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual(["Mentions and repliesReviewer"]);
    expect(
      within(panel).getByRole("button", { name: "Teams All teams" }),
    ).not.toBeNull();
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it.each([
    {
      how: "Escape",
      close: (user: UserEvent) => user.keyboard("{Escape}"),
    },
    {
      how: "a press beside it",
      close: (user: UserEvent) =>
        user.click(screen.getByRole("heading", { name: "Who can message" })),
    },
  ])("stays open when $how closes the team list", async ({ close }) => {
    const user = userEvent.setup();
    await show(ADDED, EDITABLE);
    const panel = await openPanel(user);
    await user.click(
      within(panel).getByRole("button", { name: "Teams All teams" }),
    );
    await screen.findByRole("dialog", { name: "Teams" });

    await close(user);

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Teams" })).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "Linear" })).not.toBeNull();
  });

  it("is open when the bot's settings were opened for Linear", async () => {
    openBotListening(BOT.taskId, BOT.botChatId, "linear", document.body);

    await show(ADDED, EDITABLE);

    expect(
      await screen.findByRole("dialog", { name: "Linear" }),
    ).not.toBeNull();
  });
});
