import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { consumeSettingsEscape } from "@/components/settings/settings-escape-consumers";
import { folderRepository, writableRepository } from "./skill-repository-world";
import {
  changesAsked,
  choose,
  drawn,
  newSkillsBlock,
  openFolderField,
  openSettings,
  shellRaisingIn,
  typeFolder,
} from "./skill-settings-test-support";
import {
  findNotice,
  noticeIsShown,
  openPageTab,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

describe("the folder new skills go to", () => {
  it("says why a folder is refused once new skills go elsewhere, and shows where the store has them go", async () => {
    const shell = shellRaisingIn(null);
    shell.repositories = [
      writableRepository(),
      { ...folderRepository(), sourceId: "repo-playbooks" },
    ];
    shell.failing.set("new-skills", {
      kind: "answered",
      status: 409,
      text: JSON.stringify({ code: "skill_new_skills_elsewhere" }),
    });
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    await openFolderField(user);
    await typeFolder(user, "ops");
    // Another admin has sent new skills elsewhere meanwhile.
    shell.newSkillsIn = { sourceId: "repo-playbooks", folder: null };

    await user.keyboard("{Enter}");

    const notice = await findNotice("Couldn't change how new skills start.");
    expect(
      within(notice).getByText("New skills no longer go to that repository."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(within(newSkillsBlock()).getByText("playbooks/")).toBeTruthy();
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
  });

  it.each([
    {
      typed: "a folder",
      held: null,
      starts: "skills",
      text: "team/skills",
      sent: "team/skills",
      line: "team/skills/",
    },
    {
      typed: "a slash",
      held: null,
      starts: "skills",
      text: "/",
      sent: "",
      line: "/",
    },
    {
      typed: "nothing",
      held: "team/skills",
      starts: "team/skills",
      text: "",
      sent: "",
      line: "/",
    },
  ])(
    "saves $typed typed there and shows $line",
    async ({ held, starts, text, sent, line }) => {
      const shell = shellRaisingIn(held);
      await openSettings(shell, "admin");
      const user = userEvent.setup();

      expect((await openFolderField(user)).value).toBe(starts);
      // The whole repository is followed, so only its top stands in front.
      expect(within(newSkillsBlock()).getByText("/")).toBeTruthy();
      await typeFolder(user, text);
      await user.keyboard("{Enter}");

      await findNotice(`New skills: ${line}`);
      expect(shell.newSkillsIn).toEqual({
        sourceId: "repo-writable",
        folder: sent,
      });
      expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
      expect(within(newSkillsBlock()).getByText(line)).toBeTruthy();
    },
  );

  it("stands the followed folder in front of the field, and sends only what is typed after it", async () => {
    const shell = shellRaisingIn(null);
    shell.repositories = [folderRepository()];
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    expect(within(newSkillsBlock()).getByText("playbooks/")).toBeTruthy();

    const field = await openFolderField(user);
    expect(field.value).toBe("");
    expect(within(newSkillsBlock()).getByText("playbooks/")).toBeTruthy();
    await user.type(field, "ops{Enter}");

    await findNotice("New skills: playbooks/ops/");
    expect(shell.newSkillsIn).toEqual({
      sourceId: "repo-writable",
      folder: "ops",
    });
    expect(within(newSkillsBlock()).getByText("playbooks/ops/")).toBeTruthy();
    expect((await openFolderField(user)).value).toBe("ops");
  });

  it("stays open on a press of the folder that stands in front", async () => {
    const shell = shellRaisingIn(null);
    shell.repositories = [folderRepository()];
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    const field = await openFolderField(user);
    await user.type(field, "ops");

    await user.click(within(newSkillsBlock()).getByText("playbooks/"));

    expect(screen.getByRole("textbox", { name: "Folder" })).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(changesAsked(shell)).toEqual([]);
  });

  it("goes back to where most of the skills lie once the pull request is picked anew", async () => {
    const shell = shellRaisingIn("team/skills");
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    await choose(user, "Made here", "Wait for approval");
    await findNotice("New skills: Wait for approval");
    await choose(user, "Made here", "Pull request in acme/skills");

    await findNotice("New skills: Pull request in acme/skills");
    expect(shell.newSkillsIn).toEqual({
      sourceId: "repo-writable",
      folder: null,
    });
    expect(within(newSkillsBlock()).getByText("skills/")).toBeTruthy();
  });

  it("sends nothing for a folder left as it was, which stays beside the skills already there", async () => {
    const shell = shellRaisingIn(null);
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    await openFolderField(user);
    await user.tab();

    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
    expect(changesAsked(shell)).toEqual([]);
  });

  it("sends nothing for a folder left as it was while another admin chose one, and shows theirs", async () => {
    const shell = shellRaisingIn("team/skills");
    const { harness } = await openSettings(shell, "admin");
    const user = userEvent.setup();
    await openFolderField(user);
    shell.newSkillsIn = { sourceId: "repo-writable", folder: "ops" };
    await act(() => harness.queryClient.invalidateQueries());

    await user.tab();

    expect(within(newSkillsBlock()).getByText("ops/")).toBeTruthy();
    expect(changesAsked(shell)).toEqual([]);
  });

  it("keeps what is typed so far while another window has the keyboard", async () => {
    const shell = shellRaisingIn(null);
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    const field = await openFolderField(user);
    await typeFolder(user, "team/sk");

    // The browser leaves the field the active element then.
    fireEvent.blur(field);
    await drawn();

    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("team/sk");
    expect(changesAsked(shell)).toEqual([]);
  });

  it("closes its field on Enter also when nothing was changed", async () => {
    const shell = shellRaisingIn(null);
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    await openFolderField(user);
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
  });

  it("is left as it was on Escape, which closes the field and not Settings", async () => {
    const shell = shellRaisingIn(null);
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    await openFolderField(user);
    await typeFolder(user, "elsewhere");
    // Settings open as a modal asks this before it closes on Escape.
    let taken = false;
    act(() => {
      taken = consumeSettingsEscape();
    });
    expect(taken).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
    // The next Escape is Settings' again.
    expect(consumeSettingsEscape()).toBe(false);

    // Settings open as a tab leaves the key to the field.
    await openFolderField(user);
    await typeFolder(user, "elsewhere");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Folder" })).toBeNull();
    expect(changesAsked(shell)).toEqual([]);
  });

  it.each([
    {
      refused: "a folder GitHub acts on",
      repository: writableRepository,
      text: ".github/workflows",
      named: ".github/workflows",
      body: { code: "skill_new_skills_folder_refused" },
      next: "team/skills/",
    },
    {
      refused: "a path no repository has",
      repository: writableRepository,
      text: "team//skills",
      named: "team//skills",
      body: { error: "Bad Request" },
      next: "team/skills/",
    },
    {
      refused: "a folder inside the one followed",
      repository: folderRepository,
      text: "x",
      named: "playbooks/x",
      body: { code: "skill_new_skills_folder_refused" },
      next: "playbooks/team/skills/",
    },
  ])(
    "says under the field that $refused can't hold skills, and saves the next one typed",
    async ({ repository, text, named, body, next }) => {
      const shell = shellRaisingIn(null);
      shell.repositories = [repository()];
      await openSettings(shell, "admin");
      const user = userEvent.setup();
      await openFolderField(user);
      await typeFolder(user, text);
      shell.failing.set("new-skills", {
        kind: "answered",
        status: 400,
        text: JSON.stringify(body),
      });

      await user.keyboard("{Enter}");

      expect((await screen.findByRole("alert")).textContent).toBe(
        `${named} can't hold skills. Choose another folder.`,
      );
      expect(noticeIsShown("Couldn't change how new skills start.")).toBe(
        false,
      );

      shell.failing.delete("new-skills");
      await typeFolder(user, "team/skills");
      expect(screen.queryByRole("alert")).toBeNull();
      await user.keyboard("{Enter}");
      await findNotice(`New skills: ${next}`);
    },
  );

  describe("refused while it was being saved", () => {
    async function saveRefusedFolder(user: UserEvent): Promise<() => void> {
      const shell = shellRaisingIn(null);
      shell.failing.set("new-skills", {
        kind: "answered",
        status: 409,
        text: JSON.stringify({ code: "skill_new_skills_folder_refused" }),
      });
      const refuse = shell.hold("new-skills");
      await openSettings(shell, "admin");
      await openFolderField(user);
      await typeFolder(user, ".github/workflows");
      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(shell.callsTo("new-skills")).toHaveLength(1);
      });
      return refuse;
    }

    it("is said under the field also after an Escape", async () => {
      const user = userEvent.setup();
      const refuse = await saveRefusedFolder(user);

      await user.keyboard("{Escape}");
      refuse();

      expect((await screen.findByRole("alert")).textContent).toBe(
        ".github/workflows can't hold skills. Choose another folder.",
      );
    });

    it("is said in a notice once the person has left the tab", async () => {
      const user = userEvent.setup();
      const refuse = await saveRefusedFolder(user);

      await openPageTab("Skills");
      refuse();

      const notice = await findNotice("Couldn't change how new skills start.");
      expect(
        within(notice).getByText(".github/workflows can't hold skills."),
      ).toBeTruthy();
    });
  });
});
