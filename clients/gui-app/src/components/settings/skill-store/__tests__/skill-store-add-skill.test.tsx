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
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  botRow,
  chooseMode,
  dropFiles,
  environmentRow,
  findListRow,
  findNotice,
  labeledModeSelectOf,
  listedSkill,
  minutesAgo,
  modeValue,
  mountSkillsPage,
  mountSkillsPageInApp,
  mountSkillsPageWithHandlers,
  unmountSkillsPage,
} from "./skill-store-test-support";

const encoder = new TextEncoder();
const VIEWING_HOST = { ...reachableHost, hostId: "mock-remote" };

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireViewingHostClient(),
}));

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

async function openAddDialog(user: UserEvent): Promise<HTMLElement> {
  const button = await screen.findByRole("button", { name: "Add skill" });
  await waitFor(() => {
    expect(button.hasAttribute("disabled")).toBe(false);
  });
  await user.click(button);
  return screen.findByRole("dialog", { name: "Add skill" });
}

describe("Add skill dialog", () => {
  it("opens with the environment name and drop area, rejects bad drops, and shows a good drop with file count and Replace", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddDialog(user);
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

  it("starts Applies to from a bot pick and sends create with that bot", async () => {
    const shell = new SkillStoreShell();
    shell.places = [
      environmentRow(ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    useSkillsPickStore.setState({
      pick: {
        kind: "bot",
        taskId: "task-release",
        chatId: "chat-release",
        name: "Release bot",
        appearance: null,
        taskName: null,
        environment: ACME_PLACE,
      },
    });
    shell.onWrite = () => answered({ outcome: "live", skillId: "skill-bot-1" });
    mountSkillsPageInApp(shell, "admin");
    const user = userEvent.setup();

    const dialog = await openAddDialog(user);
    const md = skillMarkdown("release-check", "Verify release artifacts.");
    dropFiles(dialog, [makeFile("SKILL.md", encoder.encode(md))]);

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

  it("blocks adding a name the environment already uses, including a built-in", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "existing-skill" })];
    mountSkillsPageWithHandlers(shell, "team", "admin", {
      "environment.host.list": () => ({ hosts: [VIEWING_HOST] }),
      "environment.builtInSkills.list": () => ({
        outcome: "listed",
        release: "app-v1",
        skills: [
          {
            id: "traycer-plan",
            name: "traycer-plan",
            description: "Built-in.",
          },
        ],
      }),
    });
    const user = userEvent.setup();

    const dialog = await openAddDialog(user);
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

    await user.click(within(dialog).getByRole("button", { name: "Replace" }));
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("traycer-plan", "Duplicate built-in.")),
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

  it("keeps Add disabled and shows no Already here until the environment's skill list is read, then enables Add for a free name", async () => {
    const shell = new SkillStoreShell();
    const releaseList = shell.hold("list");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddDialog(user);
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

    const dialog = await openAddDialog(user);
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

  it("shows a member how new skills start, locked, sends no mode of theirs, and says Sent for approval on waiting", async () => {
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.newSkillsMode = "supervised";
    shell.onWrite = () => answered({ outcome: "waiting", skillId: "w-1" });
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();

    const dialog = await openAddDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await within(dialog).findByText("deploy-notes");
    await waitFor(() => {
      expect(modeValue(labeledModeSelectOf(dialog, "Changes"))).toBe(
        "Supervised",
      );
    });
    expect(
      labeledModeSelectOf(dialog, "Changes").hasAttribute("disabled"),
    ).toBe(true);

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

    const dialog = await openAddDialog(user);
    dropFiles(dialog, [
      makeFile(
        "SKILL.md",
        encoder.encode(skillMarkdown("deploy-notes", "Checklist.")),
      ),
    ]);
    await within(dialog).findByText("deploy-notes");
    await waitFor(() => {
      expect(modeValue(labeledModeSelectOf(dialog, "Changes"))).toBe(
        "Supervised",
      );
    });

    await user.click(labeledModeSelectOf(dialog, "Changes"));
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      expect.stringMatching(/^Self-evolving/),
      expect.stringMatching(/^Supervised/),
      expect.stringMatching(/^Frozen/),
    ]);
    await user.keyboard("{Escape}");
    await chooseMode(user, dialog, "Changes", "Frozen");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice("Added")).toBeTruthy();
    expect(shell.writes()).toMatchObject([{ kind: "create", mode: "frozen" }]);
  });

  it("disables Replace and Cancel while Add is on its way", async () => {
    const shell = new SkillStoreShell();
    const releaseWrite = shell.hold("write");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddDialog(user);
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
    // The shell stored a pick for the environment that has left the list. The
    // page keeps a stored pick only inside the sidebar's environment, so the
    // test clears it, as choosing another environment does.
    act(() => {
      useSkillsPickStore.setState({ pick: null });
    });

    const addButton = await screen.findByRole("button", { name: "Add skill" });
    expect(addButton.hasAttribute("disabled")).toBe(true);
    unmountSkillsPage();

    const shell = new SkillStoreShell();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
    mountSkillsPageInApp(shell, "admin");
    const user = userEvent.setup();

    await openAddDialog(user);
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

    const dialog = await openAddDialog(user);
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

    const dialog = await openAddDialog(user);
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

    const dialog = await openAddDialog(user);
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
