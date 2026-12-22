import {
  FILED_BY_TRAYCER,
  changedSkill,
  confirmFollowAgain,
  mountBuiltInPage,
  mountBuiltInPageWithOptions,
  openShippedSkill,
  setAdoptedCopy,
  shellWith,
} from "./skill-store-built-in-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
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
  openModeSelect,
  tooltipOf,
  waitingChange,
  type ListedSkill,
  type SkillMode,
  type SkillStoreShell,
} from "./skill-store-test-support";

const PERSONAL_OWNER = { kind: "user", name: null } as const;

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
    mountBuiltInPage(shell, true, "admin");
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

  it("uses Personal wording on a skill made here, and offers the same three choices on a derived copy of a built-in", async () => {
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
    const derivedCopy = listedSkill({
      skillId: "our-review",
      owner: PERSONAL_OWNER,
      builtIn: null,
      followsBuiltIn: "traycer-new",
      mode: "frozen",
      inUse: {
        version: "our-review-v1",
        name: "our-review",
        description: "Copied from traycer-new.",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(10),
      },
    });
    const shell = shellWith(personalOrdinary, derivedCopy);
    shell.addVersion(
      "personal-notes-v1",
      { "SKILL.md": "Notes.\n" },
      { name: "personal-notes" },
    );
    shell.addVersion(
      "our-review-v1",
      { "SKILL.md": "Derived copy.\n" },
      { name: "our-review" },
    );
    mountBuiltInPageWithOptions(shell, true, "owner", {
      environment: "personal",
    });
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
    await user.click(
      within(ordinaryDialog).getByRole("button", { name: "Close" }),
    );

    await user.click(await findListRow("our-review"));
    const derivedDialog = await screen.findByRole("dialog", {
      name: "our-review",
    });
    const derivedListbox = openModeSelect(derivedDialog);
    expect(
      within(derivedListbox)
        .getAllByRole("option")
        .map((option) => option.getAttribute("data-testid")),
    ).toEqual([
      "skill-mode-option-self_evolving",
      "skill-mode-option-supervised",
      "skill-mode-option-frozen",
    ]);
    closeModeSelect();
  });
});

describe("built-in skills start on Follows Traycer and support all four settings", () => {
  it("shows Built-in with no lock icon on an untouched built-in and uses Personal wording in Personal", async () => {
    const personalShell = shellWith();
    mountBuiltInPageWithOptions(personalShell, true, "owner", {
      environment: "personal",
    });
    const user = userEvent.setup();
    const untouchedRow = await findListRow("traycer-new");
    expect(within(untouchedRow).getByText("Built-in")).toBeTruthy();
    expect(within(untouchedRow).queryByLabelText("Frozen")).toBeNull();

    await user.click(untouchedRow);
    const dialog = await screen.findByRole("dialog", { name: "traycer-new" });
    await waitFor(() =>
      expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false),
    );
    expect(modeLabelOf(dialog)).toBe("Follows Traycer");

    const listbox = openModeSelect(dialog);
    expectModeOptions(listbox, [
      {
        mode: "auto_update",
        label: "Follows Traycer",
        description:
          "Always Traycer's version. An agent's change waits for you.",
      },
      {
        mode: "self_evolving",
        label: "Self-evolving",
        description:
          "Agents change it at once. Updates from Traycer apply until it is changed here.",
      },
      {
        mode: "supervised",
        label: "Supervised",
        description:
          "Nothing changes until you accept it, an update from Traycer included.",
      },
      {
        mode: "frozen",
        label: "Frozen",
        description:
          "Agents can't change it, and no update from Traycer arrives.",
      },
    ]);
    closeModeSelect();
  });

  it("shows a disabled Follows Traycer dropdown with the admin-only tooltip to a team member", async () => {
    mountBuiltInPage(shellWith(), false, "editor");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await within(dialog).findByText("Shipped copy.");

    const select = modeSelectOf(dialog);
    expect(modeLabelOf(dialog)).toBe("Follows Traycer");
    expect(select.hasAttribute("disabled")).toBe(true);
    expect(tooltipTextNear(select)).toBe("Only admins change this.");
  });

  it("pins an untouched built-in when switched to Frozen, adds the lock icon on the row, and renders its pinned stored files instead of newer host files", async () => {
    const shell = shellWith();
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "pinned-v1",
          waiting: [],
          mode: "auto_update",
        });
        shell.addVersion(
          "pinned-v1",
          { "SKILL.md": "Pinned stored version.\n" },
          { name: "traycer-new" },
        );
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "pinned-v1",
        });
      }
      shell.skills = shell.skills.map((skill) => ({
        ...skill,
        mode: "frozen",
      }));
      return answered({
        outcome: "mode_set",
        skillId: "copy-new",
        mode: "frozen",
        held: [],
        released: [],
      });
    };
    mountBuiltInPageWithOptions(shell, true, "admin", {
      readFiles: () => [
        {
          path: "SKILL.md",
          content: btoa(
            "---\nname: traycer-new\ndescription: Newer description.\n---\nNewer host folder copy.\n",
          ),
        },
      ],
    });
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await within(dialog).findByText("Newer host folder copy.");
    await waitFor(() =>
      expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false),
    );

    chooseSkillMode(dialog, "frozen");

    await findNotice("Set to Frozen.");
    expect(shell.writes()).toEqual([
      expect.objectContaining({ kind: "adopt", builtInId: "traycer-new" }),
      {
        kind: "set_mode",
        skillId: "copy-new",
        mode: "frozen",
        reason: "Set to Frozen",
      },
    ]);
    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Frozen"));
    expect(
      await within(dialog).findByText("Pinned stored version."),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Newer host folder copy.")).toBeNull();
    const row = await findListRow("traycer-new");
    expect(await tooltipOf(within(row).getByLabelText("Frozen"))).toBe(
      "Frozen. Agents can't change it.",
    );
  });
});

describe("switching back to Follows Traycer", () => {
  it("asks once with Personal wording on a Customized built-in, cancels cleanly, and confirms to switch back with no Reset menu item", async () => {
    const customPersonal = changedSkill({
      owner: PERSONAL_OWNER,
      mode: "supervised",
    });
    const shell = shellWith(customPersonal);
    shell.onWrite = () => {
      shell.skills = [
        listedSkill({
          skillId: "copy-changed",
          owner: PERSONAL_OWNER,
          builtIn: { name: "traycer-changed", settled: "settled-v1" },
          shared: "settled-v1",
          mode: "auto_update",
          inUse: null,
          waiting: [],
        }),
      ];
      return answered({
        outcome: "mode_set",
        skillId: "copy-changed",
        mode: "auto_update",
        held: [],
        released: [],
      });
    };
    mountBuiltInPageWithOptions(shell, true, "owner", {
      environment: "personal",
    });
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    await user.click(within(dialog).getByRole("button", { name: "More" }));
    expect(
      screen.queryByRole("menuitem", { name: "Reset to Traycer's" }),
    ).toBeNull();
    await user.keyboard("{Escape}");

    chooseSkillMode(dialog, "auto_update");
    const confirm = await screen.findByRole("dialog", {
      name: "Follow Traycer again?",
    });
    expect(
      within(confirm).getByText(
        "Agents will use the latest version from Traycer, replacing your edits. Your earlier version stays in History if you want to restore it.",
      ),
    ).toBeTruthy();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Follow Traycer again?" }),
      ).toBeNull(),
    );
    expect(shell.writes()).toEqual([]);

    chooseSkillMode(dialog, "auto_update");
    await confirmFollowAgain(user, "Traycer");

    await findNotice("Set to Follows Traycer.");
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "copy-changed",
        mode: "auto_update",
        reason: "Switched to Follows Traycer",
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const row = await findListRow("traycer-changed");
    expect(within(row).queryByText("Customized")).toBeNull();
    expect(within(row).queryByLabelText("Frozen")).toBeNull();
  });

  it.each([
    {
      label: "an uncustomized Supervised built-in with a waiting Traycer update",
      initialMode: "supervised" as const,
      waiting: [
        waitingChange({
          version: "traycer-v2",
          name: "traycer-new",
          by: FILED_BY_TRAYCER,
          reason: "",
        }),
      ],
    },
    {
      label: "an uncustomized Self-evolving built-in",
      initialMode: "self_evolving" as const,
      waiting: [],
    },
  ])(
    "switches $label to Follows Traycer immediately with no confirmation dialog",
    async ({ initialMode, waiting }) => {
      const copy = listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "pinned-v1" },
        shared: "pinned-v1",
        mode: initialMode,
        inUse: null,
        waiting,
      });
      const shell = shellWith(copy);
      shell.addVersion(
        "pinned-v1",
        { "SKILL.md": "Pinned copy.\n" },
        { name: "traycer-new" },
      );
      shell.onWrite = () => {
        shell.skills = [
          { ...copy, mode: "auto_update", waiting: [] },
        ];
        return answered({
          outcome: "mode_set",
          skillId: "copy-new",
          mode: "auto_update",
          held: [],
          released: [],
        });
      };
      mountBuiltInPage(shell, true, "admin");
      const user = userEvent.setup();
      await user.click(await findListRow("traycer-new"));
      const dialog = await screen.findByRole("dialog", { name: "traycer-new" });

      chooseSkillMode(dialog, "auto_update");

      expect(
        screen.queryByRole("dialog", { name: "Follow Traycer again?" }),
      ).toBeNull();
      await findNotice("Set to Follows Traycer.");
      expect(shell.writes()).toEqual([
        {
          kind: "set_mode",
          skillId: "copy-new",
          mode: "auto_update",
          reason: "Switched to Follows Traycer",
        },
      ]);
      await waitFor(() => expect(modeLabelOf(dialog)).toBe("Follows Traycer"));
      expect(
        within(await findListRow("traycer-new")).queryByLabelText("Frozen"),
      ).toBeNull();
    },
  );
});

describe("restoring an earlier customized version from History onto a skill that follows its source", () => {
  function followingWithCustomHistory(
    owner: ListedSkill["owner"],
  ): SkillStoreShell {
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        owner,
        builtIn: { name: "traycer-new", settled: "traycer-v2" },
        shared: "traycer-v2",
        mode: "auto_update",
        inUse: null,
      }),
    );
    shell.histories.set("copy-new", [
      historyVersion({
        version: "custom-v1",
        reason: "Earlier team edits",
        at: minutesAgo(120),
      }),
      historyVersion({
        version: "traycer-v2",
        reason: "Switched to Follows Traycer",
        at: minutesAgo(30),
      }),
    ]);
    shell.addVersion(
      "custom-v1",
      { "SKILL.md": "Earlier custom instructions.\n" },
      { name: "traycer-new" },
    );
    shell.addVersion(
      "traycer-v2",
      { "SKILL.md": "Shipped copy.\n" },
      { name: "traycer-new" },
    );
    return shell;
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
      mountBuiltInPageWithOptions(shell, true, role, { environment });
      const user = userEvent.setup();
      const dialog = await openShippedSkill(user, "traycer-new");
      await user.click(within(dialog).getByRole("tab", { name: "History" }));
      await user.click(
        await within(dialog).findByRole("button", {
          name: /Earlier team edits/,
        }),
      );

      const restore = await within(dialog).findByRole("button", {
        name: "Restore this version",
      });
      await waitFor(() => expect(restore.hasAttribute("disabled")).toBe(false));
      await user.click(restore);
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
          skillId: "copy-new",
          base: "traycer-v2",
          version: "custom-v1",
          reason: "Restored",
        },
      ]);
    },
  );

  it("restores builtIn.settled directly from History onto a following built-in without opening the moves-to-Supervised dialog", async () => {
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: {
          name: "traycer-new",
          settled: "traycer-v1",
          places: [{ kind: "bot", chatId: "chat-scribe", name: "Scribe" }],
        },
        shared: "reach-v2",
        mode: "auto_update",
        inUse: null,
      }),
    );
    shell.histories.set("copy-new", [
      historyVersion({
        version: "traycer-v1",
        reason: "Adopted from Traycer",
        at: minutesAgo(120),
      }),
      historyVersion({
        version: "reach-v2",
        reason: "Changed where it applies",
        at: minutesAgo(30),
      }),
    ]);
    shell.addVersion(
      "traycer-v1",
      { "SKILL.md": "Shipped copy.\n" },
      { name: "traycer-new" },
    );
    shell.addVersion(
      "reach-v2",
      { "SKILL.md": "Shipped copy.\n" },
      {
        name: "traycer-new",
        places: [{ kind: "bot", chatId: "chat-scribe", name: "Scribe" }],
      },
    );
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", {
        name: /Adopted from Traycer/,
      }),
    );

    const restore = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    await waitFor(() => expect(restore.hasAttribute("disabled")).toBe(false));
    await user.click(restore);

    expect(
      screen.queryByRole("dialog", { name: "Restore this version?" }),
    ).toBeNull();
    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "copy-new",
        base: "reach-v2",
        version: "traycer-v1",
        reason: "Restored",
      },
    ]);
  });

  it("closes an open Restore this version? confirmation when a waiting change arrives", async () => {
    const owner = { kind: "team" as const, name: "Acme" };
    const shell = followingWithCustomHistory(owner);
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /Earlier team edits/ }),
    );
    const restore = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    await waitFor(() => expect(restore.hasAttribute("disabled")).toBe(false));
    await user.click(restore);
    await screen.findByRole("dialog", { name: "Restore this version?" });

    shell.skills = [
      listedSkill({
        skillId: "copy-new",
        owner,
        builtIn: { name: "traycer-new", settled: "traycer-v2" },
        shared: "traycer-v2",
        mode: "auto_update",
        inUse: null,
        waiting: [waitingChange({ version: "agent-w1", name: "traycer-new" })],
      }),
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

  it("keeps the Restore this version? confirmation open with Restore disabled during a list refresh, then quotes the original base even if shared advances", async () => {
    const owner = { kind: "team" as const, name: "Acme" };
    const shell = followingWithCustomHistory(owner);
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /Earlier team edits/ }),
    );
    const restore = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    await waitFor(() => expect(restore.hasAttribute("disabled")).toBe(false));
    await user.click(restore);
    const confirm = await screen.findByRole("dialog", {
      name: "Restore this version?",
    });

    shell.addVersion(
      "traycer-v3",
      { "SKILL.md": "Newer shipped copy.\n" },
      { name: "traycer-new" },
    );
    shell.skills = [
      listedSkill({
        skillId: "copy-new",
        owner,
        builtIn: { name: "traycer-new", settled: "traycer-v3" },
        shared: "traycer-v3",
        mode: "auto_update",
        inUse: null,
      }),
    ];
    const releaseList = shell.hold("list");
    try {
      act(() => {
        void harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        });
      });

      await waitFor(() => {
        expect(
          screen.getByRole("dialog", { name: "Restore this version?" }),
        ).toBe(confirm);
        expect(
          within(confirm)
            .getByRole("button", { name: "Restore" })
            .hasAttribute("disabled"),
        ).toBe(true);
      });
    } finally {
      releaseList();
    }

    await waitFor(() => {
      const data = harness.queryClient.getQueryData<{
        readonly skills: readonly { readonly shared: string | null }[];
      } | null>(skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID));
      expect(data?.skills[0]?.shared).toBe("traycer-v3");
      expect(
        within(confirm)
          .getByRole("button", { name: "Restore" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    await user.click(within(confirm).getByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "copy-new",
        base: "traycer-v2",
        version: "custom-v1",
        reason: "Restored",
      },
    ]);
  });
});

describe("sourced repository skills", () => {
  it("offers a skill brought over from a branch Follows <source>, Supervised, Self-evolving and Frozen, and asks before a changed one follows again", async () => {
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
    mountBuiltInPage(shell, true, "admin");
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
        label: "Follows acme/skills",
        description:
          "Always the repository's version. An agent's change waits for an admin.",
      },
      {
        mode: "self_evolving",
        label: "Self-evolving",
        description:
          "Agents change it at once. An update from acme/skills waits for an admin.",
      },
      {
        mode: "supervised",
        label: "Supervised",
        description:
          "Nothing changes until an admin accepts it, an update from acme/skills included.",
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
      name: "Follow acme/skills again?",
    });
    expect(
      within(confirm).getByText(
        "Agents will use the latest version from acme/skills, replacing your team's edits. Your earlier version stays in History if you want to restore it.",
      ),
    ).toBeTruthy();
    await user.click(
      within(confirm).getByRole("button", { name: "Follow acme/skills" }),
    );

    await findNotice("Set to Follows acme/skills.");
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "repo-deploy",
        mode: "auto_update",
        reason: "Switched to Follows acme/skills",
      },
    ]);
    await waitFor(() =>
      expect(modeLabelOf(dialog)).toBe("Follows acme/skills"),
    );
    expect(within(dialog).queryByText("Customized")).toBeNull();
    const rowAfter = await findListRow("repo-deploy");
    expect(within(rowAfter).queryByText("Customized")).toBeNull();
    expect(within(rowAfter).queryByLabelText("Frozen")).toBeNull();
  });

  it.each(["supervised", "frozen", "self_evolving"] as const)(
    "shows From <source> without Customized on an untouched %s repo skill and switches to Follows <source> immediately with no confirmation dialog",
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
      mountBuiltInPage(shell, true, "admin");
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
        screen.queryByRole("dialog", { name: "Follow acme/skills again?" }),
      ).toBeNull();
      await findNotice("Set to Follows acme/skills.");
      expect(shell.writes()).toEqual([
        {
          kind: "set_mode",
          skillId: "repo-untouched",
          mode: "auto_update",
          reason: "Switched to Follows acme/skills",
        },
      ]);
      await waitFor(() =>
        expect(modeLabelOf(dialog)).toBe("Follows acme/skills"),
      );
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
    mountBuiltInPage(shell, false, "editor");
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
