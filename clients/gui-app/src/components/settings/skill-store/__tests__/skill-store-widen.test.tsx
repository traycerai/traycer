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
  waitingChange,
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
};

const WIDER = [
  { kind: "factory" as const, taskId: "task-1", name: "Release plan" },
  { kind: "environment" as const },
  { kind: "all_users" as const },
];

/** `wider` undefined: a version answer from before the field. */
function page(
  wider: readonly (typeof WIDER)[number][] | undefined,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    listedSkill({
      skillId: "notes",
      shared: "v1",
      inUse: IN_USE,
    }),
  ];
  shell.addVersion(
    "v1",
    { "SKILL.md": SKILL_MD },
    wider === undefined ? {} : { wider },
  );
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
    page(undefined);
    const dialog = await openNotes();

    expect(within(dialog).getByText("All of Acme")).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "All of Acme" }),
    ).toBeNull();
  });

  it("stays a plain chip when the version answer offers no choice", async () => {
    page([]);
    const dialog = await openNotes();

    expect(
      within(dialog).queryByRole("button", { name: "All of Acme" }),
    ).toBeNull();
  });

  it("lists the version's choices, task first, and asks in the words of the one picked", async () => {
    const shell = page(WIDER);
    const user = userEvent.setup();
    const dialog = await openNotes();

    await user.click(
      within(dialog).getByRole("button", { name: "All of Acme" }),
    );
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
    await user.click(
      within(dialog).getByRole("button", { name: "All of Acme" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Everywhere" }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Widen notes to Everywhere?",
    });
    // The list moves on to a newer shared version, which offers no widening.
    // The question keeps the base it captured, and only a reread of v1 could
    // retire its choice.
    shell.skills = [
      listedSkill({
        skillId: "notes",
        shared: "v2",
        inUse: { ...IN_USE, version: "v2" },
      }),
    ];
    shell.addVersion(
      "v2",
      { "SKILL.md": SKILL_MD.replace("# Writing notes", "# Writing less") },
      { wider: [] },
    );
    shell.onWrite = () => ({
      status: 409,
      body: { outcome: "stale", skillId: "notes", version: "v2" },
    });

    fireEvent(window, new Event("focus"));
    // v2's files are shown once its answer is in.
    await within(dialog).findByRole("heading", {
      name: "Writing less",
      hidden: true,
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

  it("keeps the question open but disables Widen when a change starts waiting", async () => {
    const shell = page(WIDER);
    const user = userEvent.setup();
    const dialog = await openNotes();
    await user.click(
      within(dialog).getByRole("button", { name: "All of Acme" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Everywhere" }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Widen notes to Everywhere?",
    });
    const widen = within(question).getByRole("button", { name: "Widen" });
    expect(widen.hasAttribute("disabled")).toBe(false);

    shell.skills = [
      listedSkill({
        skillId: "notes",
        shared: "v1",
        inUse: IN_USE,
        waiting: [waitingChange({ name: "notes", version: "w1" })],
      }),
    ];
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(widen.hasAttribute("disabled")).toBe(true));
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("dialog", { name: "Widen notes to Everywhere?" }),
    ).toBeNull();
    expect(shell.writes()).toEqual([]);
  });

  describe("after the store refuses a task served elsewhere now", () => {
    const TASK_WIDENING = {
      kind: "place",
      skillId: "notes",
      base: "v1",
      to: { kind: "factory", taskId: "task-1" },
      reason: "Widened",
    };

    /** Asks to widen to the task, and presses Widen once against a refusal; resolves once the version is read again. */
    async function refusedOnce(
      shell: SkillStoreShell,
      wider: readonly (typeof WIDER)[number][] | undefined,
    ): Promise<HTMLElement> {
      const user = userEvent.setup();
      const dialog = await openNotes();
      await user.click(
        within(dialog).getByRole("button", { name: "All of Acme" }),
      );
      const [task] = await screen.findAllByRole("menuitem");
      await user.click(task);
      const question = await screen.findByRole("dialog", {
        name: "Widen notes to Release plan?",
      });
      shell.addVersion(
        "v1",
        { "SKILL.md": SKILL_MD },
        wider === undefined ? {} : { wider },
      );
      shell.onWrite = () => ({
        status: 400,
        body: { code: "skill_place_refused" },
      });
      const versionReads = shell.callsTo("version").length;

      await user.click(within(question).getByRole("button", { name: "Widen" }));
      await waitFor(() => {
        expect(shell.callsTo("version").length).toBe(versionReads + 1);
      });
      return question;
    }

    it.each([
      { answer: "omits wider", wider: undefined },
      { answer: "offers other places", wider: WIDER.slice(1) },
    ])(
      "turns Widen off when the same version's read $answer",
      async ({ wider }) => {
        const shell = page(WIDER);
        const question = await refusedOnce(shell, wider);
        const widen = within(question).getByRole("button", { name: "Widen" });

        await waitFor(() => {
          expect(widen).toHaveProperty("disabled", true);
        });
        await userEvent.setup().click(widen);

        expect(shell.writes()).toEqual([TASK_WIDENING]);
        expect(
          within(question).getByRole("button", { name: "Cancel" }),
        ).toHaveProperty("disabled", false);
      },
    );

    it("keeps Widen for a retry with the same base while the version read still offers the task", async () => {
      const shell = page(WIDER);
      const question = await refusedOnce(shell, WIDER);
      shell.onWrite = () => ({
        status: 200,
        body: { outcome: "live", skillId: "notes", version: "v2" },
      });
      const widen = within(question).getByRole("button", { name: "Widen" });

      await waitFor(() => {
        expect(widen).toHaveProperty("disabled", false);
      });
      await userEvent.setup().click(widen);

      await waitFor(() => {
        expect(shell.writes()).toEqual([TASK_WIDENING, TASK_WIDENING]);
      });
    });
  });
});
