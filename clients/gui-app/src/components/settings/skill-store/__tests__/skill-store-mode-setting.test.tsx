import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  answered,
  chooseSkillMode,
  closeModeSelect,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  modeLabelOf,
  modeSelectOf,
  mountSkillsPage,
  openModeSelect,
  SkillStoreShell,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type SkillMode,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const PERSONAL_OWNER = { kind: "user", name: null } as const;

function shellWith(...skills: ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  return shell;
}

function expectModeOptions(
  listbox: HTMLElement,
  expected: ReadonlyArray<{
    readonly mode: SkillMode;
    readonly label: string;
    readonly description: string;
  }>,
): void {
  const items = within(listbox).getAllByRole("option");
  expect(items).toHaveLength(expected.length);
  for (const [index, option] of expected.entries()) {
    const item = items[index];
    expect(item.getAttribute("data-testid")).toBe(
      `skill-mode-option-${option.mode}`,
    );
    expect(within(item).getByText(option.label)).toBeTruthy();
    expect(within(item).getByText(option.description)).toBeTruthy();
  }
}

describe("skills with no source to update from offer three setting choices", () => {
  it("offers Self-evolving, Supervised and Frozen on a skill made here in a team, and locks the row only while Frozen", async () => {
    const skill = listedSkill({
      skillId: "style-guide",
      mode: "self_evolving",
      inUse: {
        version: "style-guide-v1",
        name: "style-guide",
        description: "Team style guide.",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(10),
      },
    });
    const shell = shellWith(skill);
    shell.addVersion(
      "style-guide-v1",
      { "SKILL.md": "Use short sentences.\n" },
      { name: "style-guide" },
    );
    shell.onWrite = (operation) => {
      const nextMode: SkillMode =
        operation.mode === "supervised" || operation.mode === "frozen"
          ? operation.mode
          : "self_evolving";
      shell.skills = [{ ...skill, mode: nextMode }];
      return answered({
        outcome: "mode_set",
        skillId: "style-guide",
        mode: nextMode,
        held: [],
        released: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const rowBefore = await findListRow("style-guide");
    expect(within(rowBefore).queryByLabelText("Frozen")).toBeNull();

    await user.click(rowBefore);
    const dialog = await screen.findByRole("dialog", { name: "style-guide" });
    expect(modeLabelOf(dialog)).toBe("Self-evolving");

    const listbox = openModeSelect(dialog);
    expectModeOptions(listbox, [
      {
        mode: "self_evolving",
        label: "Self-evolving",
        description: "Agents change it at once.",
      },
      {
        mode: "supervised",
        label: "Supervised",
        description: "Nothing changes until an admin accepts it.",
      },
      {
        mode: "frozen",
        label: "Frozen",
        description: "Agents can't change it.",
      },
    ]);
    closeModeSelect();

    chooseSkillMode(dialog, "supervised");
    await findNotice("Set to Supervised.");
    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Supervised"));
    expect(
      within(await findListRow("style-guide")).queryByLabelText("Frozen"),
    ).toBeNull();

    chooseSkillMode(dialog, "frozen");
    await findNotice("Set to Frozen.");
    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Frozen"));
    expect(
      within(await findListRow("style-guide")).getByLabelText("Frozen"),
    ).toBeTruthy();

    chooseSkillMode(dialog, "self_evolving");
    await findNotice("Set to Self-evolving.");
    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Self-evolving"));
    expect(
      within(await findListRow("style-guide")).queryByLabelText("Frozen"),
    ).toBeNull();
  });

  it("uses Personal wording on a skill made here", async () => {
    const personalOrdinary = listedSkill({
      skillId: "personal-notes",
      owner: PERSONAL_OWNER,
      mode: "self_evolving",
      inUse: {
        version: "personal-notes-v1",
        name: "personal-notes",
        description: "Personal notes.",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(10),
      },
    });
    const shell = shellWith(personalOrdinary);
    shell.addVersion(
      "personal-notes-v1",
      { "SKILL.md": "Notes.\n" },
      { name: "personal-notes" },
    );
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();

    await user.click(await findListRow("personal-notes"));
    const ordinaryDialog = await screen.findByRole("dialog", {
      name: "personal-notes",
    });
    const ordinaryListbox = openModeSelect(ordinaryDialog);
    expectModeOptions(ordinaryListbox, [
      {
        mode: "self_evolving",
        label: "Self-evolving",
        description: "Agents change it at once.",
      },
      {
        mode: "supervised",
        label: "Supervised",
        description: "Nothing changes until you accept it.",
      },
      {
        mode: "frozen",
        label: "Frozen",
        description: "Agents can't change it.",
      },
    ]);
    closeModeSelect();
  });
});

describe("restoring an earlier version from History onto a skill that follows its source", () => {
  const WHOLE_ENVIRONMENT = [{ kind: "environment" }] as const;

  /** A skill that follows its repository, in use at `version`; `settled` is the repository's own. */
  function following(
    owner: ListedSkill["owner"],
    version: string,
    settled: string,
  ): ListedSkill {
    return listedSkill({
      skillId: "deploy",
      owner,
      mode: "auto_update",
      source: {
        label: "acme/skills",
        refKind: "branch",
        ref: "main",
        commitSha: "4f2a9c1000000000000000000000000000000000",
        subpath: "",
        settled,
      },
      shared: version,
      inUse: {
        version,
        name: "deploy",
        description: "Deploy steps.",
        places: WHOLE_ENVIRONMENT,
        changedAt: minutesAgo(30),
      },
    });
  }

  function followingWithCustomHistory(
    owner: ListedSkill["owner"],
  ): SkillStoreShell {
    const shell = shellWith(following(owner, "upstream-v2", "upstream-v2"));
    shell.histories.set("deploy", [
      historyVersion({
        version: "custom-v1",
        reason: "Earlier team edits",
        at: minutesAgo(120),
      }),
      historyVersion({
        version: "upstream-v2",
        reason: "Set to Auto-update",
        at: minutesAgo(30),
      }),
    ]);
    shell.addVersion(
      "custom-v1",
      { "SKILL.md": "Earlier custom instructions.\n" },
      { name: "deploy" },
    );
    shell.addVersion(
      "upstream-v2",
      { "SKILL.md": "Upstream steps.\n" },
      { name: "deploy" },
    );
    return shell;
  }

  /** Opens the skill on History, chooses the entry and presses its Restore. */
  async function pressRestore(
    user: UserEvent,
    entry: RegExp,
  ): Promise<HTMLElement> {
    await user.click(await findListRow("deploy"));
    const dialog = await screen.findByRole("dialog", { name: "deploy" });
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: entry }),
    );
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Restore this version",
      }),
    );
    return dialog;
  }

  it.each([
    {
      label: "Team",
      environment: "team" as const,
      role: "admin" as const,
      owner: { kind: "team" as const, name: "Acme" },
      body: "Agents will use these edits again, and this skill will move to Supervised so future changes wait for approval.",
    },
    {
      label: "Personal",
      environment: "personal" as const,
      role: "owner" as const,
      owner: PERSONAL_OWNER,
      body: "Agents will use these edits again, and this skill will move to Supervised so future changes wait for your approval.",
    },
  ])(
    "opens the Restore this version? confirmation ($label copy), cancels without writing, and restores on confirm",
    async ({ environment, role, owner, body }) => {
      const shell = followingWithCustomHistory(owner);
      mountSkillsPage(shell, environment, role);
      const user = userEvent.setup();

      const dialog = await pressRestore(user, /Earlier team edits/);
      const confirm = await screen.findByRole("dialog", {
        name: "Restore this version?",
      });
      expect(within(confirm).getByText(body)).toBeTruthy();

      await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Restore this version?" }),
        ).toBeNull(),
      );
      expect(shell.writes()).toEqual([]);

      await user.click(
        within(dialog).getByRole("button", { name: "Restore this version" }),
      );
      const confirmAgain = await screen.findByRole("dialog", {
        name: "Restore this version?",
      });
      await user.click(
        within(confirmAgain).getByRole("button", { name: "Restore" }),
      );

      await findNotice("Restored");
      expect(shell.writes()).toEqual([
        {
          kind: "restore",
          skillId: "deploy",
          base: "upstream-v2",
          version: "custom-v1",
          reason: "Restored",
        },
      ]);
    },
  );

  it("restores the repository's own version straight from History, without the moves-to-Supervised dialog", async () => {
    const shell = shellWith(
      following({ kind: "team", name: "Acme" }, "reach-v2", "upstream-v1"),
    );
    shell.histories.set("deploy", [
      historyVersion({
        version: "upstream-v1",
        reason: "Imported",
        at: minutesAgo(120),
      }),
      historyVersion({
        version: "reach-v2",
        reason: "Changed where it applies",
        at: minutesAgo(30),
      }),
    ]);
    for (const version of ["upstream-v1", "reach-v2"])
      shell.addVersion(
        version,
        { "SKILL.md": "Upstream steps.\n" },
        { name: "deploy" },
      );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await pressRestore(user, /Imported/);

    expect(
      screen.queryByRole("dialog", { name: "Restore this version?" }),
    ).toBeNull();
    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "deploy",
        base: "reach-v2",
        version: "upstream-v1",
        reason: "Restored",
      },
    ]);
  });

  it("closes an open Restore this version? confirmation when a waiting change arrives", async () => {
    const owner = { kind: "team" as const, name: "Acme" };
    const shell = followingWithCustomHistory(owner);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await pressRestore(user, /Earlier team edits/);
    await screen.findByRole("dialog", { name: "Restore this version?" });

    shell.skills = [
      {
        ...following(owner, "upstream-v2", "upstream-v2"),
        waiting: [waitingChange({ version: "agent-w1", name: "deploy" })],
      },
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Restore this version?" }),
      ).toBeNull(),
    );
    expect(shell.writes()).toEqual([]);
  });

  it("restores on top of the version the question was asked about, though the skill moves on while it is open", async () => {
    const owner = { kind: "team" as const, name: "Acme" };
    const shell = followingWithCustomHistory(owner);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await pressRestore(user, /Earlier team edits/);
    const confirm = await screen.findByRole("dialog", {
      name: "Restore this version?",
    });

    shell.addVersion(
      "upstream-v3",
      { "SKILL.md": "Newer upstream steps.\n" },
      { name: "deploy" },
    );
    shell.skills = [following(owner, "upstream-v3", "upstream-v3")];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await user.click(within(confirm).getByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "deploy",
        base: "upstream-v2",
        version: "custom-v1",
        reason: "Restored",
      },
    ]);
  });
});

describe("sourced repository skills", () => {
  it("offers a skill brought over from a branch Auto-update, Supervised, Self-evolving and Frozen, in that order, and asks before a changed one takes the repository's version again", async () => {
    const repoSkill = listedSkill({
      skillId: "repo-deploy",
      mode: "supervised",
      source: { kind: "repo", label: "acme/skills", customized: true },
      shared: "repo-v2",
      inUse: {
        version: "repo-v2",
        name: "repo-deploy",
        description: "Deployment checklist.",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(10),
      },
    });
    const shell = shellWith(repoSkill);
    shell.addVersion(
      "repo-v2",
      { "SKILL.md": "Custom deploy steps.\n" },
      { name: "repo-deploy" },
    );
    shell.histories.set("repo-deploy", [
      historyVersion({ version: "repo-v1", reason: "Imported" }),
      historyVersion({ version: "repo-v2", reason: "Edited here" }),
    ]);
    shell.onWrite = () => {
      shell.skills = [
        {
          ...repoSkill,
          mode: "auto_update",
          source: { kind: "repo", label: "acme/skills", customized: false },
        },
      ];
      return answered({
        outcome: "mode_set",
        skillId: "repo-deploy",
        mode: "auto_update",
        held: [],
        released: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const row = await findListRow("repo-deploy");
    expect(await tooltipOf(within(row).getByText("From acme/skills"))).toBe(
      "Imported from acme/skills.",
    );
    expect(within(row).queryByLabelText("Frozen")).toBeNull();

    await user.click(row);
    const dialog = await screen.findByRole("dialog", { name: "repo-deploy" });
    expect(within(dialog).getByText("From acme/skills")).toBeTruthy();
    expect(within(dialog).getByText("Customized")).toBeTruthy();
    expect(modeLabelOf(dialog)).toBe("Supervised");

    const listbox = openModeSelect(dialog);
    expectModeOptions(listbox, [
      {
        mode: "auto_update",
        label: "Auto-update",
        description:
          "Always the repository's version. An agent's change waits for an admin.",
      },
      {
        mode: "supervised",
        label: "Supervised",
        description:
          "Nothing changes until an admin accepts it, an update from acme/skills included.",
      },
      {
        mode: "self_evolving",
        label: "Self-evolving",
        description:
          "Agents change it at once. An update from acme/skills waits for an admin.",
      },
      {
        mode: "frozen",
        label: "Frozen",
        description:
          "Agents can't change it, and no update from acme/skills arrives.",
      },
    ]);
    closeModeSelect();

    chooseSkillMode(dialog, "auto_update");
    const confirm = await screen.findByRole("dialog", {
      name: "Take acme/skills's version again?",
    });
    expect(
      within(confirm).getByText(
        "Agents will use the latest version from acme/skills, replacing your team's edits. Your earlier version stays in History if you want to restore it.",
      ),
    ).toBeTruthy();
    await user.click(
      within(confirm).getByRole("button", { name: "Auto-update" }),
    );

    await findNotice("Set to Auto-update.");
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "repo-deploy",
        mode: "auto_update",
        reason: "Set to Auto-update",
      },
    ]);
    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Auto-update"));
    expect(document.activeElement).toBe(modeSelectOf(dialog));
    expect(within(dialog).queryByText("Customized")).toBeNull();
    const rowAfter = await findListRow("repo-deploy");
    expect(within(rowAfter).queryByText("Customized")).toBeNull();
    expect(within(rowAfter).queryByLabelText("Frozen")).toBeNull();
  });

  it.each(["supervised", "frozen", "self_evolving"] as const)(
    "shows From <source> without Customized on an untouched %s repo skill and switches to Auto-update immediately with no confirmation dialog",
    async (initialMode) => {
      const repoSkill = listedSkill({
        skillId: "repo-untouched",
        mode: initialMode,
        source: { kind: "repo", label: "acme/skills" },
        shared: "repo-v1",
        inUse: {
          version: "repo-v1",
          name: "repo-untouched",
          description: "Untouched repo skill.",
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(10),
        },
      });
      const shell = shellWith(repoSkill);
      shell.addVersion(
        "repo-v1",
        { "SKILL.md": "Upstream deploy steps.\n" },
        { name: "repo-untouched" },
      );
      shell.onWrite = () => {
        shell.skills = [{ ...repoSkill, mode: "auto_update" }];
        return answered({
          outcome: "mode_set",
          skillId: "repo-untouched",
          mode: "auto_update",
          held: [],
          released: [],
        });
      };
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const row = await findListRow("repo-untouched");
      expect(within(row).getByText("From acme/skills")).toBeTruthy();
      expect(within(row).queryByText("Customized")).toBeNull();

      await user.click(row);
      const dialog = await screen.findByRole("dialog", {
        name: "repo-untouched",
      });
      expect(within(dialog).getByText("From acme/skills")).toBeTruthy();
      expect(within(dialog).queryByText("Customized")).toBeNull();

      chooseSkillMode(dialog, "auto_update");

      expect(
        screen.queryByRole("dialog", {
          name: "Take acme/skills's version again?",
        }),
      ).toBeNull();
      await findNotice("Set to Auto-update.");
      expect(shell.writes()).toEqual([
        {
          kind: "set_mode",
          skillId: "repo-untouched",
          mode: "auto_update",
          reason: "Set to Auto-update",
        },
      ]);
      await waitFor(() => expect(modeLabelOf(dialog)).toBe("Auto-update"));
    },
  );

  it("sends a member's History restore on a following repo skill for approval without the moves-to-Supervised dialog", async () => {
    const repoSkill = listedSkill({
      skillId: "repo-deploy",
      reviewer: false,
      mode: "auto_update",
      source: { kind: "repo", label: "acme/skills" },
      shared: "repo-v2",
      inUse: {
        version: "repo-v2",
        name: "repo-deploy",
        description: "Deployment checklist.",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(10),
      },
    });
    const shell = shellWith(repoSkill);
    shell.addVersion(
      "repo-v1",
      { "SKILL.md": "Earlier steps.\n" },
      { name: "repo-deploy" },
    );
    shell.addVersion(
      "repo-v2",
      { "SKILL.md": "Latest steps.\n" },
      { name: "repo-deploy" },
    );
    shell.histories.set("repo-deploy", [
      historyVersion({ version: "repo-v1", reason: "Earlier version" }),
      historyVersion({ version: "repo-v2", reason: "Latest version" }),
    ]);
    shell.onWrite = () =>
      answered({ outcome: "waiting", skillId: "repo-deploy", version: "w1" });
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();

    await user.click(await findListRow("repo-deploy"));
    const dialog = await screen.findByRole("dialog", { name: "repo-deploy" });
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /Earlier version/ }),
    );
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Restore this version",
      }),
    );

    expect(
      screen.queryByRole("dialog", { name: "Restore this version?" }),
    ).toBeNull();
    await findNotice("Sent for approval");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "repo-deploy",
        base: "repo-v2",
        version: "repo-v1",
        reason: "Restored",
      },
    ]);
  });
});
