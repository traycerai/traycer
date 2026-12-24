import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { RELEASE_BOT, TEAM_OWNER, skillOn } from "./skill-list-world";
import {
  ACME_PLACE,
  botRow,
  environmentRow,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  chooseMode,
  dropFiles,
  findListRow,
  searchBoxText,
  findNotice,
  labeledModeSelectOf,
  listedSkill,
  minutesAgo,
  modeTooltipTriggerOf,
  modeValue,
  mountSkillsPage,
  mountSkillsPageInApp,
  mountSkillsPageWithHandlers,
  noticeIsShown,
  tooltipOf,
  unmountSkillsPage,
} from "./skill-store-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";

const encoder = new TextEncoder();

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

function skillMarkdown(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\nSteps.\n`;
}

function makeFile(name: string, bytes: Uint8Array): File {
  return new File([new Uint8Array(bytes)], name);
}

function giveFolderPicker(dialog: HTMLElement, files: readonly File[]): void {
  const folderInput = dialog.querySelector("input[webkitdirectory]");
  if (!(folderInput instanceof HTMLInputElement)) {
    throw new Error("expected the folder chooser input");
  }
  fireEvent.change(folderInput, { target: { files } });
}

function chooseFolder(
  dialog: HTMLElement,
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): void {
  // jsdom gives a File no webkitRelativePath, which a real folder pick sets.
  const chosen = files.map(({ path, bytes }) => {
    const file = makeFile(path.split("/").at(-1) ?? path, bytes);
    Object.defineProperty(file, "webkitRelativePath", { value: path });
    return file;
  });
  giveFolderPicker(dialog, chosen);
}

describe("Add skill dialog", () => {
  it("opens with the environment name and drop area, rejects bad drops, and shows a good drop with file count and Replace", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    expect(within(dialog).getByText("Acme")).toBeTruthy();
    expect(
      within(dialog).getByText("Drop a skill folder, a .zip or a SKILL.md"),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Choose file" }),
    ).toBeTruthy();

    dropFiles(dialog, [makeFile("notes.txt", encoder.encode("not a skill"))]);
    expect(
      await within(dialog).findByText(
        "notes.txt is not a skill. It needs a SKILL.md with a name and a description.",
      ),
    ).toBeTruthy();

    const zipBytes = zipSync({
      "deploy-notes/SKILL.md": encoder.encode(
        skillMarkdown("deploy-notes", "Checklist before shipping."),
      ),
      "deploy-notes/guide.md": encoder.encode("Extra guide.\n"),
    });
    dropFiles(dialog, [makeFile("deploy-notes.zip", zipBytes)]);

    expect(await within(dialog).findByText("deploy-notes.zip")).toBeTruthy();
    expect(within(dialog).getByText("· 2 files")).toBeTruthy();
    expect(within(dialog).getByText("deploy-notes")).toBeTruthy();
    expect(within(dialog).getByText("Checklist before shipping.")).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Applies to All of Acme" }),
    ).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Replace" }));
    expect(
      within(dialog).getByText("Drop a skill folder, a .zip or a SKILL.md"),
    ).toBeTruthy();
  });

  it("starts Applies to on the whole environment and sends create with what is chosen", async () => {
    const shell = new SkillStoreShell();
    shell.places = [
      environmentRow(ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    shell.onWrite = () => answered({ outcome: "live", skillId: "skill-bot-1" });
    mountSkillsPageInApp(shell, "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    const md = skillMarkdown("release-check", "Verify release artifacts.");
    dropFiles(dialog, [makeFile("SKILL.md", encoder.encode(md))]);

    await user.click(
      await within(dialog).findByRole("button", {
        name: "Applies to All of Acme",
      }),
    );
    const panel = await screen.findByRole("dialog", { name: "Applies to" });
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    expect(
      await within(dialog).findByRole("button", {
        name: "Applies to Only Release bot",
      }),
    ).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Added")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "create",
        places: [
          { kind: "bot", taskId: "task-release", chatId: "chat-release" },
        ],
        files: [{ path: "SKILL.md", content: btoa(md) }],
        reason: "Added",
        mode: "self_evolving",
      },
    ]);
  });

  it("blocks adding a name the environment already uses", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "existing-skill" })];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("existing-skill", "Duplicate ordinary.")),
      ),
    ]);

    expect(
      await within(dialog).findByText("Already here. Rename it in the file."),
    ).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "Add" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it.each([
    { name: "traycer-review", held: "a bot's own copy has" },
    { name: "traycer-browser", held: "no row has" },
  ])(
    "says $name is one of Traycer's names, which $held, and blocks adding it",
    async ({ name }) => {
      const shell = new SkillStoreShell();
      shell.skills = [skillOn(TEAM_OWNER, "traycer-review", [RELEASE_BOT])];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await findListRow("traycer-review");

      const dialog = await openAddSkillDialog(user);
      dropFiles(dialog, [
        makeFile("SKILL.md", encoder.encode(skillMarkdown(name, "Mine."))),
      ]);

      expect(
        await within(dialog).findByText(
          "Names that start with traycer- are Traycer's. Rename it in the file.",
        ),
      ).toBeTruthy();
      expect(
        within(dialog).queryByText("Already here. Rename it in the file."),
      ).toBeNull();
      expect(
        within(dialog)
          .getByRole("button", { name: "Add" })
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );

  it("keeps Add disabled and shows no Already here until the environment's skill list is read, then enables Add for a free name", async () => {
    const shell = new SkillStoreShell();
    const releaseList = shell.hold("list");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await within(dialog).findByText("deploy-notes");

    expect(
      within(dialog)
        .getByRole("button", { name: "Add" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(dialog).queryByText("Already here. Rename it in the file."),
    ).toBeNull();

    releaseList();

    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Add" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      within(dialog).queryByText("Already here. Rename it in the file."),
    ).toBeNull();
  });

  it("creates the skill on live, says Added, closes, marks the new skill id for its tint, and does not flash Already here while pending", async () => {
    const shell = new SkillStoreShell();
    const md = skillMarkdown("deploy-notes", "Checklist before shipping.");
    const deletedGate: { release: (() => void) | null } = { release: null };
    shell.onWrite = () => {
      shell.skills = [
        listedSkill({
          skillId: "new-skill-42",
          inUse: {
            version: "new-skill-42-v1",
            name: "deploy-notes",
            description: "Checklist before shipping.",
            places: [WHOLE_ENVIRONMENT],
            changedAt: minutesAgo(0),
          },
        }),
      ];
      // Hold deleted so the list refresh completes while Add is still pending.
      deletedGate.release = shell.hold("deleted");
      return answered({ outcome: "live", skillId: "new-skill-42" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [makeFile("SKILL.md", encoder.encode(md))]);
    await within(dialog).findByText("deploy-notes");

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    // Wait for the list refresh to render the new row while Add is still pending.
    expect(await findListRow("deploy-notes")).toBeTruthy();
    expect(
      within(dialog).queryByText("Already here. Rename it in the file."),
    ).toBeNull();

    if (deletedGate.release === null) throw new Error("expected deleted hold");
    deletedGate.release();

    expect(await findNotice("Added")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    expect(useJustAddedSkillStore.getState().skillIds).toEqual(
      new Set(["new-skill-42"]),
    );
    expect(
      (await findListRow("deploy-notes")).className.includes("skill-row-added"),
    ).toBe(true);
    expect(shell.writes()).toEqual([
      {
        kind: "create",
        places: [{ kind: "environment", environmentId: ENVIRONMENT_ID }],
        files: [{ path: "SKILL.md", content: btoa(md) }],
        reason: "Added",
        mode: "self_evolving",
      },
    ]);
  });

  it("then empties the list's search and ticks, opens its headings and brings the new row into view", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    const shell = new SkillStoreShell();
    shell.skills = [
      skillOn(TEAM_OWNER, "release-notes", [
        { ...RELEASE_BOT, taskName: "Release 2.1" },
      ]),
      skillOn(TEAM_OWNER, "style-guide", [WHOLE_ENVIRONMENT]),
    ];
    shell.onWrite = () => {
      shell.skills = [
        ...shell.skills,
        skillOn(TEAM_OWNER, "deploy-notes", [WHOLE_ENVIRONMENT]),
      ];
      return answered({ outcome: "live", skillId: "deploy-notes" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("style-guide");
    // Grouped, with every heading folded, a bot ticked and a search typed.
    await user.click(screen.getByRole("button", { name: /^Group by/ }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Who gets it" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Filter Who gets it" }),
    );
    const filter = await screen.findByRole("dialog", {
      name: "Filter Who gets it",
    });
    await user.click(within(filter).getByRole("button", { name: "Its bots" }));
    await user.click(
      within(filter).getByRole("checkbox", { name: /^Release bot/ }),
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^Group by/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Fold all" }));
    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "release",
    );

    const dialog = await openAddSkillDialog(user);
    const md = skillMarkdown("deploy-notes", "Checklist before shipping.");
    dropFiles(dialog, [makeFile("SKILL.md", encoder.encode(md))]);
    await within(dialog).findByText("deploy-notes");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    const row = await findListRow("deploy-notes");
    expect(searchBoxText()).toBe("");
    expect(
      screen.getByRole("button", { name: "Filter Who gets it" }).textContent,
    ).toBe("");
    const table = screen.getByRole("table", { name: "Skills" });
    for (const heading of [/^All of Acme/, /^Release 2\.1/])
      expect(
        within(table).getByRole("button", { name: heading, expanded: true }),
      ).toBeTruthy();
    expect(row.className).toContain("skill-row-added");
    await waitFor(() => {
      expect(scrolled.mock.contexts).toContain(row.closest('[role="row"]'));
    });
    scrolled.mockRestore();
  });

  it("shows a member how new skills start, locked, sends no mode of theirs, and says Sent for approval on waiting", async () => {
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.newSkillsMode = "supervised";
    shell.onWrite = () => answered({ outcome: "waiting", skillId: "w-1" });
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await within(dialog).findByText("deploy-notes");
    await waitFor(() => {
      expect(modeValue(labeledModeSelectOf(dialog, "Skill setting"))).toBe(
        "Supervised",
      );
    });
    const setting = labeledModeSelectOf(dialog, "Skill setting");
    expect(setting.hasAttribute("disabled")).toBe(true);
    const tip = modeTooltipTriggerOf(setting);
    if (tip === null) throw new Error("expected the member's tooltip");
    expect(await tooltipOf(tip)).toBe("Only admins change this.");

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Sent for approval")).toBeTruthy();
    expect(shell.writes()).toMatchObject([{ kind: "create", mode: null }]);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });

  it("offers an admin Self-evolving, Supervised and Frozen for a skill added by hand, starting on how new skills start here", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    shell.onWrite = () => answered({ outcome: "live", skillId: "by-hand" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await within(dialog).findByText("deploy-notes");
    await waitFor(() => {
      expect(modeValue(labeledModeSelectOf(dialog, "Skill setting"))).toBe(
        "Supervised",
      );
    });
    expect(within(dialog).queryByText("Changes")).toBeNull();

    await user.click(labeledModeSelectOf(dialog, "Skill setting"));
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      expect.stringMatching(/^Self-evolving/),
      expect.stringMatching(/^Supervised/),
      expect.stringMatching(/^Frozen/),
    ]);
    await user.keyboard("{Escape}");
    await chooseMode(user, dialog, "Skill setting", "Frozen");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Added")).toBeTruthy();
    expect(shell.writes()).toMatchObject([{ kind: "create", mode: "frozen" }]);
  });

  it("disables Replace and Cancel while Add is on its way", async () => {
    const shell = new SkillStoreShell();
    const releaseWrite = shell.hold("write");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await within(dialog).findByText("deploy-notes");

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Replace" })
          .hasAttribute("disabled"),
      ).toBe(true);
    });
    expect(
      within(dialog)
        .getByRole("button", { name: "Cancel" })
        .hasAttribute("disabled"),
    ).toBe(true);

    releaseWrite();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });

  it("disables Add skill when the environment descriptor is unavailable, and closes the dialog when switching environments", async () => {
    const missingShell = new SkillStoreShell();
    mountSkillsPageWithHandlers(missingShell, "team", "admin", {
      "environment.list": () => ({
        environments: [
          {
            environmentId: PERSONAL_ENVIRONMENT_ID,
            ownerKind: "user",
            ownerId: SIGNED_IN_USER,
            roomId: "room-personal",
            label: PERSONAL_PLACE.name,
            effectiveRole: "owner",
            kind: "personal",
            hostCount: 1,
            providerHandle: null,
          },
        ],
      }),
    });
    const addButton = await screen.findByRole("button", { name: "Add skill" });
    expect(addButton.hasAttribute("disabled")).toBe(true);
    unmountSkillsPage();

    const shell = new SkillStoreShell();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shell, "admin");
    const user = userEvent.setup();

    await openAddSkillDialog(user);
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });

  it("adds a chosen folder as a dropped one: its files from the folder, leaving out dot files", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () =>
      answered({ outcome: "live", skillId: "skill-folder" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    expect(
      within(dialog).getByRole("button", { name: "Choose folder" }),
    ).toBeTruthy();
    const md = skillMarkdown("deploy-notes", "Checklist before shipping.");
    chooseFolder(dialog, [
      { path: "deploy-steps/SKILL.md", bytes: encoder.encode(md) },
      {
        path: "deploy-steps/references/guide.md",
        bytes: encoder.encode("Extra guide.\n"),
      },
      { path: "deploy-steps/.DS_Store", bytes: encoder.encode("junk") },
    ]);

    expect(await within(dialog).findByText("deploy-steps")).toBeTruthy();
    expect(within(dialog).getByText("· 2 files")).toBeTruthy();
    expect(within(dialog).getByText("deploy-notes")).toBeTruthy();
    expect(within(dialog).getByText("Checklist before shipping.")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Added")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "create",
        places: [{ kind: "environment", environmentId: ENVIRONMENT_ID }],
        files: [
          { path: "SKILL.md", content: btoa(md) },
          { path: "references/guide.md", content: btoa("Extra guide.\n") },
        ],
        reason: "Added",
        mode: "self_evolving",
      },
    ]);
  });

  it("reads a file from a picker that cannot choose folders as a dropped SKILL.md", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () => answered({ outcome: "live", skillId: "skill-phone" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    const md = skillMarkdown("deploy-notes", "Checklist before shipping.");
    // Such a picker gives plain files, which a real one marks with an empty path.
    const file = makeFile("SKILL.md", encoder.encode(md));
    Object.defineProperty(file, "webkitRelativePath", { value: "" });
    giveFolderPicker(dialog, [file]);

    expect(await within(dialog).findByText("SKILL.md")).toBeTruthy();
    expect(within(dialog).getByText("· 1 file")).toBeTruthy();
    expect(within(dialog).getByText("deploy-notes")).toBeTruthy();
    expect(within(dialog).getByText("Checklist before shipping.")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Added")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "create",
        places: [{ kind: "environment", environmentId: ENVIRONMENT_ID }],
        files: [{ path: "SKILL.md", content: btoa(md) }],
        reason: "Added",
        mode: "self_evolving",
      },
    ]);
  });

  it("says a chosen folder without a SKILL.md is not a skill, naming the folder", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);
    chooseFolder(dialog, [
      { path: "notes/readme.md", bytes: encoder.encode("Just notes.\n") },
    ]);

    expect(
      await within(dialog).findByText(
        "notes is not a skill. It needs a SKILL.md with a name and a description.",
      ),
    ).toBeTruthy();
  });
});

/** Acme with new skills raised as pull requests in acme/skills. */
function shellRaisingNewSkills(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.newSkillsIn = { sourceId: "source-1" };
  shell.repositories = [{ mayPropose: true, skills: [] }];
  return shell;
}

async function giveDeployNotes(user: UserEvent): Promise<HTMLElement> {
  const dialog = await openAddSkillDialog(user);
  dropFiles(dialog, [
    makeFile(
      "SKILL.md",
      encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
    ),
  ]);
  await within(dialog).findByText("deploy-notes");
  return dialog;
}

/** "Open pull request", once the list and the repository's name are read. */
async function openPullRequestButton(
  dialog: HTMLElement,
): Promise<HTMLElement> {
  const button = await within(dialog).findByRole("button", {
    name: "Open pull request",
  });
  await waitFor(() => {
    expect(button.hasAttribute("disabled")).toBe(false);
  });
  return button;
}

describe("Add skill while new skills become pull requests", () => {
  it.each(["admin", "editor"] as const)(
    "tells an %s it becomes a pull request, waits for the repository's name, and after opening it says its number and shows Activity with nothing added",
    async (role) => {
      const shell = shellRaisingNewSkills();
      shell.reviewer = role === "admin";
      shell.onWrite = () =>
        answered({
          outcome: "raised",
          skillId: null,
          repository: "acme/skills",
          number: 7,
          url: "https://github.com/acme/skills/pull/7",
          joined: false,
          stillOpen: null,
        });
      const releaseList = shell.hold("list");
      const releaseRepositories = shell.hold("repository/list");
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      const dialog = await giveDeployNotes(user);

      // Not yet known to be a pull request, so nothing can be pressed.
      expect(
        within(dialog)
          .getByRole("button", { name: "Add" })
          .hasAttribute("disabled"),
      ).toBe(true);

      releaseList();
      const waiting = await within(dialog).findByRole("button", {
        name: "Open pull request",
      });
      expect(waiting.hasAttribute("disabled")).toBe(true);
      expect(within(dialog).queryByRole("button", { name: "Add" })).toBeNull();
      expect(
        within(dialog).queryByRole("combobox", { name: "Skill setting" }),
      ).toBeNull();

      releaseRepositories();
      expect(
        await within(dialog).findByText(
          "Becomes a pull request in acme/skills.",
        ),
      ).toBeTruthy();
      const button = await openPullRequestButton(dialog);

      const releaseWrite = shell.hold("write");
      await user.click(button);
      expect(within(button).getByTestId("pending-spinner")).toBeTruthy();
      expect(button.hasAttribute("disabled")).toBe(true);
      releaseWrite();

      expect(await findNotice("Pull request #7 opened.")).toBeTruthy();
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
      });
      expect(
        screen
          .getByRole("tab", { name: /^Activity/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(useJustAddedSkillStore.getState().skillIds.size).toBe(0);
      expect(shell.writes()).toMatchObject([{ kind: "create" }]);
    },
  );

  it.each([
    {
      why: "Traycer may not write there",
      problem: { kind: "no_write_access" },
      line: "Couldn't open the pull request. Traycer can't write to acme/skills.",
    },
    {
      why: "the repository has the name",
      problem: {
        kind: "name_taken",
        name: "deploy-notes",
        in: "repository",
      },
      line: "Couldn't open the pull request. acme/skills already has a skill named deploy-notes. Rename it in the file.",
    },
    {
      why: "the environment has the name",
      problem: {
        kind: "name_taken",
        name: "deploy-notes",
        in: "environment",
      },
      line: "Couldn't open the pull request. Already here. Rename it in the file.",
    },
    {
      why: "their own pull request adds it",
      problem: { kind: "already_proposed", name: "deploy-notes", number: 4 },
      line: "Couldn't open the pull request. Your pull request #4 in acme/skills already adds deploy-notes. Change it there.",
    },
    {
      why: "their pull request was merged",
      problem: { kind: "already_merged", name: "deploy-notes", number: 4 },
      line: "Couldn't open the pull request. Your pull request #4 was merged. deploy-notes will be here soon.",
    },
    {
      why: "a file cannot be changed there",
      problem: { kind: "file_refused", file: ".github/workflows/ci.yml" },
      line: "Couldn't open the pull request. A pull request can't change .github/workflows/ci.yml. Remove it from the skill.",
    },
    {
      why: "it is being opened already",
      problem: { kind: "busy" },
      line: "Couldn't open the pull request. A pull request for deploy-notes is being opened. Try again in a moment.",
    },
    {
      why: "GitHub refuses",
      problem: { kind: "github", cause: "Repository is archived" },
      // The server sends a cause with no full stop.
      line: "Couldn't open the pull request. GitHub didn't take the pull request: Repository is archived.",
    },
    {
      why: "someone else changed the pull request",
      problem: { kind: "changed_there", file: "SKILL.md", number: 4 },
      // The ticket words no sentence for this one.
      line: /^Couldn't open the pull request\. .*SKILL\.md.*#4/,
    },
  ])(
    "stays open and says why the pull request was not opened when $why",
    async ({ problem, line }) => {
      const shell = shellRaisingNewSkills();
      shell.onWrite = () =>
        answered({
          outcome: "not_raised",
          repository: "acme/skills",
          problem,
        });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await giveDeployNotes(user);

      await user.click(await openPullRequestButton(dialog));

      const reason = await within(dialog).findByText(line);
      expect(reason.getAttribute("role")).toBe("alert");
      expect(noticeIsShown("Couldn't open the pull request.")).toBe(false);
      expect(within(dialog).getByText("deploy-notes")).toBeTruthy();
      expect(await openPullRequestButton(dialog)).toBeTruthy();
    },
  );

  it.each<{
    readonly said: string;
    readonly repository: { readonly isPublic?: boolean | null };
    readonly line: string;
  }>([
    {
      said: "is public",
      repository: { isPublic: true },
      line: "Becomes a pull request in acme/skills, which is public.",
    },
    {
      said: "is not known to be either",
      repository: { isPublic: null },
      line: "Becomes a pull request in acme/skills.",
    },
    {
      said: "comes from a server that does not say",
      repository: {},
      line: "Becomes a pull request in acme/skills.",
    },
  ])(
    "names the repository a pull request goes to, which $said",
    async ({ repository, line }) => {
      const shell = shellRaisingNewSkills();
      shell.repositories = [{ ...repository, mayPropose: true, skills: [] }];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await giveDeployNotes(user);

      expect(await within(dialog).findByText(line)).toBeTruthy();
    },
  );

  it("says on opening it that the pull request is in a public repository", async () => {
    const shell = shellRaisingNewSkills();
    shell.onWrite = () =>
      answered({
        outcome: "raised",
        repository: "acme/skills",
        number: 7,
        isPublic: true,
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);

    await user.click(await openPullRequestButton(dialog));

    expect(
      await findNotice(
        "Pull request #7 opened in acme/skills, which is public.",
      ),
    ).toBeTruthy();
  });

  it("says the pull request could not be opened when the store fails", async () => {
    const shell = shellRaisingNewSkills();
    shell.onWrite = () => ({
      status: 500,
      body: { code: "internal_error", error: "Internal server error" },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);

    await user.click(await openPullRequestButton(dialog));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Couldn't open the pull request.",
    );
  });
});

describe("Add skill, whatever the store answers to Add", () => {
  it("says a skill the store will not take for its size is too large, and stays open", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () => ({
      status: 413,
      body: {
        statusCode: 413,
        error: "Request body is too large",
        code: "REQUEST_FAILED",
      },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Couldn't add deploy-notes. The skill is too large.",
    );
  });

  it("says Sent for approval, closes and marks a skill that is live here only", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () =>
      answered({ outcome: "live_here", skillId: "here-1", version: "v1" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Sent for approval")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    expect(useJustAddedSkillStore.getState().skillIds).toEqual(
      new Set(["here-1"]),
    );
  });

  it("stays open and says so when the store answers that it came too late", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () => ({
      status: 409,
      body: { outcome: "stale", skillId: "s-1", version: "v2" },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(
      await findNotice("This changed while you were looking."),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Add skill" })).toBeTruthy();
  });

  it("keeps the reason for a refusal in the dialog until the next press or Replace", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () => ({ status: 409, body: { code: "skill_name_held" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);
    const add = within(dialog).getByRole("button", { name: "Add" });
    const said = "Couldn't add deploy-notes.";

    await user.click(add);
    expect((await within(dialog).findByRole("alert")).textContent).toBe(said);
    expect(noticeIsShown(said)).toBe(false);
    await waitFor(() => {
      expect(add.hasAttribute("disabled")).toBe(false);
    });

    const release = shell.hold("write");
    await user.click(add);
    expect(within(dialog).queryByRole("alert")).toBeNull();
    release();
    expect((await within(dialog).findByRole("alert")).textContent).toBe(said);

    await waitFor(() => {
      expect(add.hasAttribute("disabled")).toBe(false);
    });
    await user.click(within(dialog).getByRole("button", { name: "Replace" }));
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await within(dialog).findByText("deploy-notes");
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("tells a failure that comes after the dialog is gone in a notice", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () => ({ status: 500, body: { code: "internal_error" } });
    const release = shell.hold("write");
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shell, "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(shell.writes()).toHaveLength(1);
    });

    // The app goes elsewhere while the store has not answered.
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    release();

    expect(await findNotice("Couldn't add deploy-notes.")).toBeTruthy();
  });

  it("leaves the keyboard on Add after a refusal", async () => {
    const shell = new SkillStoreShell();
    shell.onWrite = () => ({ status: 409, body: { code: "skill_name_held" } });
    const release = shell.hold("write");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);
    const add = within(dialog).getByRole("button", { name: "Add" });
    await waitFor(() => {
      expect(add.hasAttribute("disabled")).toBe(false);
    });
    add.focus();
    await user.keyboard("{Enter}");
    // A browser takes the keyboard off a button that is turned off; jsdom does not.
    act(() => dialog.focus());

    release();

    await within(dialog).findByRole("alert");
    await waitFor(() => {
      expect(document.activeElement).toBe(add);
    });
  });

  it("says the repository cannot be read, and leaves Open pull request off", async () => {
    const shell = shellRaisingNewSkills();
    shell.failing.set("repository/list", {
      kind: "answered",
      status: 500,
      text: null,
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await giveDeployNotes(user);

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Couldn't read which repository it goes to. Close this and try again.",
    );
    expect(
      within(dialog)
        .getByRole("button", { name: "Open pull request" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});
