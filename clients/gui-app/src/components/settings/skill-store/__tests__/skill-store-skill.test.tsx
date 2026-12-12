import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  SkillStoreShell,
  byBot,
  findListRow,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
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

function shellWithFiles(
  files: Readonly<Record<string, string>>,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    listedSkill({
      skillId: "notes",
      shared: "v1",
      inUse: {
        version: "v1",
        name: "notes",
        description: "Keeps the notes.",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(10),
        usedInstead: null,
      },
    }),
  ];
  shell.addVersion("v1", files, {});
  shell.histories.set("notes", [historyVersion({ version: "v1" })]);
  return shell;
}

describe("the page", () => {
  it("explains itself only in the tooltip of an information mark beside the title", async () => {
    mountSkillsPage(new SkillStoreShell(), "team", "admin");

    expect(
      await screen.findByRole("button", {
        name: "Instructions agents follow for a kind of task.",
      }),
    ).toBeTruthy();
    expect(screen.queryByText(/Instructions agents follow/)).toBeNull();
  });
});

describe("one skill", () => {
  it("shows its name, where it applies and a Close that returns to the list as it was", async () => {
    mountSkillsPage(shellWithFiles({ "SKILL.md": SKILL_MD }), "team", "admin");
    const user = userEvent.setup();
    await user.type(
      await screen.findByRole("searchbox", { name: "Search skills" }),
      "not",
    );

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    expect(within(dialog).getByText("Team")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search skills",
        })
      ).value,
    ).toBe("not");
  });

  it("closes on Escape", async () => {
    mountSkillsPage(shellWithFiles({ "SKILL.md": SKILL_MD }), "team", "admin");
    const user = userEvent.setup();

    await user.click(await findListRow("notes"));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens on its Skill tab at SKILL.md, shown as formatted text without its front matter", async () => {
    mountSkillsPage(
      shellWithFiles({ "SKILL.md": SKILL_MD, "extra.txt": "side notes\n" }),
      "team",
      "admin",
    );
    const user = userEvent.setup();

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    expect(
      within(dialog)
        .getByRole("tab", { name: "Skill" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      await within(dialog).findByRole("heading", { name: "Writing notes" }),
    ).toBeTruthy();
    expect(within(dialog).getByText("Short sentences only.")).toBeTruthy();
    expect(dialog.textContent).not.toContain("description: Keeps the notes.");
  });

  it("shows another file when it is chosen", async () => {
    mountSkillsPage(
      shellWithFiles({ "SKILL.md": SKILL_MD, "extra.txt": "side notes\n" }),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    await user.click(
      await within(dialog).findByRole("button", { name: "extra.txt" }),
    );

    expect(await within(dialog).findByText("side notes")).toBeTruthy();
    expect(
      within(dialog).queryByRole("heading", { name: "Writing notes" }),
    ).toBeNull();
  });

  it("says there is no preview for a file that is not text, instead of showing it", async () => {
    mountSkillsPage(
      shellWithFiles({
        "SKILL.md": SKILL_MD,
        "logo.bin": "\u0000\u0001\u0002",
      }),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    await user.click(
      await within(dialog).findByRole("button", { name: "logo.bin" }),
    );

    expect(
      await within(dialog).findByText("No preview for this file."),
    ).toBeTruthy();
  });

  it("says a waiting removal wants to remove it", async () => {
    const shell = shellWithFiles({ "SKILL.md": SKILL_MD });
    shell.skills = [
      {
        ...shell.skills[0],
        waiting: [
          waitingChange({
            version: "w1",
            name: "notes",
            gone: true,
            by: byBot("Scribe"),
          }),
        ],
      },
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    expect(
      within(dialog).getByText("Scribe wants to remove this."),
    ).toBeTruthy();
  });

  it("shows a person who cannot decide the skill's files, with no Frozen switch", async () => {
    const shell = shellWithFiles({ "SKILL.md": SKILL_MD });
    shell.skills = [{ ...shell.skills[0], reviewer: false, frozen: true }];
    mountSkillsPage(shell, "team", "viewer");
    const user = userEvent.setup();

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    expect(
      await within(dialog).findByRole("heading", { name: "Writing notes" }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("switch")).toBeNull();
  });
});
