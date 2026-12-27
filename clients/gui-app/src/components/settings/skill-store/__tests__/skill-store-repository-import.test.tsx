import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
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
  modeSelectOf,
  mountSkillsPage,
  unmountSkillsPage,
  type ShellAnswer,
} from "./skill-store-test-support";
import {
  checked,
  choice,
  followButton,
  importButton,
  modeOf,
  optionsOfField,
  scanned,
} from "./follow-repository-test-support";
import { shownSkill } from "./add-skill-test-support";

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

/** Found, and turned to Import, with `name` ticked. */
async function pickToImport(
  user: UserEvent,
  dialog: HTMLElement,
  name: string,
): Promise<void> {
  await within(dialog).findByRole("radiogroup", { name: "Follow or import" });
  await user.click(choice(dialog, "Import"));
  await user.click(within(dialog).getByRole("checkbox", { name }));
}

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

  it("imports none until ticked, locks what is here, in use or reserved, and marks the imported rows in Shared", async () => {
    const shell = new SkillStoreShell();
    shell.repositories = [
      { follow: null, skills: [{ skillId: "existing-notes" }] },
    ];
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        skills: [
          scanned("deploy-checks", {}),
          scanned("pr-checklist", {}),
          scanned("existing-notes", { alreadyHere: true }),
          scanned("style-guide", { alreadyHere: true }),
          scanned("traycer-reserved", { reserved: true }),
        ],
      });
    shell.onRepositoryImport = () => {
      shell.skills = [
        importedSkill({
          skillId: "imp-deploy",
          name: "deploy-checks",
          version: "imp-deploy-v1",
          mode: "supervised",
          customized: false,
          source: branchSkillSource("imp-deploy-v1"),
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
        ],
        skipped: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, "acme/skills");
    await within(dialog).findByRole("radiogroup", { name: "Follow or import" });
    await user.click(choice(dialog, "Import"));
    const box = (name: string) =>
      within(dialog).getByRole("checkbox", { name });
    const state = (name: string) => [
      checked(box(name)),
      box(name).hasAttribute("disabled"),
    ];
    await waitFor(() => {
      expect(state("existing-notes")).toEqual([true, true]);
    });

    expect(state("deploy-checks")).toEqual([false, false]);
    expect(state("pr-checklist")).toEqual([false, false]);
    expect(state("style-guide")).toEqual([false, true]);
    expect(state("traycer-reserved")).toEqual([false, true]);
    for (const note of ["Already here", "Name in use", "Reserved name"])
      expect(within(dialog).getByText(note)).toBeTruthy();
    expect(importButton(dialog).hasAttribute("disabled")).toBe(true);

    await user.click(box("Pick all"));
    expect(state("deploy-checks")).toEqual([true, false]);
    expect(state("pr-checklist")).toEqual([true, false]);
    expect(state("style-guide")).toEqual([false, true]);
    expect(within(dialog).getByRole("status").textContent).toContain(
      "2 picked",
    );
    await user.click(box("pr-checklist"));
    await user.click(
      within(dialog).getByRole("button", { name: "Import 1" }),
    );

    await findNotice("Added 1 skill.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /^Add/ })).toBeNull();
    });
    expect(shell.callsTo("repository/import").map(({ body }) => body)).toEqual([
      expect.objectContaining({
        source: {
          owner: "acme",
          repo: "skills",
          refKind: "branch",
          ref: "main",
          commitSha: BRANCH_COMMIT,
          subpath: "",
        },
        skillNames: ["deploy-checks"],
        appliesTo: { kind: "environment" },
        mode: "supervised",
      }),
    ]);
    expect(
      (await findListRow("deploy-checks")).className.includes(
        "skill-row-added",
      ),
    ).toBe(true);
  });

  it("has nothing to pick where each skill found is here already", async () => {
    const shell = new SkillStoreShell();
    shell.repositories = [
      { follow: null, skills: [{ skillId: "deploy-checks" }] },
    ];
    shell.onRepositoryScan = () =>
      answered({
        ...SCANNED_DEPLOY_CHECKS,
        skills: [scanned("deploy-checks", { alreadyHere: true })],
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");

    await waitFor(() => {
      expect(
        within(dialog).getByRole("checkbox", { name: "deploy-checks" }),
      ).toBeTruthy();
    });
    expect(
      within(dialog)
        .getByRole("checkbox", { name: "Pick all" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(within(dialog).getByRole("status").textContent).toContain(
      "All its skills are here",
    );
    expect(importButton(dialog).hasAttribute("disabled")).toBe(true);
  });

  it("says what commit a link names, imports it Frozen, and offers it neither Follow nor Auto-update, also once it is here", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: PINNED_SCAN_SOURCE,
        truncated: false,
        mayPropose: true,
        skills: [scanned("pinned-lint", {})],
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
    expect(modeOf(dialog).textContent).toBe("Frozen");
    expect((await optionsOfField(user, modeOf(dialog))).map((o) => o.words))
      .toEqual([
        expect.stringMatching(/^Self-evolving/),
        expect.stringMatching(/^Supervised/),
        expect.stringMatching(/^Frozen/),
      ]);

    await user.click(
      within(dialog).getByRole("checkbox", { name: "pinned-lint" }),
    );
    await user.click(importButton(dialog));
    await findNotice("Added 1 skill.");
    expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
      mode: "frozen",
    });

    await user.click(await findListRow("pinned-lint"));
    const skillDialog = await screen.findByRole("dialog", {
      name: "pinned-lint",
    });
    await user.click(modeSelectOf(skillDialog));
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.queryByRole("option", { name: /^Auto-update/ })).toBeNull();
  });

  it("goes back to the first step on Change", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () => answered(SCANNED_DEPLOY_CHECKS);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, "acme/skills");
    await within(dialog).findByRole("switch", { name: "deploy-checks" });

    await user.click(within(dialog).getByRole("button", { name: "Change" }));

    expect(
      within(dialog).getByText("Drop a skill folder, a .zip or a SKILL.md"),
    ).toBeTruthy();
    expect(within(dialog).getByLabelText("From a repository")).toBeTruthy();
    expect(
      within(dialog).queryByRole("switch", { name: "deploy-checks" }),
    ).toBeNull();
  });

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
      await within(dialog).findByRole("switch", { name: "deploy-checks" }),
    ).toBeTruthy();

    // Once the bytes arrive the read has only microtasks left, which the
    // macrotask an async act waits for after its callback has run.
    await act(async () => {
      slow.release();
      await slow.read;
    });

    expect(followButton(dialog)).toBeTruthy();
    expect(within(dialog).queryByText(/name: dropped-notes/)).toBeNull();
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
    expect(await shownSkill(dialog, "dropped-notes")).toBeTruthy();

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
      within(dialog).queryByRole("switch", { name: "deploy-checks" }),
    ).toBeNull();
  });

  it("picks at most 64 of a longer scan, and frees a pick once one is taken off", async () => {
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
    await within(dialog).findByRole("radiogroup", { name: "Follow or import" });
    await user.click(choice(dialog, "Import"));
    const limit =
      "Up to 64 skills can be imported at once. Deselect one to choose another.";
    const box = (name: string) =>
      within(dialog).getByRole("checkbox", { name });
    expect(within(dialog).queryByText(limit)).toBeNull();

    await user.click(box("Pick all"));

    expect(within(dialog).getByText(limit)).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Import 64" }),
    ).toBeTruthy();
    expect(checked(box("skill-65"))).toBe(false);
    expect(box("skill-65").hasAttribute("disabled")).toBe(true);
    await user.click(box("skill-01"));
    expect(within(dialog).queryByText(limit)).toBeNull();
    await user.click(box("skill-65"));
    expect(checked(box("skill-65"))).toBe(true);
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

    await pickToImport(user, dialog, "skill-01");

    await user.click(importButton(dialog));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      `Couldn't import these skills. ${cause}`,
    );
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

      await pickToImport(user, dialog, "deploy-checks");
      await user.click(importButton(dialog));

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

    await pickToImport(user, dialog, "deploy-checks");
    expect(within(dialog).queryByText(/pull request/i)).toBeNull();
    await user.click(importButton(dialog));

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

    await within(dialog).findByRole("radiogroup", { name: "Follow or import" });
    expect(document.activeElement).toBe(dialog);
  });
});
