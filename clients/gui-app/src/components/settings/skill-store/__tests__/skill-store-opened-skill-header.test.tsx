import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  byAgent,
  SkillStoreShell,
  findListRow,
  historyVersion,
  listedSkill,
  mountSkillsPage,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type SkillDerivation,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

function skill(name: string, fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: name,
    shared: `${name}-v1`,
    inUse: {
      version: `${name}-v1`,
      name,
      description: `What ${name} does.`,
      places: [{ kind: "environment" }],
      changedAt: Date.now() - 600_000,
    },
    ...fields,
  });
}

function shellOf(...skills: ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  for (const each of skills) {
    shell.addVersion(
      `${each.skillId}-v1`,
      { "SKILL.md": `# ${each.skillId}\n` },
      { name: each.skillId },
    );
    shell.histories.set(each.skillId, [
      historyVersion({ version: `${each.skillId}-v1`, reason: "Saved" }),
    ]);
  }
  return shell;
}

describe("the marks beside an opened skill's name", () => {
  const derivedFromBase: SkillDerivation = {
    kind: "skill",
    skillId: "base-skill",
    version: "base-skill-v1",
    name: "base-skill",
  };

  it("shows Derived from the source on a copy, with its tooltip, and opens the source skill when it is clicked", async () => {
    const shell = shellOf(skill("the-copy", {}), skill("base-skill", {}));
    shell.derivations.set("the-copy", derivedFromBase);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("the-copy"));
    const copy = await screen.findByRole("dialog", { name: "the-copy" });

    const pill = await within(copy).findByRole("button", {
      name: "Derived from base-skill",
    });
    await user.hover(pill);
    expect(
      await screen.findByText("Started as a copy of this skill."),
    ).toBeTruthy();
    await user.click(pill);

    await screen.findByRole("dialog", { name: "base-skill" });
    expect(screen.queryByRole("dialog", { name: "the-copy" })).toBeNull();
  });

  it("reads the same where the source cannot be opened, but is not a link", async () => {
    const shell = shellOf(skill("the-copy", {}));
    shell.derivations.set("the-copy", derivedFromBase);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("the-copy"));
    const copy = await screen.findByRole("dialog", { name: "the-copy" });

    expect(
      await within(copy).findByText("Derived from base-skill"),
    ).toBeTruthy();
    expect(
      within(copy).queryByRole("button", { name: "Derived from base-skill" }),
    ).toBeNull();
  });

  it("names the team first on its skill in Personal, as the list's Source does, and not on the team's own page", async () => {
    const imported = skill("imported", {
      inUse: {
        version: "imported-v1",
        name: "imported",
        description: null,
        places: [{ kind: "all_users" }],
        changedAt: Date.now() - 600_000,
      },
      source: { kind: "repo", label: "acme/skills", customized: false },
    });
    mountSkillsPage(shellOf(imported), "personal", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("imported"));
    const inPersonal = await screen.findByRole("dialog", { name: "imported" });

    const team = within(inPersonal).getByText("Acme");
    expect(
      team.compareDocumentPosition(
        within(inPersonal).getByText("Imported from acme/skills"),
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    unmountSkillsPage();
    mountSkillsPage(shellOf(imported), "team", "admin");
    await user.click(await findListRow("imported"));
    const inTeam = await screen.findByRole("dialog", { name: "imported" });
    expect(within(inTeam).getByText("Imported from acme/skills")).toBeTruthy();
    expect(within(inTeam).queryByText("Acme")).toBeNull();
  });

  it.each<{
    readonly whose: string;
    readonly owner: ListedSkill["owner"];
    readonly environment: "team" | "personal";
    readonly says: string;
  }>([
    {
      whose: "a team's own, on its page",
      owner: { kind: "team", name: "Acme" },
      environment: "team",
      says: "Made here",
    },
    {
      whose: "a person's own",
      owner: { kind: "user", name: null },
      environment: "personal",
      says: "Made here",
    },
    {
      whose: "a team's own, in Personal",
      owner: { kind: "team", name: "Acme" },
      environment: "personal",
      says: "Acme",
    },
  ])(
    "says of $whose that it comes from $says, as Source does",
    async ({ owner, environment, says }) => {
      const own = skill("plain", {
        owner,
        inUse: {
          version: "plain-v1",
          name: "plain",
          description: null,
          places: [
            { kind: environment === "team" ? "environment" : "all_users" },
          ],
          changedAt: Date.now() - 600_000,
        },
      });
      mountSkillsPage(shellOf(own), environment, "admin");
      const user = userEvent.setup();
      const row = await findListRow("plain");
      expect(within(row).getByText(says)).toBeTruthy();
      await user.click(row);
      const dialog = await screen.findByRole("dialog", { name: "plain" });

      expect(within(dialog).getByText(says)).toBeTruthy();
      for (const other of ["Made here", "Acme"])
        if (other !== says)
          expect(within(dialog).queryByText(other)).toBeNull();
    },
  );

  it("shows no mark on a skill that is not a copy and is not a built-in", async () => {
    mountSkillsPage(shellOf(skill("plain", {})), "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("plain"));
    const dialog = await screen.findByRole("dialog", { name: "plain" });
    await within(dialog).findByRole("tab", { name: "History" });

    expect(within(dialog).queryByText(/^Derived from/)).toBeNull();
    expect(within(dialog).queryByText("Traycer built-in")).toBeNull();
    expect(within(dialog).queryByText("Edited here")).toBeNull();
  });
});

describe("the line under an opened skill's name when a change waits", () => {
  it.each([
    {
      changed: "only who gets it",
      changes: { text: false, places: true },
      line: "Scribe wants to change who gets it.",
      isNew: false,
    },
    {
      changed: "its text and who gets it",
      changes: { text: true, places: true },
      line: "Scribe wants to edit this.",
      isNew: false,
    },
    {
      changed: "nothing here, where a new skill is used already,",
      changes: { text: true, places: true },
      line: "Scribe wants to add this to everyone's Personal.",
      isNew: true,
    },
  ])(
    "says what is wanted where $changed changes",
    async ({ changes, line, isNew }) => {
      const shell = shellOf(
        skill("notes", {
          mode: "supervised",
          ...(isNew ? { shared: null } : {}),
          waiting: [
            waitingChange({
              version: "w1",
              name: "notes",
              by: byAgent({}),
              changes,
            }),
          ],
        }),
      );
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      await user.click(await findListRow("notes"));
      const dialog = await screen.findByRole("dialog", { name: "notes" });

      expect(within(dialog).getByText(line)).toBeTruthy();
    },
  );

  function withWaitingChange(reviewer: boolean): SkillStoreShell {
    const shell = shellOf(
      skill("notes", {
        reviewer,
        mode: "supervised",
        waiting: [
          waitingChange({
            version: "w1",
            name: "notes",
            // A worker of Scribe's, shown as Scribe.
            by: byAgent({}),
          }),
        ],
      }),
    );
    shell.addVersion("w1", { "SKILL.md": "# proposed\n" }, { name: "notes" });
    return shell;
  }

  it.each([
    { reviewer: true, role: "admin", button: "Review", decides: true },
    { reviewer: false, role: "editor", button: "View", decides: false },
  ] as const)(
    "names who wants the change, and ends in $button for a person whose reviewer flag is $reviewer, opening the change with or without Decline and Accept",
    async ({ reviewer, role, button, decides }) => {
      mountSkillsPage(withWaitingChange(reviewer), "team", role);
      const user = userEvent.setup();
      await user.click(await findListRow("notes"));
      const dialog = await screen.findByRole("dialog", { name: "notes" });

      expect(
        within(dialog).getByText("Scribe wants to edit this."),
      ).toBeTruthy();
      expect(
        within(dialog).queryByRole("button", {
          name: button === "Review" ? "View" : "Review",
        }),
      ).toBeNull();
      await user.click(within(dialog).getByRole("button", { name: button }));

      const review = await screen.findByText(/Change from Scribe/);
      const reviewDialog = review.closest('[role="dialog"]');
      if (!(reviewDialog instanceof HTMLElement))
        throw new Error("the change did not open in a dialog");
      expect(
        within(reviewDialog).queryByRole("button", { name: "Approve" }) !==
          null,
      ).toBe(decides);
      expect(
        within(reviewDialog).queryByRole("button", { name: "Decline" }) !==
          null,
      ).toBe(decides);
    },
  );
});
