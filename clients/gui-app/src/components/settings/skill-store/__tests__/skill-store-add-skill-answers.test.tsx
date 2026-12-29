import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PICKER_NAME,
  SkillStoreShell,
  answered,
  botRow,
  environmentRow,
  dropFiles,
  findNotice,
  mountSkillsPage,
  mountSkillsPageInApp,
  noticeIsShown,
  unmountSkillsPage,
  type RepositoryRow,
} from "./skill-store-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import {
  NAME_IN_USE,
  encoder,
  makeFile,
  opensPullRequest,
  pickOnly,
  shownSkill,
  skillMarkdown,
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
  await shownSkill(dialog, "deploy-notes");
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
    "tells an %s it becomes a pull request, waits for the repository's name, and after opening it says its number and shows History with nothing added",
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
        await within(dialog).findByText(opensPullRequest("acme/skills", false)),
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
          .getByRole("tab", { name: /^History/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(useJustAddedSkillStore.getState().skillIds.size).toBe(0);
      expect(shell.writes()).toMatchObject([{ kind: "create" }]);
    },
  );

  it("sends who gets it with the pull request, for when the skill arrives", async () => {
    const shell = shellRaisingNewSkills();
    shell.places = [
      environmentRow(ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    shell.onWrite = () =>
      answered({ outcome: "raised", repository: "acme/skills", number: 7 });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);
    await pickOnly(user, dialog, PICKER_NAME, ["Release bot"]);

    await user.click(await openPullRequestButton(dialog));

    await findNotice("Pull request #7 opened.");
    expect(shell.writes()).toMatchObject([
      {
        kind: "create",
        places: [
          { kind: "bot", taskId: "task-release", chatId: "chat-release" },
        ],
      },
    ]);
  });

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
      line: `Couldn't open the pull request. ${NAME_IN_USE}`,
    },
    {
      why: "their own pull request adds it",
      problem: { kind: "already_proposed", name: "deploy-notes", number: 4 },
      line: "Couldn't open the pull request. Your pull request #4 in acme/skills already adds deploy-notes. Change it there.",
    },
    {
      why: "somebody else's pull request adds it",
      problem: {
        kind: "already_proposed",
        name: "deploy-notes",
        number: 4,
        mine: false,
      },
      line: "Couldn't open the pull request. Pull request #4 in acme/skills already adds deploy-notes. Rename it in the file.",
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
      expect(await shownSkill(dialog, "deploy-notes")).toBeTruthy();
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
      line: opensPullRequest("acme/skills", true),
    },
    {
      said: "is not known to be either",
      repository: { isPublic: null },
      line: opensPullRequest("acme/skills", false),
    },
    {
      said: "comes from a server that does not say",
      repository: {},
      line: opensPullRequest("acme/skills", false),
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

  it.each<{
    readonly where: string;
    readonly goesTo: Partial<RepositoryRow>;
    readonly other: RepositoryRow;
    readonly line: string;
  }>([
    {
      where: "another branch of it is followed too",
      goesTo: { ref: "dev" },
      other: { sourceId: "source-2", ref: "main", follow: {}, skills: [] },
      line: opensPullRequest("acme/skills · dev", false),
    },
    {
      where: "another folder of it is followed too",
      goesTo: { subpath: "docs" },
      other: {
        sourceId: "source-2",
        ref: "next",
        subpath: "tools",
        follow: {},
        skills: [],
      },
      line: opensPullRequest("acme/skills/docs", false),
    },
    {
      where: "another branch of it was only imported from",
      goesTo: {},
      other: { sourceId: "source-2", ref: "next", follow: null, skills: [] },
      line: opensPullRequest("acme/skills", false),
    },
  ])(
    "names the repository so it is told apart, where $where",
    async ({ goesTo, other, line }) => {
      const shell = shellRaisingNewSkills();
      shell.repositories = [
        { ...goesTo, follow: {}, mayPropose: true, skills: [] },
        other,
      ];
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

  it("says who has it now, closes and marks a member's skill that is live here only", async () => {
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.onWrite = () =>
      answered({ outcome: "live_here", skillId: "here-1", version: "v1" });
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await giveDeployNotes(user);

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await findNotice(usedHereFirst("it"))).toBeTruthy();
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
    await shownSkill(dialog, "deploy-notes");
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
