import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import {
  BRANCH_COMMIT,
  BRANCH_SCAN_SOURCE,
  openAddSkillDialog,
  submitRepoInput,
  PINNED_COMMIT,
  branchSkillSource,
  importedSkill,
  pinnedSkillSource,
} from "./skill-repository-import-test-support";
import {
  SkillStoreShell,
  answered,
  dropFiles,
  findListRow,
  findNotice,
  labeledModeSelectOf,
  modeSelectOf,
  modeTooltipTriggerOf,
  modeValue,
  mountSkillsPage,
  tooltipOf,
  unmountSkillsPage,
  type ShellAnswer,
  PICKER_NAME,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
});

const PINNED_SCAN_SOURCE = {
  label: "acme/skills",
  owner: "acme",
  repo: "skills",
  refKind: "pinned" as const,
  ref: PINNED_COMMIT,
  commitSha: PINNED_COMMIT,
  subpath: "",
};

function skillMarkdownFor(name: string): string {
  return `---\nname: ${name}\ndescription: Dropped by hand.\n---\nSteps.\n`;
}

/**
 * A SKILL.md whose bytes arrive only once `release` is called, so a test
 * decides when its read ends relative to what the person does next. `read` is
 * what the dialog awaits for those bytes.
 */
function slowSkillFile(name: string): {
  readonly file: File;
  readonly release: () => void;
  readonly read: Promise<ArrayBufferLike>;
} {
  const markdown = skillMarkdownFor(name);
  const file = new File([markdown], "SKILL.md");
  const gate = Promise.withResolvers<void>();
  const bytes = new TextEncoder().encode(markdown);
  const read = gate.promise.then(() => bytes.buffer);
  Object.defineProperty(file, "arrayBuffer", { value: () => read });
  return {
    file,
    read,
    release: () => {
      gate.resolve();
    },
  };
}

const SCANNED_DEPLOY_CHECKS = {
  outcome: "ok",
  source: BRANCH_SCAN_SOURCE,
  truncated: false,
  skills: [
    {
      name: "deploy-checks",
      description: "Check deploy steps.",
      path: "skills/deploy-checks",
      alreadyHere: false,
      reserved: false,
    },
  ],
};

/** The scanned skill at a zero-based position of a long scan: `skill-01`, … */
function skillAt(index: number) {
  const name = `skill-${String(index + 1).padStart(2, "0")}`;
  return {
    name,
    description: `Instructions for ${name}.`,
    path: `skills/${name}`,
    alreadyHere: false,
    reserved: false,
  };
}

describe("Add skill from a repository", () => {
  it("renders the or divider, repository input placeholder, and Find skills button", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);

    expect(within(dialog).getByText("or")).toBeTruthy();
    const input = within(dialog).getByLabelText("From a repository");
    expect(input.getAttribute("placeholder")).toBe(
      "owner/repo, or a link to a repository or a folder in it",
    );
    const findButton = within(dialog).getByRole("button", {
      name: "Find skills",
    });
    expect(findButton.hasAttribute("disabled")).toBe(true);

    await user.type(input, "acme/skills");
    expect(findButton.hasAttribute("disabled")).toBe(false);
  });

  it("scans a public branch repo, ticks and locks Already here skills, disables reserved traycer- ones, presets Who gets it, starts the setting on Auto-update, and highlights all imported rows", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        skills: [
          {
            name: "deploy-checks",
            description: "Check deploy steps.",
            path: "skills/deploy-checks",
            alreadyHere: false,
            reserved: false,
          },
          {
            name: "pr-checklist",
            description: "Check PR readiness.",
            path: "skills/pr-checklist",
            alreadyHere: false,
            reserved: false,
          },
          {
            name: "existing-notes",
            description: "Already present in Acme.",
            path: "skills/existing-notes",
            alreadyHere: true,
            reserved: false,
          },
          {
            name: "traycer-reserved",
            description: "Uses reserved prefix.",
            path: "skills/traycer-reserved",
            alreadyHere: false,
            reserved: true,
          },
        ],
      });
    shell.onRepositoryImport = () => {
      shell.skills = [
        importedSkill({
          skillId: "imp-deploy",
          name: "deploy-checks",
          version: "imp-deploy-v1",
          mode: "auto_update",
          customized: false,
          source: branchSkillSource("imp-deploy-v1"),
          waiting: [],
        }),
        importedSkill({
          skillId: "imp-pr",
          name: "pr-checklist",
          version: "imp-pr-v1",
          mode: "auto_update",
          customized: false,
          source: branchSkillSource("imp-pr-v1"),
          waiting: [],
        }),
      ];
      return answered({
        outcome: "imported",
        skills: [
          {
            skillId: "imp-deploy",
            name: "deploy-checks",
            version: "imp-deploy-v1",
            status: "live",
          },
          {
            skillId: "imp-pr",
            name: "pr-checklist",
            version: "imp-pr-v1",
            status: "live",
          },
        ],
        skipped: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");

    expect(await within(dialog).findByText("deploy-checks")).toBeTruthy();
    const deployBox = within(dialog).getByRole("checkbox", {
      name: "deploy-checks",
    });
    const prBox = within(dialog).getByRole("checkbox", {
      name: "pr-checklist",
    });
    const existingBox = within(dialog).getByRole("checkbox", {
      name: "existing-notes",
    });
    const reservedBox = within(dialog).getByRole("checkbox", {
      name: "traycer-reserved",
    });
    expect(deployBox.getAttribute("aria-checked")).toBe("true");
    expect(deployBox.hasAttribute("disabled")).toBe(false);
    expect(prBox.getAttribute("aria-checked")).toBe("true");
    expect(existingBox.getAttribute("aria-checked")).toBe("true");
    expect(existingBox.hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByText("Already here")).toBeTruthy();
    expect(reservedBox.getAttribute("aria-checked")).toBe("false");
    expect(reservedBox.hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByText("Reserved name")).toBeTruthy();
    // jsdom draws no opacity, so the rows are compared: the one that is here is
    // as strong as one that can be ticked, and the reserved one is not.
    const opacityOf = (box: HTMLElement) =>
      [...(box.closest("label")?.classList ?? [])].filter((name) =>
        name.startsWith("opacity-"),
      );
    expect(opacityOf(existingBox)).toEqual(opacityOf(deployBox));
    expect(opacityOf(reservedBox)).not.toEqual(opacityOf(deployBox));

    // The one that is here is not counted, and the header's box leaves it be.
    const found = within(dialog).getByRole("group", { name: "Skills found" });
    expect(within(found).getByText("2 of 2")).toBeTruthy();
    await user.click(
      within(found).getByRole("checkbox", { name: "Clear selection" }),
    );
    expect(within(found).getByText("0 of 2")).toBeTruthy();
    expect(existingBox.getAttribute("aria-checked")).toBe("true");
    await user.click(
      within(found).getByRole("checkbox", { name: "Select all" }),
    );
    expect(within(found).getByText("2 of 2")).toBeTruthy();
    expect(existingBox.getAttribute("aria-checked")).toBe("true");

    // It starts on All of Acme, not on Acme and everyone's Personal.
    expect(
      within(dialog).getByRole("button", {
        name: `${PICKER_NAME} All of Acme`,
      }),
    ).toBeTruthy();
    expect(
      within(dialog).queryByText("Acme and everyone's Personal"),
    ).toBeNull();

    // An import starts on Auto-update, though new skills here start Supervised.
    const setting = labeledModeSelectOf(dialog, "Skill setting");
    expect(modeValue(setting)).toBe("Auto-update");
    expect(within(dialog).queryByText("Changes")).toBeNull();
    await user.click(setting);
    expect(
      await screen.findByRole("option", { name: /^Auto-update/ }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      expect.stringMatching(/^Auto-update/),
      expect.stringMatching(/^Supervised/),
      expect.stringMatching(/^Self-evolving/),
      expect.stringMatching(/^Frozen/),
    ]);
    await user.keyboard("{Escape}");

    await user.click(
      within(dialog).getByRole("button", { name: "Add 2 skills" }),
    );

    await findNotice("Added 2 skills.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    expect(shell.callsTo("repository/import")).toHaveLength(1);
    expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
      source: {
        owner: "acme",
        repo: "skills",
        refKind: "branch",
        ref: "main",
        commitSha: BRANCH_COMMIT,
        subpath: "",
      },
      skillNames: ["deploy-checks", "pr-checklist"],
      appliesTo: { kind: "environment" },
      mode: "auto_update",
    });
    expect(useJustAddedSkillStore.getState().skillIds).toEqual(
      new Set(["imp-deploy", "imp-pr"]),
    );
    expect(
      (await findListRow("deploy-checks")).className.includes(
        "skill-row-added",
      ),
    ).toBe(true);
    expect(
      (await findListRow("pr-checklist")).className.includes("skill-row-added"),
    ).toBe(true);
  });

  it("shows every box ticked and locked, the header's too, where each skill found is here already", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        ...SCANNED_DEPLOY_CHECKS,
        skills: SCANNED_DEPLOY_CHECKS.skills.map((skill) => ({
          ...skill,
          alreadyHere: true,
        })),
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");

    const found = await within(dialog).findByRole("group", {
      name: "Skills found",
    });
    expect(
      within(found)
        .getAllByRole("checkbox")
        .map((box) => [
          box.getAttribute("aria-checked"),
          box.hasAttribute("disabled"),
        ]),
    ).toEqual([
      ["true", true],
      ["true", true],
    ]);
    expect(
      within(dialog)
        .getByRole("button", { name: "Add 0 skills" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("shows the pinned commit note, starts a pinned import Frozen, and never offers it Follow or Auto-update, in the import dialog or the opened skill", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: PINNED_SCAN_SOURCE,
        truncated: false,
        mayPropose: true,
        skills: [
          {
            name: "pinned-lint",
            description: "Pinned lint rules.",
            path: "skills/pinned-lint",
            alreadyHere: false,
            reserved: false,
          },
        ],
      });
    shell.onRepositoryImport = () => {
      shell.skills = [
        importedSkill({
          skillId: "imp-pinned",
          name: "pinned-lint",
          version: "imp-pinned-v1",
          mode: "frozen",
          customized: false,
          source: pinnedSkillSource("imp-pinned-v1"),
          waiting: [],
        }),
      ];
      shell.addVersion(
        "imp-pinned-v1",
        { "SKILL.md": "# Pinned lint\n" },
        { name: "pinned-lint" },
      );
      return answered({
        outcome: "imported",
        skills: [
          {
            skillId: "imp-pinned",
            name: "pinned-lint",
            version: "imp-pinned-v1",
            status: "live",
          },
        ],
        skipped: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(
      user,
      dialog,
      `https://github.com/acme/skills/tree/${PINNED_COMMIT}`,
    );

    expect(
      await within(dialog).findByText(
        "Taken at commit 1234567. It will not update.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("radiogroup", { name: "Follow or import" }),
    ).toBeNull();
    const setting = labeledModeSelectOf(dialog, "Skill setting");
    expect(modeValue(setting)).toBe("Frozen");
    await user.click(setting);
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.queryByRole("option", { name: /^Auto-update/ })).toBeNull();
    expect(screen.getByRole("option", { name: /^Self-evolving/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /^Supervised/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /^Frozen/ })).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(
      within(dialog).getByRole("button", { name: "Add 1 skill" }),
    );
    await findNotice("Added 1 skill.");
    expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
      mode: "frozen",
    });

    await user.click(await findListRow("pinned-lint"));
    const skillDialog = await screen.findByRole("dialog", {
      name: "pinned-lint",
    });
    const detailChanges = modeSelectOf(skillDialog);
    await user.click(detailChanges);
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.queryByRole("option", { name: /^Auto-update/ })).toBeNull();
  });

  it.each([
    {
      taken: "from a branch",
      source: BRANCH_SCAN_SOURCE,
      shown: "Supervised",
      sent: "supervised",
    },
    {
      taken: "at a commit",
      source: PINNED_SCAN_SOURCE,
      shown: "Frozen",
      sent: "frozen",
    },
  ] as const)(
    "locks the setting to $shown with member tooltip and says Sent for approval when a member imports a skill $taken where new skills start Supervised",
    async ({ source, shown, sent }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = false;
      shell.newSkillsMode = "supervised";
      shell.onRepositoryScan = () =>
        answered({
          outcome: "ok",
          source,
          truncated: false,
          skills: [
            {
              name: "member-import",
              description: "Proposed by a member.",
              path: "skills/member-import",
              alreadyHere: false,
              reserved: false,
            },
          ],
        });
      shell.onRepositoryImport = () =>
        answered({
          outcome: "imported",
          skills: [
            {
              skillId: "imp-waiting",
              name: "member-import",
              version: "imp-waiting-v1",
              status: "waiting",
            },
          ],
          skipped: [],
        });
      mountSkillsPage(shell, "team", "editor");
      const user = userEvent.setup();
      const dialog = await openAddSkillDialog(user);

      await submitRepoInput(user, dialog, "acme/skills");
      await within(dialog).findByText("member-import");

      const setting = labeledModeSelectOf(dialog, "Skill setting");
      expect(modeValue(setting)).toBe(shown);
      expect(setting.hasAttribute("disabled")).toBe(true);
      const tip = modeTooltipTriggerOf(setting);
      if (tip === null) {
        throw new Error("Expected member-only tooltip trigger on the setting.");
      }
      expect(await tooltipOf(tip)).toBe("Only admins change this.");

      await user.click(
        within(dialog).getByRole("button", { name: "Add 1 skill" }),
      );

      await findNotice("Sent for approval");
      expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
        mode: sent,
      });
      expect(useJustAddedSkillStore.getState().skillIds.size).toBe(0);
    },
  );

  it("keeps the scanned repository when a file read that began before Find skills ends after it", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () => answered(SCANNED_DEPLOY_CHECKS);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    const slow = slowSkillFile("dropped-notes");

    dropFiles(dialog, [slow.file]);
    await submitRepoInput(user, dialog, "acme/skills");
    expect(
      await within(dialog).findByRole("checkbox", { name: "deploy-checks" }),
    ).toBeTruthy();

    // Once the bytes arrive the read has only microtasks left, which the
    // macrotask an async act waits for after its callback has run.
    await act(async () => {
      slow.release();
      await slow.read;
    });

    expect(
      within(dialog).getByRole("button", { name: "Add 1 skill" }),
    ).toBeTruthy();
    expect(within(dialog).queryByText("dropped-notes")).toBeNull();
  });

  it("keeps the file dropped after Find skills when the scan ends later", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () => answered(SCANNED_DEPLOY_CHECKS);
    const releaseScan = shell.hold("repository/scan");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");
    dropFiles(dialog, [
      new File([skillMarkdownFor("dropped-notes")], "SKILL.md"),
    ]);
    expect(await within(dialog).findByText("dropped-notes")).toBeTruthy();

    releaseScan();
    await user.click(within(dialog).getByRole("button", { name: "Replace" }));

    // Find skills is enabled again once the scan has ended. A scan that was
    // kept would have shown its repository here in place of the drop area.
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Find skills" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      within(dialog).queryByRole("checkbox", { name: "deploy-checks" }),
    ).toBeNull();
  });

  it("selects at most 64 skills of a longer scan and frees a choice once one is deselected", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        skills: Array.from({ length: 65 }, (_, index) => skillAt(index)),
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");

    const first = await within(dialog).findByRole("checkbox", {
      name: "skill-01",
    });
    const last = within(dialog).getByRole("checkbox", { name: "skill-65" });
    const limitNotice =
      "Up to 64 skills can be imported at once. Deselect one to choose another.";
    expect(within(dialog).getByText(limitNotice)).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Add 64 skills" }),
    ).toBeTruthy();
    expect(first.getAttribute("aria-checked")).toBe("true");
    expect(first.hasAttribute("disabled")).toBe(false);
    expect(last.getAttribute("aria-checked")).toBe("false");
    expect(last.hasAttribute("disabled")).toBe(true);

    await user.click(first);

    expect(first.getAttribute("aria-checked")).toBe("false");
    expect(within(dialog).queryByText(limitNotice)).toBeNull();
    expect(last.hasAttribute("disabled")).toBe(false);
    await user.click(last);
    expect(last.getAttribute("aria-checked")).toBe("true");
  });

  it.each<{
    readonly who: string;
    readonly role: "admin" | "editor";
    readonly source: typeof BRANCH_SCAN_SOURCE | typeof PINNED_SCAN_SOURCE;
  }>([
    { who: "a member", role: "editor", source: BRANCH_SCAN_SOURCE },
    {
      who: "an admin who links a tag or a commit",
      role: "admin",
      source: PINNED_SCAN_SOURCE,
    },
  ])(
    "says to $who that no skills were found, and offers no Follow",
    async ({ role, source }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = role === "admin";
      shell.onRepositoryScan = () =>
        answered({
          outcome: "empty",
          source,
          mayPropose: true,
          isPublic: false,
        });
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      const dialog = await openAddSkillDialog(user);

      await submitRepoInput(user, dialog, "acme/empty-repo");

      expect(
        await within(dialog).findByText(
          "No skills found here. A skill folder needs a SKILL.md with a name and a description.",
        ),
      ).toBeTruthy();
      expect(
        within(dialog).queryByRole("button", { name: "Follow" }),
      ).toBeNull();
    },
  );

  it.each([
    {
      name: "invalid input",
      input: "not a repo url",
      answer: { outcome: "invalid_input" },
      message: "Enter owner/repo or a GitHub link to a repository or folder.",
    },
    {
      name: "non-GitHub URL",
      input: "https://gitlab.com/acme/skills",
      answer: { outcome: "unsupported_host" },
      message: "Only GitHub repositories are supported right now.",
    },
  ])("shows the inline error for $name", async ({ input, answer, message }) => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () => answered(answer);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, input);

    expect(await within(dialog).findByText(message)).toBeTruthy();
  });

  it("says to a member why each skill could not be read, in place of No skills found, where none could", async () => {
    const messages = [
      "The header of skills/deploy/SKILL.md is not valid. Put a description with a colon in quotes.",
      "skills/ship/SKILL.md is too large to read.",
    ];
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.onRepositoryScan = () =>
      answered({
        outcome: "empty",
        source: BRANCH_SCAN_SOURCE,
        unreadable: messages.map((message, index) => ({
          file: `skills/${String(index)}/SKILL.md`,
          message,
        })),
      });
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");

    const said = await within(dialog).findByRole("alert");
    for (const message of messages)
      expect(within(said).getByText(message)).toBeTruthy();
    expect(within(dialog).queryByText(/No skills found here/)).toBeNull();
  });

  it.each([
    {
      answer: "why it could not read the repository",
      body: {
        code: "skill_repository_ref_not_found",
        error: "There is no branch or tag mian in acme/skills.",
      },
      status: 400,
      shown: "There is no branch or tag mian in acme/skills.",
    },
    {
      answer: "a failure of its own",
      body: { code: "internal_error", error: "Internal server error" },
      status: 500,
      shown: "Couldn't read this repository. Try again in a moment.",
    },
  ])(
    "says what a person can use when the server answers a search with $answer",
    async ({ body, status, shown }) => {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () => ({ status, body });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openAddSkillDialog(user);

      await submitRepoInput(user, dialog, "acme/skills");

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        shown,
      );
    },
  );

  it("says why the repository could not be read when an import fails", async () => {
    const cause = "GitHub is limiting requests. Try again later.";
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        skills: [skillAt(0)],
      });
    shell.onRepositoryImport = () => ({
      status: 400,
      body: { code: "skill_repository_rate_limited", error: cause },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, "acme/skills");

    await user.click(
      await within(dialog).findByRole("button", { name: "Add 1 skill" }),
    );

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      `Couldn't import these skills. ${cause}`,
    );
  });

  it("counts what is ticked of all that can come, and ticks at most 64 or none with the header's box", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        skills: Array.from({ length: 90 }, (_, index) => skillAt(index)),
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, "acme/skills");
    const found = await within(dialog).findByRole("group", {
      name: "Skills found",
    });
    const boxes = within(found).getAllByRole("checkbox");
    const rows = boxes.slice(1);
    const ticked = () =>
      rows.filter((box) => box.getAttribute("aria-checked") === "true").length;
    const header = (name: "Select all" | "Clear selection") =>
      within(found).getByRole("checkbox", { name });

    expect(within(found).getByText("64 of 90")).toBeTruthy();
    expect(ticked()).toBe(64);

    await user.click(header("Clear selection"));
    expect(within(found).getByText("0 of 90")).toBeTruthy();
    expect(ticked()).toBe(0);
    expect(
      within(dialog)
        .getByRole("button", { name: "Add 0 skills" })
        .hasAttribute("disabled"),
    ).toBe(true);

    for (const row of rows.slice(0, 3)) await user.click(row);
    expect(within(found).getByText("3 of 90")).toBeTruthy();

    await user.click(header("Clear selection"));
    await user.click(header("Select all"));
    expect(within(found).getByText("64 of 90")).toBeTruthy();
    expect(ticked()).toBe(64);
  });

  it.each<{
    readonly answer: string;
    readonly came: readonly string[];
    readonly leftOut: { readonly tooLarge?: readonly string[] };
    readonly notice: string;
    readonly said: string | null;
  }>([
    {
      answer: "names some",
      came: ["deploy", "review"],
      leftOut: { tooLarge: ["big", "huge"] },
      notice: "Added 2 skills.",
      said: "Not added, too large for a skill: big, huge.",
    },
    {
      answer: "names one, and the others were here by then",
      came: [],
      leftOut: { tooLarge: ["big"] },
      notice: "No skills were added.",
      said: "Not added, too large for a skill: big.",
    },
    {
      answer: "names none",
      came: ["deploy", "review"],
      leftOut: { tooLarge: [] },
      notice: "Added 2 skills.",
      said: null,
    },
    {
      answer: "is from a server that does not say",
      came: ["deploy", "review"],
      leftOut: {},
      notice: "Added 2 skills.",
      said: null,
    },
  ])(
    "says with what came which skills were too large, where the answer $answer",
    async ({ came, leftOut, notice, said }) => {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () => answered(SCANNED_DEPLOY_CHECKS);
      shell.onRepositoryImport = () =>
        answered({
          outcome: "imported",
          skills: came.map((name) => ({
            skillId: name,
            name,
            version: `${name}-v1`,
            status: "live",
          })),
          skipped: [],
          ...leftOut,
        });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openAddSkillDialog(user);
      await submitRepoInput(user, dialog, "acme/skills");

      await user.click(
        await within(dialog).findByRole("button", { name: "Add 1 skill" }),
      );

      expect(
        within(await findNotice(notice)).queryByText(/too large/)
          ?.textContent ?? null,
      ).toBe(said);
    },
  );

  it("imports the skills here, with no pull request, while new skills made in Traycer become pull requests", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsIn = { sourceId: "source-1" };
    shell.repositories = [{ owner: "acme", repo: "home", skills: [] }];
    shell.onRepositoryScan = () => answered(SCANNED_DEPLOY_CHECKS);
    shell.onRepositoryImport = () =>
      answered({ outcome: "imported", skills: [], skipped: [] });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, "acme/skills");

    const add = await within(dialog).findByRole("button", {
      name: "Add 1 skill",
    });
    expect(within(dialog).queryByText(/pull request/i)).toBeNull();
    await user.click(add);

    // None came: each was here by the time of the import.
    expect(
      await findNotice("All selected skills are already here."),
    ).toBeTruthy();
    expect(shell.callsTo("repository/import")).toHaveLength(1);
    expect(shell.writes()).toEqual([]);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });
});

describe("the keyboard after Find skills", () => {
  it.each<{ readonly ends: string; readonly answer: ShellAnswer }>([
    {
      ends: "an error",
      answer: { status: 500, body: { code: "internal_error" } },
    },
    {
      ends: "a repository that can't be read",
      answer: answered({
        outcome: "unreadable",
        owner: "acme",
        repo: "skills",
        canConnect: false,
      }),
    },
    {
      ends: "no skills",
      answer: answered({ outcome: "empty", source: PINNED_SCAN_SOURCE }),
    },
  ])(
    "is back in the field after each of two searches that end in $ends",
    async ({ answer }) => {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () => answer;
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openAddSkillDialog(user);
      const field = within(dialog).getByRole("textbox", {
        name: "From a repository",
      });

      // By the button first, then by Enter in the field it came back to: the
      // first answer is still shown while the second is looked for.
      for (const find of [
        () => submitRepoInput(user, dialog, "acme/skills"),
        () => user.keyboard("{Enter}"),
      ]) {
        const release = shell.hold("repository/scan");
        await find();
        expect(field.hasAttribute("disabled")).toBe(true);
        // A browser takes the keyboard from a field turned off; jsdom does not.
        act(() => dialog.focus());

        release();

        await waitFor(() => {
          expect(document.activeElement).toBe(field);
        });
      }
      expect(shell.callsTo("repository/scan")).toHaveLength(2);
    },
  );

  it("stays closed on a touch screen, where it would cover the reason", async () => {
    const matchMedia = window.matchMedia.bind(window);
    const touch = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) =>
        query === "(pointer: coarse)"
          ? { ...matchMedia(query), matches: true }
          : matchMedia(query),
      );
    try {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () =>
        answered({ outcome: "empty", source: PINNED_SCAN_SOURCE });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openAddSkillDialog(user);
      const release = shell.hold("repository/scan");
      await submitRepoInput(user, dialog, "acme/skills");
      act(() => dialog.focus());

      release();

      await within(dialog).findByRole("alert");
      expect(document.activeElement).toBe(dialog);
    } finally {
      touch.mockRestore();
    }
  });

  it("is not moved by a search that finds skills", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () => answered(SCANNED_DEPLOY_CHECKS);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    const release = shell.hold("repository/scan");
    await submitRepoInput(user, dialog, "acme/skills");
    act(() => dialog.focus());

    release();

    await within(dialog).findByRole("group", { name: "Skills found" });
    expect(document.activeElement).toBe(dialog);
  });
});
