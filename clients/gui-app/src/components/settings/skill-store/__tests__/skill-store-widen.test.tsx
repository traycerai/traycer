import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  SkillStoreShell,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const SKILL_MD = [
  "---",
  "name: notes",
  "description: Keeps the notes.",
  "---",
  "# Writing notes",
  "Short sentences only.",
  "",
].join("\n");

const IN_USE = {
  version: "v1",
  name: "notes",
  description: "Keeps the notes.",
  places: [{ kind: "environment" as const }],
  changedAt: minutesAgo(10),
  usedInstead: null,
};

const WIDER = [
  { kind: "factory" as const, taskId: "task-1", name: "Release plan" },
  { kind: "environment" as const },
  { kind: "all_users" as const },
];

function page(wider?: readonly (typeof WIDER)[number][]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    listedSkill({
      skillId: "notes",
      shared: "v1",
      inUse: IN_USE,
    }),
  ];
  shell.addVersion("v1", { "SKILL.md": SKILL_MD }, wider ? { wider } : {});
  shell.histories.set("notes", []);
  mountSkillsPage(shell, "team", "admin");
  return shell;
}

async function openNotes(): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(await findListRow("notes"));
  const dialog = await screen.findByRole("dialog", { name: "notes" });
  expect(
    await within(dialog).findByRole("heading", { name: "Writing notes" }),
  ).toBeTruthy();
  return dialog;
}

describe("the place chip and a version's choices", () => {
  it("stays a plain chip when the version answer has no wider places", async () => {
    page();
    const dialog = await openNotes();

    expect(within(dialog).getByText("Team")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Team" })).toBeNull();
  });

  it("stays a plain chip when the version answer offers no choice", async () => {
    page([]);
    const dialog = await openNotes();

    expect(within(dialog).queryByRole("button", { name: "Team" })).toBeNull();
  });

  it("lists the version's choices, task first, and asks in the words of the one picked", async () => {
    const shell = page(WIDER);
    const user = userEvent.setup();
    const dialog = await openNotes();

    await user.click(within(dialog).getByRole("button", { name: "Team" }));
    const items = await screen.findAllByRole("menuitem");

    expect(items.map((item) => item.textContent)).toEqual([
      "Release planTask",
      "Team",
      "Everywhere",
    ]);

    await user.click(items[0]);
    const question = await screen.findByRole("dialog", {
      name: "Widen notes to Release plan?",
    });

    expect(
      within(question).getByText(
        "Every agent in the task Release plan gets it. Only an agent can narrow it again.",
      ),
    ).toBeTruthy();

    await user.click(within(question).getByRole("button", { name: "Cancel" }));

    expect(
      screen.queryByRole("dialog", { name: "Widen notes to Release plan?" }),
    ).toBeNull();
    expect(shell.writes()).toEqual([]);
    expect(screen.getByRole("dialog", { name: "notes" })).toBeTruthy();
  });

  it("sends the base held when the choice was made, and says the skill changed when that write is stale", async () => {
    const shell = page(WIDER);
    const user = userEvent.setup();
    const dialog = await openNotes();
    await user.click(within(dialog).getByRole("button", { name: "Team" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Everywhere" }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Widen notes to Everywhere?",
    });
    // The list moves on to a newer shared version. The question keeps the base it captured.
    shell.skills = [
      listedSkill({
        skillId: "notes",
        shared: "v2",
        inUse: { ...IN_USE, version: "v2" },
      }),
    ];
    shell.addVersion("v2", { "SKILL.md": SKILL_MD }, {});
    shell.onWrite = () => ({
      status: 409,
      body: { outcome: "stale", skillId: "notes", version: "v2" },
    });

    fireEvent(window, new Event("focus"));
    await waitFor(() => {
      expect(
        shell.callsTo("version").some((call) => call.body.version === "v2"),
      ).toBe(true);
    });

    await user.click(within(question).getByRole("button", { name: "Widen" }));

    await findNotice("This changed while you were looking.");
    expect(shell.writes()).toEqual([
      {
        kind: "place",
        skillId: "notes",
        base: "v1",
        to: { kind: "all_users" },
        reason: "Widened",
      },
    ]);
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Widen notes to Everywhere?" }),
      ).toBeNull();
    });
    expect(screen.getByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(noticeIsShown("Widened")).toBe(false);
  });
});
