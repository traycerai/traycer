import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  dropFiles,
  findListRow,
  searchBoxText,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageInApp,
  mountSkillsPageWithHandlers,
  unmountSkillsPage,
  PICKER_NAME,
} from "./skill-store-test-support";
import { chips, openFilter } from "./skill-store-list-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import {
  NAME_IN_USE,
  encoder,
  nameRefused,
  makeFile,
  pickOnly,
  onceApproved,
  pickEveryone,
  shownSkill,
  skillMarkdown,
  tooLarge,
  usedHereFirst,
} from "./add-skill-test-support";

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
    expect(await shownSkill(dialog, "deploy-notes")).toBeTruthy();
    expect(
      within(dialog).getByText(/description: Checklist before shipping\./),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", {
        name: `${PICKER_NAME} All of Acme`,
      }),
    ).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Replace" }));
    expect(
      within(dialog).getByText("Drop a skill folder, a .zip or a SKILL.md"),
    ).toBeTruthy();
  });

  it("starts Who gets it on the whole environment and sends create with what is chosen", async () => {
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

    await within(dialog).findByRole("button", {
      name: `${PICKER_NAME} All of Acme`,
    });
    await pickOnly(user, dialog, PICKER_NAME, ["Release bot"]);
    expect(
      await within(dialog).findByRole("button", {
        name: `${PICKER_NAME} Only Release bot`,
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
        mode: "supervised",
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

    expect(await within(dialog).findByText(NAME_IN_USE)).toBeTruthy();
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
      expect(within(dialog).queryByText(NAME_IN_USE)).toBeNull();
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
    await shownSkill(dialog, "deploy-notes");

    expect(
      within(dialog)
        .getByRole("button", { name: "Add" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(within(dialog).queryByText(NAME_IN_USE)).toBeNull();

    releaseList();

    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Add" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(within(dialog).queryByText(NAME_IN_USE)).toBeNull();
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
    await shownSkill(dialog, "deploy-notes");

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    // Wait for the list refresh to render the new row while Add is still pending.
    expect(await findListRow("deploy-notes")).toBeTruthy();
    expect(within(dialog).queryByText(NAME_IN_USE)).toBeNull();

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
        mode: "supervised",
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
    const filter = await openFilter(user);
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
    await shownSkill(dialog, "deploy-notes");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    const row = await findListRow("deploy-notes");
    expect(searchBoxText()).toBe("");
    expect(chips()).toEqual([]);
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

  it.each<{
    readonly when: string;
    readonly newSkillsMode: "supervised" | "self_evolving";
    readonly everyone: boolean;
    readonly label: string;
    readonly line: string | null;
    readonly answer: object;
    readonly notice: string;
  }>([
    {
      when: "new skills start Supervised",
      newSkillsMode: "supervised",
      everyone: false,
      label: "Ask to add",
      line: onceApproved("it"),
      answer: { outcome: "waiting", skillId: "w-1" },
      notice: "Sent for approval",
    },
    {
      when: "it is also for everyone's Personal",
      newSkillsMode: "self_evolving",
      everyone: true,
      label: "Add",
      line: usedHereFirst("it"),
      answer: { outcome: "live_here", skillId: "w-1" },
      notice: usedHereFirst("it"),
    },
    {
      when: "new skills start Self-evolving",
      newSkillsMode: "self_evolving",
      everyone: false,
      label: "Add",
      line: null,
      answer: { outcome: "live", skillId: "w-1", version: "v1" },
      notice: "Added",
    },
  ])(
    "has a member press $label where $when, with no mode of theirs to pick",
    async ({ newSkillsMode, everyone, label, line, answer, notice }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = false;
      shell.newSkillsMode = newSkillsMode;
      shell.onWrite = () => answered(answer);
      mountSkillsPage(shell, "team", "editor");
      const user = userEvent.setup();
      const dialog = await openAddSkillDialog(user);
      dropFiles(dialog, [
        makeFile(
          "SKILL.md",
          encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
        ),
      ]);
      await shownSkill(dialog, "deploy-notes");
      if (everyone) await pickEveryone(user, dialog, "Who gets it");
      expect(
        within(dialog).queryByRole("combobox", { name: "Mode" }),
      ).toBeNull();
      // What waits for an admin, the window says before the press.
      expect(within(dialog).queryByText(/approve/)?.textContent ?? null).toBe(
        line,
      );

      await user.click(within(dialog).getByRole("button", { name: label }));

      expect(await findNotice(notice)).toBeTruthy();
      expect(shell.writes()).toMatchObject([{ kind: "create", mode: null }]);
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
      });
    },
  );

  it("says nothing of approval to an admin who adds for everyone's Personal where new skills start Supervised", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    shell.onWrite = () =>
      answered({ outcome: "live", skillId: "w-1", version: "v1" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await shownSkill(dialog, "deploy-notes");

    await pickEveryone(user, dialog, "Who gets it");

    expect(within(dialog).queryByText(/approve/)).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(await findNotice("Added")).toBeTruthy();
  });

  it("offers an admin Self-evolving, Supervised and Frozen for a file, starting on Supervised, and sends the one picked", async () => {
    const shell = new SkillStoreShell();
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
    await shownSkill(dialog, "deploy-notes");
    const mode = () => within(dialog).getByRole("combobox", { name: "Mode" });
    expect(mode().textContent).toBe("Supervised");

    await user.click(mode());
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      expect.stringMatching(/^Self-evolving/),
      expect.stringMatching(/^Supervised/),
      expect.stringMatching(/^Frozen/),
    ]);
    await user.click(screen.getByRole("option", { name: /^Frozen/ }));
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Added")).toBeTruthy();
    expect(shell.writes()).toMatchObject([{ kind: "create", mode: "frozen" }]);
  });

  it("turns Replace, Cancel and Who gets it off while Add is on its way", async () => {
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
    await shownSkill(dialog, "deploy-notes");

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
    const appliesTo = within(dialog).getByRole("button", {
      name: `${PICKER_NAME} All of Acme`,
    });
    expect(appliesTo.getAttribute("aria-disabled")).toBe("true");
    await user.click(appliesTo);
    expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();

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
    expect(await shownSkill(dialog, "deploy-notes")).toBeTruthy();
    expect(
      within(dialog).getByText(/description: Checklist before shipping\./),
    ).toBeTruthy();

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
        mode: "supervised",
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
    expect(await shownSkill(dialog, "deploy-notes")).toBeTruthy();
    expect(
      within(dialog).getByText(/description: Checklist before shipping\./),
    ).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Added")).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "create",
        places: [{ kind: "environment", environmentId: ENVIRONMENT_ID }],
        files: [{ path: "SKILL.md", content: btoa(md) }],
        reason: "Added",
        mode: "supervised",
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

describe("AD1: a skill over 12 MB", () => {
  const MOST = 12_000_000;
  const SKILL_MD = encoder.encode(skillMarkdown("deploy-notes", "Checklist."));

  /** A file that, beside `SKILL.md`, makes a skill of `bytes` bytes. */
  const rest = (bytes: number) => new Uint8Array(bytes - SKILL_MD.length);

  async function openDialog(): Promise<HTMLElement> {
    mountSkillsPage(new SkillStoreShell(), "team", "admin");
    return openAddSkillDialog(userEvent.setup());
  }

  it.each<{
    readonly given: string;
    readonly name: string;
    readonly give: (dialog: HTMLElement) => void;
  }>([
    {
      given: "a SKILL.md alone",
      name: "SKILL.md",
      give: (dialog) => {
        const text = new Uint8Array(MOST + 1).fill(32);
        text.set(SKILL_MD);
        dropFiles(dialog, [makeFile("SKILL.md", text)]);
      },
    },
    {
      given: "a .zip, by what is in it",
      name: "deploy-notes.zip",
      give: (dialog) => {
        const zipped = zipSync({
          "deploy-notes/SKILL.md": SKILL_MD,
          "deploy-notes/data.bin": rest(MOST + 1),
        });
        // Far less than it holds.
        expect(zipped.length).toBeLessThan(MOST / 100);
        dropFiles(dialog, [makeFile("deploy-notes.zip", zipped)]);
      },
    },
    {
      given: "a folder",
      name: "deploy-notes",
      give: (dialog) => {
        chooseFolder(dialog, [
          { path: "deploy-notes/SKILL.md", bytes: SKILL_MD },
          { path: "deploy-notes/data.bin", bytes: rest(MOST + 1) },
        ]);
      },
    },
  ])(
    "says that $given is too large as it is read, and offers no Add",
    async ({ name, give }) => {
      const dialog = await openDialog();

      give(dialog);

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        tooLarge(name),
      );
      expect(within(dialog).queryByRole("button", { name: "Add" })).toBeNull();
    },
  );

  it("takes one of 12 MB exactly", async () => {
    const dialog = await openDialog();

    chooseFolder(dialog, [
      { path: "deploy-notes/SKILL.md", bytes: SKILL_MD },
      { path: "deploy-notes/data.bin", bytes: rest(MOST) },
    ]);

    expect(await shownSkill(dialog, "deploy-notes")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Add" })).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("says first that a folder is no skill, however large it is", async () => {
    const dialog = await openDialog();

    chooseFolder(dialog, [
      { path: "notes/data.bin", bytes: new Uint8Array(MOST + 1) },
    ]);

    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "notes is not a skill",
    );
  });
});

describe("AD1: a name that no skill can have", () => {
  async function give(skillMd: string): Promise<HTMLElement> {
    mountSkillsPage(new SkillStoreShell(), "team", "admin");
    const dialog = await openAddSkillDialog(userEvent.setup());
    dropFiles(dialog, [makeFile("SKILL.md", encoder.encode(skillMd))]);
    return dialog;
  }

  it.each([
    { has: "spaces", name: "My New Skill", asIn: "my-new-skill" },
    { has: "capitals", name: "DeployNotes", asIn: "deploynotes" },
    { has: "an underscore", name: "deploy_notes", asIn: "deploy-notes" },
    { has: "nothing a name can keep", name: "!!!", asIn: "plan-a-change" },
  ])(
    "is told of one with $has, with the form it needs, and offers no Add",
    async ({ name, asIn }) => {
      const dialog = await give(skillMarkdown(`"${name}"`, "Checklist."));

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        nameRefused(name, asIn),
      );
      expect(within(dialog).queryByRole("button", { name: "Add" })).toBeNull();
    },
  );

  it("says that both are needed where the description is missing too", async () => {
    const dialog = await give("---\nname: My New Skill\n---\nSteps.\n");

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "SKILL.md is not a skill. It needs a SKILL.md with a name and a description.",
    );
  });
});
